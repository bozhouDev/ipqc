/**
 * IPQC「网络体检与提速」评分与复测判定规则（单一真源 Single Source of Truth）
 *
 * 同时驱动：
 * - 实时浏览器体检打分（src/lib/tools/network-boost.ts）
 * - 5 套示例报告与手填带宽重算（src/lib/tools/network-boost-presets.ts）
 * - 前端「评分与检测说明」弹窗与复测 5 分支状态机
 */

import { containsIpLiteral } from '@/lib/analytics/payload';
import {
  isChineseIspDns,
  isPublicAnycastDns,
  resolveDnsProviderName,
} from '@/lib/probes/dns';
import type { SplitRoutingAssessment } from '@/lib/probes/split-routing';
import { identifyIpv6ProviderHint, isValidIpv4, isValidIpv6 } from '@/lib/probes/utils';
import type {
  BoostBandwidthUnit,
  BoostDimensionKey,
  BoostDimensionMeta,
  BoostEnvId,
  BoostManualBandwidthApplied,
  BoostManualBandwidthInput,
  BoostPercentileBasis,
  BoostPercentileInfo,
  BoostProxyHeaderSignal,
  BoostRetestOutcome,
  BoostSafetyApiResponse,
  BoostSafetyBlindSpot,
  BoostSafetyCheckItem,
  BoostSafetyCheckKey,
  BoostSafetyCounts,
  BoostSafetyLevel,
  BoostSafetyReport,
  BoostSafetyRetestItemChange,
  BoostSafetyRetestSummary,
  BoostScoreTier,
  BoostScoreTierInfo,
  BoostTone,
  BoostWeightedInput,
  BoostWeightedSummary,
} from '@/lib/tools/network-boost-types';
import type { DnsResolverInfo, WebRtcReport } from '@/types/ipqc';

export const NETWORK_BOOST_RULES_VERSION = 'v0.8';

export const BOOST_DIMENSION_WEIGHTS: Readonly<Record<BoostDimensionKey, number>> = {
  page_start: 30,
  stability: 30,
  route_health: 20,
  bandwidth: 10,
  bufferbloat: 10,
} as const;

export const BOOST_DIMENSIONS: readonly BoostDimensionMeta[] = [
  {
    key: 'page_start',
    label: '网页起手',
    weight: BOOST_DIMENSION_WEIGHTS.page_start,
    phase: 'phase1',
    description: '查网址、建立连接与等待网站首包回应耗时',
  },
  {
    key: 'stability',
    label: '连接稳定',
    weight: BOOST_DIMENSION_WEIGHTS.stability,
    phase: 'phase1',
    description: '连续短请求往返延迟、抖动、突增次数与超时表现',
  },
  {
    key: 'route_health',
    label: '线路健康',
    weight: BOOST_DIMENSION_WEIGHTS.route_health,
    phase: 'phase1',
    description: 'IPv4/IPv6 双栈连通、超时回退与国内外分流一致性',
  },
  {
    key: 'bandwidth',
    label: '可用带宽',
    weight: BOOST_DIMENSION_WEIGHTS.bandwidth,
    phase: 'phase2',
    description: '实际下载与上传吞吐速率，也支持手填已有测速结果自动换算',
  },
  {
    key: 'bufferbloat',
    label: '高负载抗压',
    weight: BOOST_DIMENSION_WEIGHTS.bufferbloat,
    phase: 'phase2',
    description: '满载下载与上传期间相对空闲基线的额外延迟增幅',
  },
] as const;

export const BOOST_DIMENSION_BY_KEY: Readonly<Record<BoostDimensionKey, BoostDimensionMeta>> = {
  page_start: BOOST_DIMENSIONS[0],
  stability: BOOST_DIMENSIONS[1],
  route_health: BOOST_DIMENSIONS[2],
  bandwidth: BOOST_DIMENSIONS[3],
  bufferbloat: BOOST_DIMENSIONS[4],
};

export const BOOST_SCORE_TIERS: readonly BoostScoreTierInfo[] = [
  {
    tier: 'excellent',
    label: '流畅优秀',
    min: 90,
    max: 100,
    tone: 'ok',
    summary: '网络响应流畅平稳，日常浏览、会议和协作均游刃有余。',
  },
  {
    tier: 'good',
    label: '良好可用',
    min: 75,
    max: 89,
    tone: 'good',
    summary: '整体可用且较平稳，个别细分项仍有进一步优化空间。',
  },
  {
    tier: 'fair',
    label: '偏慢可优化',
    min: 60,
    max: 74,
    tone: 'warn',
    summary: '存在明确可优化的瓶颈，调整首选项目通常即可看到改善。',
  },
  {
    tier: 'poor',
    label: '明显卡顿',
    min: 0,
    max: 59,
    tone: 'bad',
    summary: '当前链路存在较明显阻塞，建议按首选可还原步骤止血并复测。',
  },
] as const;

export const BOOST_RETEST_THRESHOLDS = {
  /** 判定改善所需的最小总分涨幅 */
  minTotalDeltaForImproved: 5,
  /** 判定改善所需的主瓶颈维度最小涨幅 */
  minPrimaryDeltaForImproved: 15,
  /** 判定仍存在不可改善外部上限（如酒店限速导致带宽过低）的参考分线 */
  externalLimitScoreThreshold: 50,
} as const;

/** 面向用户界面的违禁内部黑话与排期文案检查模式（供单测与提示词自检使用） */
export const BOOST_FORBIDDEN_JARGON_PATTERNS: readonly RegExp[] = [
  /\bL[123]\b/,
  /\bD[1-5]\b/,
  /双模式/,
  /bufferbloat/i,
  /captive\s+portal/i,
  /分母/,
  /权重重归一/,
  /一期/,
  /二期/,
  /后续测速补齐/,
  /默认标记未测/,
  /\bNXDOMAIN\b/i,
  /\bMITM\b/i,
  /\bEvil\s+Twin\b/i,
  /\bARP\s+Spoofing\b/i,
  /\bAP\s+Isolation\b/i,
  /\bSSL\s+Stripping\b/i,
  /\bSTUN\b/i,
  /\bICE\s+candidate/i,
  /\bDoH\s*\/\s*DoT\b/i,
  /安全评分|安全满分|100%\s*安全|绝对安全/,
] as const;

function clampScore(value: number, min = 0, max = 100): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export type BoostScoreInput =
  | readonly BoostWeightedInput[]
  | Partial<Record<BoostDimensionKey, number | null | undefined>>;

function isWeightedInputArray(dims: BoostScoreInput): dims is readonly BoostWeightedInput[] {
  return Array.isArray(dims);
}

function normalizeWeightedInputs(dims: BoostScoreInput): BoostWeightedInput[] {
  if (isWeightedInputArray(dims)) {
    return dims.map((item) => ({
      key: item.key,
      score: item.score,
      measured: item.measured,
      weight: item.weight ?? BOOST_DIMENSION_WEIGHTS[item.key],
    }));
  }
  const map = dims as Partial<Record<BoostDimensionKey, number | null | undefined>>;
  return BOOST_DIMENSIONS.map((meta) => {
    const raw = map[meta.key];
    const measured = typeof raw === 'number' && Number.isFinite(raw);
    return {
      key: meta.key,
      score: measured ? raw : null,
      measured,
      weight: meta.weight,
    };
  });
}

/**
 * 透明加权折算公式：Math.round(Σ(score * weight) / Σ(measured weight))
 * 全部未测时返回 null。
 */
export function computeWeightedScore(dims: BoostScoreInput): number | null {
  return computeWeightedSummary(dims).totalScore;
}

export function computeWeightedSummary(dims: BoostScoreInput): BoostWeightedSummary {
  const normalized = normalizeWeightedInputs(dims);
  let weightedSum = 0;
  let measuredWeight = 0;
  let measuredCount = 0;

  for (const item of normalized) {
    if (!item.measured || item.score === null || !Number.isFinite(item.score)) continue;
    const weight = item.weight ?? BOOST_DIMENSION_WEIGHTS[item.key] ?? 0;
    if (weight <= 0) continue;
    const clamped = Math.max(0, Math.min(100, item.score));
    weightedSum += clamped * weight;
    measuredWeight += weight;
    measuredCount += 1;
  }

  if (measuredWeight <= 0 || measuredCount === 0) {
    return {
      totalScore: null,
      measuredCount: 0,
      measuredWeight: 0,
      tier: null,
    };
  }

  const totalScore = Math.round(weightedSum / measuredWeight);
  return {
    totalScore,
    measuredCount,
    measuredWeight,
    tier: getScoreTier(totalScore).tier,
  };
}

export function getScoreTier(score: number): BoostScoreTierInfo {
  const safe = Number.isFinite(score) ? score : 0;
  if (safe >= 90) return BOOST_SCORE_TIERS[0];
  if (safe >= 75) return BOOST_SCORE_TIERS[1];
  if (safe >= 60) return BOOST_SCORE_TIERS[2];
  return BOOST_SCORE_TIERS[3];
}

export function getDimensionTone(score: number | null | undefined): BoostTone {
  if (score === null || score === undefined || !Number.isFinite(score)) return 'skip';
  if (score >= 85) return 'ok';
  if (score >= 70) return 'good';
  if (score >= 50) return 'warn';
  return 'bad';
}

export type BoostRetestInput =
  | BoostScoreInput
  | {
      totalScore?: number | null;
      dimensions: readonly BoostWeightedInput[];
    };

function extractRetestInputs(input: BoostRetestInput): {
  items: BoostWeightedInput[];
  totalScore: number | null;
} {
  if (!Array.isArray(input) && 'dimensions' in input && Array.isArray(input.dimensions)) {
    const items = normalizeWeightedInputs(input.dimensions);
    const computed = computeWeightedScore(items);
    const totalScore =
      typeof input.totalScore === 'number' && Number.isFinite(input.totalScore)
        ? input.totalScore
        : computed;
    return { items, totalScore };
  }
  const items = normalizeWeightedInputs(input as BoostScoreInput);
  return { items, totalScore: computeWeightedScore(items) };
}

/**
 * 复测 4 类自动分支判定（单一真源，与 v0.8 §4.5 完全对齐）：
 * - worse：totalDelta < 0
 * - no_change：主瓶颈维度提升 < 15 或总分提升 < 5（且总分未降）
 * - partial：totalDelta >= 5 且主瓶颈维度提升 >= 15，但仍存在未解外部瓶颈（如带宽已测且 < 50 分）
 * - improved：totalDelta >= 5 且主瓶颈维度提升 >= 15，且无明显残留外部瓶颈
 */
export function classifyRetestOutcome(
  before: BoostRetestInput,
  after: BoostRetestInput,
  primaryKey: BoostDimensionKey,
): BoostRetestOutcome {
  const prev = extractRetestInputs(before);
  const next = extractRetestInputs(after);

  if (prev.totalScore === null || next.totalScore === null) {
    return 'no_change';
  }

  const totalDelta = next.totalScore - prev.totalScore;
  if (totalDelta < 0) {
    return 'worse';
  }

  const prevPrimary = prev.items.find((d) => d.key === primaryKey);
  const nextPrimary = next.items.find((d) => d.key === primaryKey);
  const primaryDelta =
    prevPrimary?.measured &&
    nextPrimary?.measured &&
    prevPrimary.score !== null &&
    nextPrimary.score !== null
      ? nextPrimary.score - prevPrimary.score
      : 0;

  if (
    totalDelta >= BOOST_RETEST_THRESHOLDS.minTotalDeltaForImproved &&
    primaryDelta >= BOOST_RETEST_THRESHOLDS.minPrimaryDeltaForImproved
  ) {
    const hasUnresolvedExternalLimit = next.items.some((item) => {
      if (item.key === primaryKey || !item.measured || item.score === null) return false;
      if (item.score >= BOOST_RETEST_THRESHOLDS.externalLimitScoreThreshold) return false;
      const beforeItem = prev.items.find((b) => b.key === item.key);
      const itemDelta =
        beforeItem?.measured && beforeItem.score !== null ? item.score - beforeItem.score : 0;
      return itemDelta < 10;
    });

    return hasUnresolvedExternalLimit ? 'partial' : 'improved';
  }

  return 'no_change';
}

// ============================================================================
// 5 维单维纯函数打分器（0–100，严守 v0.8 §4.4 基线）
// ============================================================================

export interface ScorePageStartInput {
  /** 真实观测到的域名解析耗时（ms）；浏览器隐藏/缓存命中时传 null */
  dnsMs?: number | null;
  /** 首包响应耗时（ms） */
  ttfbMs?: number | null;
  /** TCP/TLS 建立连接耗时（ms，可选） */
  connectMs?: number | null;
  /** 双栈超时回退耗时（ms，例如 IPv6 回退多等 2100ms） */
  protocolFallbackMs?: number | null;
}

function scoreDnsLookupMs(dnsMs: number): number {
  const ms = Math.max(0, dnsMs);
  if (ms <= 25) return 96;
  if (ms <= 40) return 95 - ((ms - 25) / 15) * 5; // 90–95
  if (ms <= 100) return 89 - ((ms - 40) / 60) * 19; // 70–89
  if (ms <= 250) return 69 - ((ms - 100) / 150) * 24; // 45–69
  if (ms <= 420) return 44 - ((ms - 250) / 170) * 24; // 20–44
  return Math.max(10, 20 - ((ms - 420) / 300) * 10);
}

function scoreTtfbMs(ttfbMs: number): number {
  const ms = Math.max(0, ttfbMs);
  if (ms <= 100) return 96;
  if (ms <= 180) return 95 - ((ms - 100) / 80) * 6; // 89–95
  if (ms <= 300) return 88 - ((ms - 180) / 120) * 18; // 70–88
  if (ms <= 500) return 69 - ((ms - 300) / 200) * 24; // 45–69
  if (ms <= 1000) return 44 - ((ms - 500) / 500) * 22; // 22–44
  return Math.max(12, 22 - ((ms - 1000) / 1500) * 10);
}

export function scorePageStart(input: ScorePageStartInput): number {
  const hasDns = typeof input.dnsMs === 'number' && Number.isFinite(input.dnsMs) && input.dnsMs >= 0;
  const hasTtfb =
    typeof input.ttfbMs === 'number' && Number.isFinite(input.ttfbMs) && input.ttfbMs >= 0;

  let base: number;
  if (hasDns && hasTtfb) {
    const dnsScore = scoreDnsLookupMs(input.dnsMs!);
    const ttfbScore = scoreTtfbMs(input.ttfbMs!);
    // 域名解析是网页起手核心可调项（权重 0.7），首包回应占 0.3
    base = dnsScore * 0.7 + ttfbScore * 0.3;
    // 若 DNS 本身超过 300ms，不能被首包拉高出重度区
    if (input.dnsMs! > 300) {
      base = Math.min(base, dnsScore + 4);
    }
  } else if (hasDns) {
    base = scoreDnsLookupMs(input.dnsMs!);
  } else if (hasTtfb) {
    base = scoreTtfbMs(input.ttfbMs!);
  } else {
    base = 70;
  }

  if (
    typeof input.protocolFallbackMs === 'number' &&
    Number.isFinite(input.protocolFallbackMs) &&
    input.protocolFallbackMs >= 1500
  ) {
    const fallbackCap =
      input.protocolFallbackMs >= 2500
        ? 30
        : 44 - ((input.protocolFallbackMs - 1500) / 1000) * 14;
    base = Math.min(base, fallbackCap);
  }

  return clampScore(base, 10, 98);
}

export interface ScoreStabilityInput {
  /** 中位往返延迟（ms） */
  medianMs: number;
  /** 抖动（如 P95 - median 或平均绝对偏差，ms） */
  jitterMs?: number;
  /** 明显突增次数（> 2×median && delta >= 100ms） */
  spikes?: number;
  /** 超时次数 */
  timeouts?: number;
  /** 总采样次数（用于计算超时比例） */
  totalSamples?: number;
}

export function scoreStability(input: ScoreStabilityInput): number {
  const median = Number.isFinite(input.medianMs) ? Math.max(0, input.medianMs) : 200;
  const jitter =
    typeof input.jitterMs === 'number' && Number.isFinite(input.jitterMs)
      ? Math.max(0, input.jitterMs)
      : 0;
  const spikes =
    typeof input.spikes === 'number' && Number.isFinite(input.spikes) ? Math.max(0, input.spikes) : 0;
  const timeouts =
    typeof input.timeouts === 'number' && Number.isFinite(input.timeouts)
      ? Math.max(0, input.timeouts)
      : 0;
  const totalSamples =
    typeof input.totalSamples === 'number' && input.totalSamples > 0 ? input.totalSamples : 10;

  let base: number;
  if (median <= 30) base = 96;
  else if (median <= 50) base = 96 - ((median - 30) / 20) * 6; // 90–96
  else if (median <= 100) base = 89 - ((median - 50) / 50) * 15; // 74–89
  else if (median <= 180) base = 73 - ((median - 100) / 80) * 23; // 50–73
  else if (median <= 300) base = 49 - ((median - 180) / 120) * 19; // 30–49
  else base = Math.max(12, 30 - ((median - 300) / 300) * 18);

  // 抖动扣分（单次小波动不严罚）
  const jitterPenalty = jitter <= 15 ? 0 : Math.min(18, ((jitter - 15) / 120) * 18);
  // 突增扣分（孤立 1 次轻微扣 3 分，不误判为持续卡顿）
  const spikePenalty =
    spikes === 0 ? 0 : spikes === 1 ? 3 : Math.min(28, 3 + (spikes - 1) * 3.5);
  // 超时扣分
  const timeoutRatio = Math.min(1, timeouts / totalSamples);
  const timeoutPenalty = timeouts === 0 ? 0 : Math.min(35, timeouts * 6 + timeoutRatio * 20);

  return clampScore(base - jitterPenalty - spikePenalty - timeoutPenalty, 10, 98);
}

export interface ScoreRouteHealthInput {
  hasIpv4: boolean;
  hasIntlIpv6: boolean;
  hasDomesticIpv6?: boolean;
  /** IPv6 探测超时且疑似半残黑洞 */
  ipv6Blackhole?: boolean;
  /** 国际 IPv6 与 IPv4 出口地区冲突 */
  ipv6CrossRegion?: boolean;
  /** 国内常用探测点绕行海外出口或明显经代理拉长 */
  domesticDetour?: boolean;
  /** 国内外按预期直连/分流 */
  splitRoutingNormal?: boolean;
  /** 可达探测端点数（用于区分极端断网） */
  reachableEndpoints?: number;
}

export function scoreRouteHealth(input: ScoreRouteHealthInput): number {
  if (!input.hasIpv4 && !input.hasIntlIpv6 && !input.hasDomesticIpv6) {
    return input.reachableEndpoints && input.reachableEndpoints > 0 ? 45 : 15;
  }

  let score: number;
  if (input.ipv6Blackhole && input.domesticDetour) {
    score = 18;
  } else if (input.ipv6Blackhole) {
    score = 22;
  } else if (input.domesticDetour) {
    score = 25;
  } else if (input.hasIpv4 && (input.hasIntlIpv6 || input.hasDomesticIpv6)) {
    score = input.ipv6CrossRegion ? 68 : 95;
  } else if (input.hasIpv4) {
    // 仅单栈 IPv4 且无黑洞、无绕行
    score = 88;
  } else {
    score = 72;
  }

  if (input.splitRoutingNormal === false && score > 60) {
    score -= 10;
  }

  return clampScore(score, 10, 98);
}

/** 将 Mbps 或 MB/s 转换为标准 Mbps；拒绝 0、负数、NaN、Infinity */
export function convertBandwidthToMbps(
  value: number,
  unit: BoostBandwidthUnit = 'Mbps',
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const factor = unit === 'MB/s' ? 8 : 1;
  return Number((value * factor).toFixed(2));
}

function scoreDownstreamMbps(downMbps: number): number {
  if (downMbps >= 150) return 95;
  if (downMbps >= 100) return 88 + ((downMbps - 100) / 50) * 7;
  if (downMbps >= 50) return 74 + ((downMbps - 50) / 50) * 14;
  if (downMbps >= 20) return 56 + ((downMbps - 20) / 30) * 18;
  if (downMbps >= 5) return 35 + ((downMbps - 5) / 15) * 21;
  return Math.max(10, (downMbps / 5) * 35);
}

function scoreUpstreamMbps(upMbps: number): number {
  if (upMbps >= 30) return 95;
  if (upMbps >= 20) return 84 + ((upMbps - 20) / 10) * 11;
  if (upMbps >= 10) return 68 + ((upMbps - 10) / 10) * 16;
  if (upMbps >= 5) return 50 + ((upMbps - 5) / 5) * 18;
  if (upMbps >= 2) return 30 + ((upMbps - 2) / 3) * 20;
  return Math.max(10, (upMbps / 2) * 30);
}

/**
 * 手填可用带宽打分器：
 * - unit === 'MB/s' 时自动 ×8 转为 Mbps
 * - 仅填下行时按 100% 下行计；同时填上下行时按 下行 0.7 / 上行 0.3 加权
 * - 拒绝负数 / NaN / 0 / Infinity，返回 null
 */
export function scoreManualBandwidth(
  down: number,
  up?: number | null,
  unit: BoostBandwidthUnit = 'Mbps',
): number | null {
  const downMbps = convertBandwidthToMbps(down, unit);
  if (downMbps === null) return null;

  const dScore = scoreDownstreamMbps(downMbps);
  if (up === undefined || up === null) {
    return clampScore(dScore, 10, 98);
  }

  const upMbps = convertBandwidthToMbps(up, unit);
  if (upMbps === null) return null;

  const uScore = scoreUpstreamMbps(upMbps);
  return clampScore(dScore * 0.7 + uScore * 0.3, 10, 98);
}

export function evaluateManualBandwidth(
  input: BoostManualBandwidthInput,
): BoostManualBandwidthApplied | null {
  const downMbps = convertBandwidthToMbps(input.down, input.unit);
  if (downMbps === null) return null;

  const hasUp = input.up !== undefined && input.up !== null;
  const upMbps = hasUp ? convertBandwidthToMbps(input.up!, input.unit) : null;
  if (hasUp && upMbps === null) return null;

  const score = scoreManualBandwidth(input.down, hasUp ? input.up : null, input.unit);
  if (score === null) return null;

  return {
    rawDown: input.down,
    rawUp: hasUp ? input.up! : null,
    unit: input.unit,
    downMbps,
    upMbps,
    score,
  };
}

/**
 * 高负载抗压（满载相对空闲额外延迟增幅 +Δms）打分器：
 * - ≤ 20ms：85–95
 * - 21–80ms：65–84
 * - 81–200ms：40–64
 * - 201–300ms：30–39
 * - > 300ms：15–29
 */
export function scoreBufferbloat(deltaMs: number): number | null {
  if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs)) return null;
  const ms = Math.max(0, deltaMs);
  if (ms <= 20) return clampScore(95 - (ms / 20) * 10, 85, 95);
  if (ms <= 80) return clampScore(84 - ((ms - 20) / 60) * 19, 65, 84);
  if (ms <= 200) return clampScore(64 - ((ms - 80) / 120) * 24, 40, 64);
  if (ms <= 300) return clampScore(39 - ((ms - 200) / 100) * 9, 30, 39);
  return clampScore(29 - ((ms - 300) / 250) * 14, 15, 29);
}

// ============================================================================
// 百分位参考分布、贝叶斯平滑融合与高分庆祝判定（单一真源）
// ============================================================================

/** 单调平滑参考分布锚点：[综合分, 超过用户百分比] */
export const BOOST_PERCENTILE_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [30, 5],
  [50, 16],
  [60, 28],
  [63, 33],
  [70, 46],
  [75, 58],
  [80, 69],
  [85, 80],
  [90, 89],
  [94, 95],
  [95, 96],
  [98, 98],
  [100, 99],
] as const;

/** 贝叶斯平滑先验伪样本总量（冷启动参考分布权重） */
export const BOOST_PERCENTILE_PRIOR_WEIGHT = 200;

/** 百分位口径演进阈值：参考 → 混合 → 全站实时 */
export const BOOST_PERCENTILE_SAMPLE_THRESHOLDS = {
  blendedMin: 100,
  liveMin: 500,
} as const;

function interpolateReferencePercentile(score: number): number {
  const safe = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 0;
  const anchors = BOOST_PERCENTILE_ANCHORS;
  if (safe <= anchors[0][0]) return anchors[0][1];
  const last = anchors[anchors.length - 1];
  if (safe >= last[0]) return last[1];

  for (let i = 1; i < anchors.length; i += 1) {
    const [x1, y1] = anchors[i];
    if (safe <= x1) {
      const [x0, y0] = anchors[i - 1];
      const span = x1 - x0;
      if (span <= 0) return y1;
      const t = (safe - x0) / span;
      return y0 + t * (y1 - y0);
    }
  }
  return last[1];
}

/**
 * 基于参考锚点线性插值计算综合分对应百分位（严格夹在 [1, 99]，永不标 100）。
 */
export function computeReferencePercentile(score: number): number {
  const raw = interpolateReferencePercentile(score);
  return Math.max(1, Math.min(99, Math.round(raw)));
}

function resolvePercentileBasis(sampleCount: number): {
  basis: BoostPercentileBasis;
  basisLabel: string;
} {
  if (sampleCount >= BOOST_PERCENTILE_SAMPLE_THRESHOLDS.liveMin) {
    return {
      basis: 'live',
      basisLabel: `基于 ${sampleCount} 次匿名体检`,
    };
  }
  if (sampleCount >= BOOST_PERCENTILE_SAMPLE_THRESHOLDS.blendedMin) {
    return {
      basis: 'blended',
      basisLabel: `结合 ${sampleCount} 次匿名体检`,
    };
  }
  return {
    basis: 'reference',
    basisLabel: '参考公开体验分布',
  };
}

function computeEmpiricalMassAtScore(buckets: readonly number[], score: number): {
  massBelowOrMid: number;
  bucketTotal: number;
} {
  if (!Array.isArray(buckets) || buckets.length === 0) {
    return { massBelowOrMid: 0, bucketTotal: 0 };
  }

  const normalized = new Array<number>(101).fill(0);
  let bucketTotal = 0;
  const len = Math.min(101, buckets.length);
  for (let i = 0; i < len; i += 1) {
    const raw = buckets[i];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      normalized[i] = raw;
      bucketTotal += raw;
    }
  }

  if (bucketTotal <= 0) {
    return { massBelowOrMid: 0, bucketTotal: 0 };
  }

  const massAtInteger = (idx: number): number => {
    const k = Math.max(0, Math.min(100, idx));
    let below = 0;
    for (let i = 0; i < k; i += 1) {
      below += normalized[i];
    }
    return below + 0.5 * normalized[k];
  };

  const clamped = Math.max(0, Math.min(100, score));
  const lo = Math.floor(clamped);
  const hi = Math.ceil(clamped);
  if (lo === hi) {
    return { massBelowOrMid: massAtInteger(lo), bucketTotal };
  }
  const frac = clamped - lo;
  const mLo = massAtInteger(lo);
  const mHi = massAtInteger(hi);
  return {
    massBelowOrMid: mLo + frac * (mHi - mLo),
    bucketTotal,
  };
}

/**
 * 先验参考分布（伪样本量 200）与全站匿名分数分桶做贝叶斯平滑融合：
 * - realTotal === 0 时精准还原参考分布（63→33, 85→80, 94→95, 100→99）；
 * - 随着匿名样本增长平滑过渡：reference (<100) → blended (100–499) → live (>=500)；
 * - 结果严格单调且夹在 [1, 99]。
 */
export function computeBlendedPercentile(
  score: number,
  realBuckets: readonly number[],
  realTotal: number,
): BoostPercentileInfo {
  const safeScore = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 0;
  const priorProportion = interpolateReferencePercentile(safeScore) / 100;
  const { massBelowOrMid, bucketTotal } = computeEmpiricalMassAtScore(realBuckets, safeScore);
  const safeRealTotal =
    typeof realTotal === 'number' && Number.isFinite(realTotal) && realTotal > 0
      ? Math.floor(realTotal)
      : 0;
  const sampleCount = safeRealTotal > 0 ? safeRealTotal : Math.floor(bucketTotal);

  const blendedRatio =
    bucketTotal > 0
      ? (BOOST_PERCENTILE_PRIOR_WEIGHT * priorProportion + massBelowOrMid) /
        (BOOST_PERCENTILE_PRIOR_WEIGHT + bucketTotal)
      : priorProportion;

  const percentile = Math.max(1, Math.min(99, Math.round(blendedRatio * 100)));
  const { basis, basisLabel } = resolvePercentileBasis(sampleCount);

  return {
    percentile,
    basis,
    sampleCount,
    basisLabel,
  };
}

export interface BoostHighScoreCelebrationInput {
  score: number | null;
  retestOutcome?: BoostRetestOutcome | null;
  totalDelta?: number | null;
}

/**
 * 高分庆祝特效触发单一真源：
 * - 首次/普通报告：score >= 90；
 * - 复测报告：score >= 90，或改善/部分改善且 score >= 85 且 totalDelta >= 15。
 */
export function isHighScoreCelebration(input: BoostHighScoreCelebrationInput): boolean {
  const { score, retestOutcome = null, totalDelta = null } = input;
  if (score === null || !Number.isFinite(score)) return false;
  if (score >= 90) return true;
  if (
    (retestOutcome === 'improved' || retestOutcome === 'partial') &&
    score >= 85 &&
    typeof totalDelta === 'number' &&
    Number.isFinite(totalDelta) &&
    totalDelta >= 15
  ) {
    return true;
  }
  return false;
}

// ============================================================================
// 安全与隐私专项体检评估规则（单一真源 · 严守诚实边界与防误报护栏）
// ============================================================================

export const BOOST_SAFETY_BOUNDARY_NOTE =
  '网页只在浏览器内做只读检查，看不到 Wi-Fi 加密方式、同名钓鱼热点或本机根证书；即使全项正常，公共网络下也建议做一次本机核对。';

export const BOOST_SAFETY_CHECK_ORDER: readonly BoostSafetyCheckKey[] = [
  'transport_integrity',
  'proxy_interception',
  'dns_privacy',
  'webrtc_exposure',
  'exit_reputation',
] as const;

export interface BoostSafetyApiOutcome {
  kind:
    | 'ok'
    | 'opaque_redirect'
    | 'tampered_body'
    | 'captive_portal_511'
    | 'rate_limited'
    | 'unavailable';
  data?: BoostSafetyApiResponse | null;
  httpStatus?: number | null;
}

export interface BoostSafetyEvaluationInput {
  env?: BoostEnvId | '';
  /** 当前页面协议（如 'https:' / 'http:'） */
  pageProtocol?: string | null;
  /** 当前页面主机名（如 'ipqc.cc' / 'localhost'） */
  pageHostname?: string | null;
  /** window.isSecureContext */
  isSecureContext?: boolean | null;
  /** GET /api/network-boost/safety?n=<nonce> 探测结果 */
  safetyApi?: BoostSafetyApiOutcome | null;
  /** 复用 egress.ts 已采 cloudflare / chinaCf trace 的 tls 字段 */
  traceTls?: string | null;
  /** observeDnsDetailed 探测状态 */
  dnsObserver?: {
    probeRan: boolean;
    unexpectedHttpResponse: boolean;
  } | null;
  /** 阶段 1+3 DNS 探测聚合的解析器列表 */
  dnsResolvers?: readonly DnsResolverInfo[] | null;
  /** 海外出口国家码（供海外 DNS 源比对） */
  intlExitCountry?: string | null;
  /** 本站出口国家码（供 IPQC DNS 源比对） */
  siteExitCountry?: string | null;
  /** 阶段 3 重算后的 WebRTC 探测报告 */
  webrtcReport?: WebRtcReport | null;
  /** 阶段 3 分流判定 */
  splitAssessment?: SplitRoutingAssessment | null;
  /** 主出口 IP（仅用于纯内存 /16 与 CGNAT 对比，绝不输出到任何文本） */
  primaryExitIp?: string | null;
  /** 主出口国家码 */
  primaryCountry?: string | null;
  /** 国内站回显 IP（仅用于纯内存对比，绝不输出到任何文本） */
  chinaExitIp?: string | null;
  /** 是否检出代理/分流/中继信号（用于大陆 CGNAT 豁免判定） */
  hasProxyOrSplitSignal?: boolean;
  /** 可选时间戳 */
  checkedAt?: string;
}

export function formatSafetyLevelLabel(level: BoostSafetyLevel): string {
  switch (level) {
    case 'ok':
      return '正常';
    case 'warn':
      return '提醒';
    case 'risk':
      return '风险';
    default:
      return '无法判定';
  }
}

export function formatSafetyOverallBadge(
  overall: BoostSafetyLevel,
  counts: BoostSafetyCounts,
): string {
  if (overall === 'risk') {
    return counts.risk > 0 ? `发现 ${counts.risk} 项风险` : '发现安全风险';
  }
  if (overall === 'warn') {
    return counts.warn > 0 ? `发现 ${counts.warn} 项提醒` : '发现安全提醒';
  }
  if (overall === 'ok') {
    return '未见明显异常';
  }
  return '部分项无法判定';
}

export function summarizeSafetyCounts(
  checks: readonly BoostSafetyCheckItem[],
): BoostSafetyCounts {
  let ok = 0;
  let warn = 0;
  let risk = 0;
  let unknown = 0;
  for (const item of checks) {
    if (item.level === 'ok') ok += 1;
    else if (item.level === 'warn') warn += 1;
    else if (item.level === 'risk') risk += 1;
    else unknown += 1;
  }
  return {
    ok,
    warn,
    risk,
    unknown,
    total: checks.length,
  };
}

/**
 * 聚合安全等级（严守短板木桶原则，绝不打安全百分制分）：
 * - >= 1 个 risk -> 'risk'
 * - 否则 >= 1 个 warn -> 'warn'
 * - 否则 ok >= 2 -> 'ok'
 * - 否则 -> 'unknown'
 */
export function aggregateSafetyOverall(counts: BoostSafetyCounts): BoostSafetyLevel {
  if (counts.risk > 0) return 'risk';
  if (counts.warn > 0) return 'warn';
  if (counts.ok >= 2) return 'ok';
  return 'unknown';
}

export function buildSafetyBlindSpots(
  env?: BoostEnvId | '',
): readonly BoostSafetyBlindSpot[] {
  const wifiFocus =
    env === 'hotel'
      ? '核对前台官方 Wi-Fi 名称与锁图标；无密码开放网络避免登录重要账号，必要时切回手机流量。'
      : env === 'home'
        ? '检查路由器已启用 WPA2/WPA3 加密、关闭一键配网并修改默认管理密码。'
        : env === 'corp'
          ? '确认连接企业或校园认证 Wi-Fi，避免误连无密码访客热点。'
          : env === 'hotspot'
            ? '确认个人热点已设高强度 WPA2/WPA3 密码，用完即关。'
            : '连接公共网络时核对官方 Wi-Fi 名称与锁图标，无密码开放热点避免处理重要账号。';

  const lanFocus =
    env === 'hotel'
      ? '关闭隔空投送（改为仅联系人或关闭）与文件共享；Windows 设为「公用网络」并开启防火墙。'
      : env === 'home'
        ? '定期在路由器后台排查陌生蹭网设备，来客尽量接入独立访客 Wi-Fi。'
        : env === 'corp'
          ? '办公网设备密集，关闭非必要本机共享，不随意访问未知共享目录。'
          : env === 'hotspot'
            ? '仅自用设备相连时风险较低，偶尔核对热点已连设备数量即可。'
            : '在陌生或共享 Wi-Fi 下建议关闭隔空投送与文件共享，Windows 保持公用网络与防火墙开启。';

  const deviceFocus =
    env === 'hotel'
      ? '严禁安装网页登录认证弹出的「安全证书 / 上网插件 / 描述文件」；关闭不用的远程端口。'
      : env === 'home'
        ? '排查曾使用抓包工具或旧代理后残留的系统代理与自装根证书。'
        : env === 'corp'
          ? '受管电脑常由 IT 安装企业审计根证书与代理，切勿私自删除；私人敏感操作建议换个人设备或手机流量。'
          : env === 'hotspot'
            ? '排查本机残留全局代理，注意本地开发服务勿对外监听共享热点网段。'
            : '定期核对系统代理配置、对外监听端口与自装根证书，切勿安装来历不明的证书或描述文件。';

  return [
    {
      key: 'wifi_layer',
      label: 'Wi-Fi 加密与钓鱼热点',
      reason:
        '浏览器沙盒无法读取当前无线加密方式（无密码 / 旧加密 / WPA2 / WPA3）及热点硬件来源，无法识别同名钓鱼热点。',
      envFocus: wifiFocus,
      isPrimaryForEnv: env === 'hotel',
    },
    {
      key: 'lan_isolation',
      label: '局域网设备隔离与嗅探',
      reason:
        '浏览器无法扫描同网陌生设备、无法验证路由器是否开启设备隔离，也看不到底层网关映射表是否被同网篡改。',
      envFocus: lanFocus,
      isPrimaryForEnv: env === 'hotel',
    },
    {
      key: 'device_trust_surface',
      label: '本机证书、代理与开放端口',
      reason:
        '浏览器无法读取系统是否装有自装或第三方根证书、无法读取系统代理配置，也无法列出本机对外监听端口。',
      envFocus: deviceFocus,
      isPrimaryForEnv: env === 'home' || env === 'corp' || env === 'hotspot',
    },
  ];
}

export function applyEnvToSafetyReport(
  safety: BoostSafetyReport,
  env?: BoostEnvId | '',
): BoostSafetyReport {
  return {
    ...safety,
    blindSpots: buildSafetyBlindSpots(env),
  };
}

function normalizeCountryCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cc = raw.trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(cc) && cc !== 'XX' && cc !== 'T1') return cc;
  return null;
}

function isLocalDevHost(hostname: string | null | undefined): boolean {
  if (!hostname) return false;
  const h = hostname.trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || h.endsWith('.local');
}

function sameIpv4Slash16(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || !isValidIpv4(a) || !isValidIpv4(b)) return false;
  const pa = a.split('.');
  const pb = b.split('.');
  return pa[0] === pb[0] && pa[1] === pb[1];
}

function formatProxySignalLabel(sig: BoostProxyHeaderSignal): string {
  switch (sig) {
    case 'via_header':
      return '中间代理转发标记';
    case 'forwarded_header':
      return '多跳转发链路记录';
    case 'enterprise_proxy_header':
      return '企业或安全网关代理标识';
    case 'multi_hop_xff':
      return '多级公网中转转发链';
  }
}

function safeProviderNames(resolvers: readonly DnsResolverInfo[]): string[] {
  const names = new Set<string>();
  for (const resolver of resolvers) {
    const label = resolveDnsProviderName(resolver).trim();
    if (label && !containsIpLiteral(label)) {
      names.add(label);
    }
  }
  return [...names].slice(0, 3);
}

function isKnownMajorPublicDns(resolver: DnsResolverInfo): boolean {
  if (isPublicAnycastDns(resolver.isp, resolver.ip)) return true;
  const provider = resolveDnsProviderName(resolver);
  return /阿里公共 DNS|腾讯 DNSPod|114 DNS/i.test(provider);
}

function isUnrecognizedDnsProvider(resolver: DnsResolverInfo): boolean {
  const provider = resolveDnsProviderName(resolver);
  if (isKnownMajorPublicDns(resolver)) return false;
  if (!resolver.isp || !resolver.isp.trim()) return true;
  return /解析服务器$/.test(provider);
}

function evaluateTransportIntegrityCheck(input: BoostSafetyEvaluationInput): BoostSafetyCheckItem {
  const label = '连接传输加密与防篡改';
  const boundary =
    '网页观测边界：可核对当前页面加密协议与同源只读校验完整性，但无法判断本机是否已信任第三方代理根证书。';
  const protocol = (input.pageProtocol ?? '').toLowerCase();
  const localDev = isLocalDevHost(input.pageHostname);
  const api = input.safetyApi ?? null;
  const tls = (input.traceTls ?? '').trim();
  const isWeakTls = /^off$/i.test(tls) || /^TLSv?1\.[01]$/i.test(tls);
  const isModernTls = /^TLSv?1\.[23]$/i.test(tls);

  if (!localDev && (protocol === 'http:' || input.isSecureContext === false)) {
    return {
      key: 'transport_integrity',
      label,
      level: 'risk',
      shortReadout: '当前页面走明文连接，存在窃听与改写风险',
      detail:
        '当前网页未使用加密传输，浏览内容在公共或共享网络中容易被中间设备窃听或改写，请改用 https 地址访问或暂时切回手机流量。',
      boundary,
      actionHint: '请确认浏览器地址栏带锁且为 https 开头，避免在明文页面输入任何账号密码。',
    };
  }

  if (api?.kind === 'opaque_redirect') {
    return {
      key: 'transport_integrity',
      label,
      level: 'risk',
      shortReadout: '同源校验请求被异常跳转拦截',
      detail:
        '发往本站的只读校验请求收到了非预期的重定向响应，常见于尚未放行的公共网络登录拦截或异常流量劫持，当前暂不建议处理敏感账号。',
      boundary,
      actionHint: '如在酒店或公共 Wi-Fi，先完成官方网页登录认证后再复测；切勿安装弹窗提示的证书或插件。',
    };
  }

  if (api?.kind === 'tampered_body') {
    return {
      key: 'transport_integrity',
      label,
      level: 'risk',
      shortReadout: '同源校验内容异常，疑似经过内容改写',
      detail:
        '本站校验接口返回了非预期格式或校验串不一致，说明连接路径中可能存在中间代理注入、异常缓存或内容篡改。',
      boundary,
      actionHint: '建议检查系统代理与浏览器扩展，或在公共网络下直接切回手机移动数据。',
    };
  }

  if (isWeakTls) {
    return {
      key: 'transport_integrity',
      label,
      level: 'risk',
      shortReadout:
        tls.toLowerCase() === 'off'
          ? '边缘探测未启用加密握手'
          : `加密协议版本过旧（${tls}）`,
      detail:
        '观测到外部边缘握手未启用加密或退回到了已淘汰的旧版加密协议，存在协议降级风险，建议核查浏览器版本与中间代理配置。',
      boundary,
      actionHint: '请更新浏览器并核对是否存在旧版代理或安全软件拦截加密流量。',
    };
  }

  if (api?.kind === 'captive_portal_511') {
    return {
      key: 'transport_integrity',
      label,
      level: 'warn',
      shortReadout: '当前网络要求先完成网页登录认证',
      detail:
        '同源校验收到需要网络认证的提示（HTTP 511），在酒店、机场或校园 Wi-Fi 中需先完成登录放行后再复测。',
      boundary,
      actionHint: '先在浏览器完成该 Wi-Fi 的登录认证页面，切勿下载陌生描述文件或根证书。',
    };
  }

  if (localDev && protocol === 'http:') {
    return {
      key: 'transport_integrity',
      label,
      level: 'unknown',
      shortReadout: '本地开发环境连接，仅线上加密站点可完整校验',
      detail:
        '当前运行在本地回环开发地址，不参与线上加密传输判定；部署到线上 https 域名后将自动执行完整防篡改校验。',
      boundary,
    };
  }

  if (api?.kind === 'rate_limited') {
    return {
      key: 'transport_integrity',
      label,
      level: 'unknown',
      shortReadout: '校验请求暂时限流，稍后可复测',
      detail:
        '短时间内安全校验次数较多触发了接口保护，本次暂无法完成同源完整性核对，不会误判为安全风险。',
      boundary,
    };
  }

  if (api?.kind !== 'ok') {
    return {
      key: 'transport_integrity',
      label,
      level: 'unknown',
      shortReadout: '同源校验接口暂不可达，无法判定',
      detail:
        '发往本站校验接口的请求超时或中断，可能是网络瞬间抖动或被防火墙拦截；按严谨口径记为无法判定，不造假正常或风险。',
      boundary,
    };
  }

  const hasHttpsContext =
    protocol === 'https:' || (protocol === '' && input.isSecureContext === true);
  if (!hasHttpsContext) {
    return {
      key: 'transport_integrity',
      label,
      level: 'unknown',
      shortReadout: '缺少浏览器安全上下文信息，无法完整判定',
      detail:
        '同源校验串回显一致，但当前运行环境未提供页面加密上下文信息，按诚实口径记为无法判定。',
      boundary,
    };
  }

  return {
    key: 'transport_integrity',
    label,
    level: 'ok',
    shortReadout: isModernTls
      ? `HTTPS 加密正常（${tls}）· 校验一致`
      : 'HTTPS 加密与同源校验一致',
    detail: isModernTls
      ? `当前页面运行在浏览器安全上下文中，同源随机校验串回显严格一致，且边缘加密握手为 ${tls}，未见强制跳转、降级或内容改写迹象。`
      : '当前页面运行在浏览器安全上下文中，同源随机校验串回显严格一致，未见异常跳转或内容改写迹象。',
    boundary,
  };
}

function evaluateProxyInterceptionCheck(input: BoostSafetyEvaluationInput): BoostSafetyCheckItem {
  const label = '中间代理与异常代答';
  const boundary =
    '网页观测边界：已剔除本站自身与常规托管边缘反代，仅检出外部中间代理与异常代答；浏览器静默拦截的自签证书劫持或纯明文劫持网页看不到。';
  const api = input.safetyApi ?? null;
  const signals = api?.kind === 'ok' ? (api.data?.transport.proxySignals ?? []) : [];
  const dnsObserver = input.dnsObserver ?? null;

  if (dnsObserver?.unexpectedHttpResponse) {
    return {
      key: 'proxy_interception',
      label,
      level: 'risk',
      shortReadout: '无记录测试域名收到异常代答',
      detail:
        '向本应无地址记录的专用测试域名发起请求时竟然收到了网页响应，高度指向当前网络存在网址解析劫持或具备受信任根证书的解密代理在主动代答。',
      boundary,
      actionHint:
        input.env === 'corp'
          ? '如在公司或学校受管电脑上，这可能来自企业安全审计网关；私人敏感操作请换个人设备或手机流量。'
          : '请立即核查系统 DNS、系统代理和自装根证书，或在公共 Wi-Fi 下先开启浏览器加密 DNS。',
    };
  }

  if (signals.length > 0) {
    const signalText = signals.map(formatProxySignalLabel).join('、');
    const isCorp = input.env === 'corp';
    return {
      key: 'proxy_interception',
      label,
      level: 'warn',
      shortReadout: isCorp
        ? '检出中间代理转发特征（常见于企业安全网关）'
        : `检出外部中间代理特征（${signalText}）`,
      detail: isCorp
        ? `请求到达本站前携带了外部代理特征（${signalText}）。在公司或学校网络中这通常对应企业安全网关，请勿私改受管策略；处理私人银行或个人账号时建议使用手机流量。`
        : `请求到达本站前携带了外部代理特征（${signalText}），说明流量可能经过了额外的中转代理或抓包工具。如非你主动开启的代理，建议核查系统代理与浏览器扩展。`,
      boundary,
      actionHint: isCorp
        ? '核实是否为公司或学校统一网关；私人敏感操作建议切回手机网络。'
        : '核对系统网络设置中的代理开关与浏览器代理扩展。',
    };
  }

  if (api?.kind === 'ok') {
    const observerSuffix = dnsObserver?.probeRan
      ? '，且无记录测试域名均正常拒绝、未见异常代答'
      : '';
    return {
      key: 'proxy_interception',
      label,
      level: 'ok',
      shortReadout: '未检出外部中间代理或异常代答',
      detail: `已过滤常规托管反代，未在请求中检出外部透明代理或企业网关转发特征${observerSuffix}。`,
      boundary,
    };
  }

  return {
    key: 'proxy_interception',
    label,
    level: 'unknown',
    shortReadout:
      api?.kind === 'rate_limited'
        ? '校验请求限流，暂无法核查中间代理'
        : '安全校验暂不可达，无法判定是否存在中间代理',
    detail:
      '本次未能连上本站安全校验接口，无法核对请求是否经过外部中间代理；按严谨口径记为无法判定。',
    boundary,
  };
}

function evaluateDnsPrivacyCheck(input: BoostSafetyEvaluationInput): BoostSafetyCheckItem {
  const label = '网址解析隐私与归属';
  const boundary =
    '网页观测边界：可识别实际替你查网址的递归解析服务商与地区归属，但看不到本机或路由器是否启用了加密 DNS 传输。';

  const resolvers = input.dnsResolvers ?? [];
  if (resolvers.length === 0) {
    return {
      key: 'dns_privacy',
      label,
      level: 'unknown',
      shortReadout: '未测得网址解析服务商（探测超时或被拦截）',
      detail:
        '随机子域递归解析探测未收到上游返回，可能是网络延迟偏高或当前环境屏蔽了外部探测域名，暂无法核对网址解析归属。',
      boundary,
    };
  }

  const intlCC = normalizeCountryCode(input.intlExitCountry);
  const siteCC = normalizeCountryCode(input.siteExitCountry);
  const intlResolvers = resolvers.filter((r) => /browserleaks|fastly|surfshark/i.test(r.source));
  const siteResolvers = resolvers.filter((r) => /IPQC DNS/i.test(r.source));

  // 风险判定：分轨核对防国内分流误报
  const intlCnLeak =
    intlResolvers.length > 0 && intlCC !== null && intlCC !== 'CN'
      ? intlResolvers.filter(isChineseIspDns)
      : [];
  const siteCnLeak =
    intlResolvers.length === 0 && siteResolvers.length > 0 && siteCC !== null && siteCC !== 'CN'
      ? siteResolvers.filter(isChineseIspDns)
      : [];
  const cnLeaks = intlCnLeak.length > 0 ? intlCnLeak : siteCnLeak;

  if (cnLeaks.length > 0) {
    const leakNames = safeProviderNames(cnLeaks);
    const providerHint = leakNames.length > 0 ? `（${leakNames.join('、')}）` : '';
    return {
      key: 'dns_privacy',
      label,
      level: 'risk',
      shortReadout: `海外通道仍由国内解析服务器查网址${providerHint}`,
      detail: `当前海外出口不在中国大陆，但海外测试域名的网址解析仍落到了国内解析服务商${providerHint}，说明网址查询可能未经过预期加密通道。`,
      boundary,
      actionHint: '在浏览器安全设置或代理客户端中开启加密 DNS 并核对解析分流规则。',
    };
  }

  // 提醒判定 1：分轨存在跨区且非全球公共 Anycast DNS
  const crossRegionNonPublic: DnsResolverInfo[] = [];
  for (const r of intlResolvers) {
    const rCC = normalizeCountryCode(r.country);
    if (intlCC && rCC && rCC !== intlCC && !isPublicAnycastDns(r.isp, r.ip)) {
      crossRegionNonPublic.push(r);
    }
  }
  for (const r of siteResolvers) {
    const rCC = normalizeCountryCode(r.country);
    if (
      siteCC &&
      rCC &&
      rCC !== siteCC &&
      !isPublicAnycastDns(r.isp, r.ip) &&
      !crossRegionNonPublic.includes(r)
    ) {
      crossRegionNonPublic.push(r);
    }
  }
  // 兜底：若存在既不带海外源也不带 IPQC DNS 标记的自定义测试解析器，按主出口比对
  const otherResolvers = resolvers.filter(
    (r) => !intlResolvers.includes(r) && !siteResolvers.includes(r),
  );
  const fallbackCC = intlCC ?? siteCC;
  for (const r of otherResolvers) {
    const rCC = normalizeCountryCode(r.country);
    if (fallbackCC && rCC && rCC !== fallbackCC && !isPublicAnycastDns(r.isp, r.ip)) {
      crossRegionNonPublic.push(r);
    }
  }

  if (crossRegionNonPublic.length > 0) {
    const names = safeProviderNames(crossRegionNonPublic);
    const nameHint = names.length > 0 ? `（${names.join('、')}）` : '';
    return {
      key: 'dns_privacy',
      label,
      level: 'warn',
      shortReadout: `解析服务商地区与当前出口不一致${nameHint}`,
      detail: `负责查网址的递归解析服务器${nameHint}所在地区与当前网页出口不同，且不属于常见全球公共解析服务。这并不一定代表危险，但建议确认是否符合你的网络配置。`,
      boundary,
      actionHint: '核对系统网络 DNS 设置，或在浏览器中改用熟悉的主流加密 DNS。',
    };
  }

  const allNames = safeProviderNames(resolvers);
  const hasKnownMajorPublic = resolvers.some(isKnownMajorPublicDns);

  // 提醒判定 2：酒店/公共 Wi-Fi 且未用主流公共 DNS
  if (input.env === 'hotel' && !hasKnownMajorPublic) {
    const nameHint = allNames.length > 0 ? `（${allNames.join('、')}）` : '';
    return {
      key: 'dns_privacy',
      label,
      level: 'warn',
      shortReadout: `公共 Wi-Fi 正在使用本地默认解析${nameHint}，建议开启加密 DNS`,
      detail: `当前检出的解析服务器${nameHint}属于本地或非主流公共解析。在酒店或公共 Wi-Fi 下，本地网关更容易记录或干扰未加密的网址查询，完成网页登录认证后建议开启浏览器加密 DNS。`,
      boundary,
      actionHint: '完成酒店网页登录认证后，在浏览器或系统设置中启用主流加密 DNS。',
    };
  }

  // 提醒判定 3：非公司场景下所有解析器均无法识别服务商
  if (input.env !== 'corp' && resolvers.every(isUnrecognizedDnsProvider)) {
    return {
      key: 'dns_privacy',
      label,
      level: 'warn',
      shortReadout: '未能识别当前网址解析服务商归属',
      detail:
        '本次测到了替你查网址的解析节点，但无法匹配到常见运营商或主流公共解析服务商。在陌生 Wi-Fi 下建议核对系统 DNS 或启用加密 DNS。',
      boundary,
      actionHint: '核对系统网络设置中的 DNS 地址，确认并非陌生手动配置。',
    };
  }

  // 无法判定：缺少任何出口国家可比对，且解析器也非已知主流公共 DNS
  if (!intlCC && !siteCC && !hasKnownMajorPublic) {
    return {
      key: 'dns_privacy',
      label,
      level: 'unknown',
      shortReadout: '已测得解析服务商，但缺少出口地区可供比对',
      detail:
        '已观测到替你查网址的解析服务商，但本次未能获取网页出口所在地区，无法核对解析归属与出口是否一致。',
      boundary,
    };
  }

  const isConfirmedSplit = Boolean(
    siteCC === 'CN' &&
      intlCC &&
      intlCC !== 'CN' &&
      siteResolvers.length > 0 &&
      intlResolvers.length > 0,
  );
  const nameLabel = allNames.length > 0 ? allNames.join('、') : '常规公共解析';

  return {
    key: 'dns_privacy',
    label,
    level: 'ok',
    shortReadout: isConfirmedSplit
      ? `国内外分流各自解析，未见跨区泄露（${nameLabel}）`
      : hasKnownMajorPublic
        ? `使用主流公共解析（${nameLabel}），未见异常泄露`
        : `解析归属与当前出口一致（${nameLabel}）`,
    detail: isConfirmedSplit
      ? `国内直连通道与海外通道各自使用对应地区或主流公共解析服务（${nameLabel}），符合正常分流表现，未见海外查询泄露至国内运营商解析。`
      : `本次观测到的网址解析服务商为 ${nameLabel}，未见与出口冲突的异常解析归属。`,
    boundary,
  };
}

function evaluateWebRtcExposureCheck(input: BoostSafetyEvaluationInput): BoostSafetyCheckItem {
  const label = '实时通讯地址防泄露';
  const boundary =
    '网页观测边界：仅检测浏览器实时通讯接口是否会向外部暴露额外公网地址，无法替代系统防火墙，也看不到桌面独立软件的直连流量。';

  const rtc = input.webrtcReport ?? null;
  const split = input.splitAssessment ?? null;
  const primaryCC = normalizeCountryCode(input.primaryCountry);

  if (!rtc || rtc.status === 'unknown' || rtc.noticeReason === 'empty_http_exit_list') {
    if (rtc?.unknownReason === 'webrtc_disabled') {
      return {
        key: 'webrtc_exposure',
        label,
        level: 'unknown',
        shortReadout: '浏览器已禁用或限制实时通讯接口（无法判定）',
        detail:
          '当前浏览器未开放实时通讯地址探测接口，网页无法读取外部反射地址，按严谨口径记为无法判定。',
        boundary,
      };
    }
    if (rtc?.unknownReason === 'mdns_only') {
      return {
        key: 'webrtc_exposure',
        label,
        level: 'unknown',
        shortReadout: '浏览器已隐藏本机地址，未返回公网反射（无法判定）',
        detail:
          '浏览器仅返回了隐藏后的本地随机主机名，未获取到公网反射地址，按诚实口径不据此武断判为安全或泄露。',
        boundary,
      };
    }
    if (rtc?.unknownReason === 'private_only') {
      return {
        key: 'webrtc_exposure',
        label,
        level: 'unknown',
        shortReadout: '未获取公网地址，但浏览器暴露了局域网内网地址（无法判定）',
        detail:
          '探测未获取到公网反射地址（因此无法判定公网出口是否泄露），但浏览器向外返回了本机局域网内网地址；在公共 Wi-Fi 下可在浏览器隐私设置中开启地址隐藏。',
        boundary,
        actionHint: '如在意局域网地址暴露，可在浏览器隐私设置中限制实时通讯地址暴露。',
      };
    }
    if (rtc?.unknownReason === 'all_timeout') {
      return {
        key: 'webrtc_exposure',
        label,
        level: 'unknown',
        shortReadout: '实时通讯探测超时，UDP 可能未放行（无法判定）',
        detail:
          '实时通讯探测在限定时间内未收到反射回应，常见于网络或代理未放行相关 UDP 流量，按无法判定处理。',
        boundary,
      };
    }
    if (rtc?.noticeReason === 'empty_http_exit_list') {
      return {
        key: 'webrtc_exposure',
        label,
        level: 'unknown',
        shortReadout: '缺少可比对的网页出口地址（无法判定）',
        detail:
          '虽然收到了实时通讯反射地址，但本次缺少可比对的网页主出口，暂无法判断是否一致。',
        boundary,
      };
    }
    return {
      key: 'webrtc_exposure',
      label,
      level: 'unknown',
      shortReadout: '未能完成实时通讯探测（无法判定）',
      detail:
        '当前环境未能采集到实时通讯反射候选，可能受浏览器隐私策略或网络环境限制，按无法判定处理。',
      boundary,
    };
  }

  const isCrossBorder =
    split?.webrtc === 'cross_border' || (!split && rtc.status === 'critical');

  if (isCrossBorder) {
    // 护栏 1：仅协议族不同（例如主出口 IPv4、实时通讯返回 IPv6）时，仅在 IPv6 归属国确有冲突才判 risk
    if (rtc.noticeReason === 'protocol_family_mismatch') {
      const hasConfirmedV6CountryConflict = rtc.globalStunIps.some((ip) => {
        if (!isValidIpv6(ip)) return false;
        const hintCC = normalizeCountryCode(identifyIpv6ProviderHint(ip)?.countryCode ?? null);
        return Boolean(hintCC && primaryCC && hintCC !== primaryCC);
      });
      if (!hasConfirmedV6CountryConflict) {
        return {
          key: 'webrtc_exposure',
          label,
          level: 'warn',
          shortReadout: '实时通讯返回了不同协议版本地址（未确认跨区冲突）',
          detail:
            '海外实时通讯通道返回了与当前网页主出口协议版本不同的公网地址，尚无法确认归属地区冲突；若希望避免网站读到额外地址，可在浏览器隐私设置中限制实时通讯暴露。',
          boundary,
          actionHint: '如在意额外地址暴露，可在浏览器或代理设置中限制实时通讯直连。',
        };
      }
    }

    // 护栏 2：大陆直连无代理场景的运营商 CGNAT / 地址池防误报
    const leakedEqualsChinaExit = Boolean(
      input.chinaExitIp &&
        input.primaryExitIp &&
        input.chinaExitIp !== input.primaryExitIp &&
        rtc.globalStunIps.includes(input.chinaExitIp),
    );
    const isCnDirectNoProxy =
      primaryCC === 'CN' && !input.hasProxyOrSplitSignal && !leakedEqualsChinaExit;

    if (isCnDirectNoProxy) {
      const referenceIps = [
        ...(split?.mainExits ?? []),
        ...(input.primaryExitIp ? [input.primaryExitIp] : []),
      ];
      const globalLeakedIps =
        rtc.globalStunIps.length > 0 ? rtc.globalStunIps : rtc.leakedIps;
      const allSameSlash16 =
        globalLeakedIps.length > 0 &&
        referenceIps.length > 0 &&
        globalLeakedIps.every((ip) =>
          referenceIps.some((refIp) => sameIpv4Slash16(ip, refIp)),
        );

      if (allSameSlash16) {
        return {
          key: 'webrtc_exposure',
          label,
          level: 'ok',
          shortReadout: '国内直连运营商地址池正常波动，未见跨网泄露',
          detail:
            '当前处于中国大陆直连网络，实时通讯反射地址与网页出口同属同一运营商相邻网段，属于常见的共享出口地址池行为，不视为隐私泄露。',
          boundary,
        };
      }

      return {
        key: 'webrtc_exposure',
        label,
        level: 'warn',
        shortReadout: '实时通讯看到另一网段公网地址（常见于多线宽带或部分分流）',
        detail:
          '当前处于中国大陆直连网络，但海外实时通讯通道看到了与网页出口不在同一网段的公网地址，常见于多线宽带出口切换或部分流量分流，可结合自身网络拓扑确认。',
        boundary,
        actionHint: '如非多线宽带或预期分流，可核对代理工具是否放行了实时通讯直连。',
      };
    }

    return {
      key: 'webrtc_exposure',
      label,
      level: 'risk',
      shortReadout: '实时通讯通道暴露了与当前主出口不一致的公网地址',
      detail:
        '海外实时通讯探测返回了与当前网页主出口不一致的公网地址，这意味着部分网站可能未经过主通道读到你的另一出口地址。',
      boundary,
      actionHint: '建议在浏览器隐私设置中限制实时通讯地址暴露，或检查代理工具的 UDP 转发设置。',
    };
  }

  if (split?.webrtc === 'expected_split') {
    return {
      key: 'webrtc_exposure',
      label,
      level: 'ok',
      shortReadout: '按预期国内外分流，海外通道与主出口一致',
      detail:
        '海外实时通讯通道看到的地址与当前网页主出口完全一致，仅国内通道按分流规则直连，属于正常分流现象，不误报为隐私泄露。',
      boundary,
    };
  }

  if (split?.webrtc === 'unproven' || rtc.status === 'notice') {
    const isFamilyMismatch = rtc.noticeReason === 'protocol_family_mismatch';
    return {
      key: 'webrtc_exposure',
      label,
      level: 'warn',
      shortReadout: isFamilyMismatch
        ? '实时通讯返回了不同协议版本地址，建议留意'
        : '国内实时通讯通道看到另一地址，缺少海外对照',
      detail: isFamilyMismatch
        ? '实时通讯探测返回了与网页主出口协议版本不同的公网地址，无法直接做同协议比对；若在意网页读到额外地址，可在浏览器中收紧实时通讯隐私策略。'
        : '国内实时通讯通道看到了与网页主出口不同的地址，但本次海外对照通道未返回结果，无法确认是否属于安全分流；若在意额外地址暴露可调整浏览器设置。',
      boundary,
      actionHint: '若希望隐藏额外地址，可在浏览器隐私设置或代理规则中限制实时通讯直连。',
    };
  }

  return {
    key: 'webrtc_exposure',
    label,
    level: 'ok',
    shortReadout:
      rtc.noticeReason === 'exit_in_cn_no_split_compare'
        ? '中国大陆直连环境，未见跨网地址暴露'
        : '实时通讯地址与当前网页主出口一致',
    detail:
      rtc.noticeReason === 'exit_in_cn_no_split_compare'
        ? '当前出口位于中国大陆直连环境，未观察到异常的跨界实时通讯地址暴露。'
        : '浏览器实时通讯探测返回的公网地址与当前网页主出口一致，未发现额外地址泄露。',
    boundary,
  };
}

function evaluateExitReputationCheck(input: BoostSafetyEvaluationInput): BoostSafetyCheckItem {
  const label = '当前网络出口风险记录';
  const boundary =
    '网页观测边界：基于本站离线公开信誉库只读核对，反映出口历史风控记录，不等同于本机病毒扫描。';

  const api = input.safetyApi ?? null;
  if (!api || api.kind !== 'ok' || !api.data) {
    return {
      key: 'exit_reputation',
      label,
      level: 'unknown',
      shortReadout:
        api?.kind === 'rate_limited'
          ? '出口风险记录查询暂时限流，稍后可复测'
          : '未能连接离线信誉库，暂无法判定',
      detail:
        '本次未能获取到离线出口风险核查结果，按诚实口径记为无法判定，不会误报正常或风险。',
      boundary,
    };
  }

  const { exit, datasetsLoaded } = api.data;
  if (!datasetsLoaded || exit.reason === 'datasets_unavailable') {
    return {
      key: 'exit_reputation',
      label,
      level: 'unknown',
      shortReadout: '离线信誉库暂未就绪，无法判定',
      detail:
        '服务端离线公开信誉库尚未加载完成，暂无法核对当前出口的历史风控记录。',
      boundary,
    };
  }

  if (exit.reason === 'private_or_local') {
    return {
      key: 'exit_reputation',
      label,
      level: 'unknown',
      shortReadout: '当前为本地或内网地址，仅线上公网出口可查',
      detail:
        '服务端收到的是本地回环或内网地址（常见于本地开发环境），仅线上公网访问时可核对出口信誉记录。',
      boundary,
    };
  }

  const sharedNetworkHint =
    input.env === 'hotel' || input.env === 'corp' || input.env === 'hotspot'
      ? '在酒店、校园、公共 Wi-Fi 或共享网络中，这通常反映共享出口曾被同网他人触发风控，不一定代表你的设备中毒；处理支付或重要登录建议切回手机流量。'
      : '若你处于共享宽带或使用多人共享的代理节点，出口记录可能受同网段其他用户牵连，不一定代表本机感染恶意软件。';

  if (exit.level === 'risk') {
    const shortReadout =
      exit.reason === 'spamhaus_drop'
        ? '当前网络出口命中高危恶意网段记录'
        : exit.reason === 'tor_exit'
          ? '当前网络出口属于匿名洋葱网络出口节点'
          : exit.reason === 'open_proxy'
            ? '当前网络出口命中公开代理节点记录'
            : '当前网络出口命中多源滥用风险记录';
    return {
      key: 'exit_reputation',
      label,
      level: 'risk',
      shortReadout,
      detail: `${shortReadout}，访问网银、支付或重要账号时容易触发严格风控拦截，也需留意是否连接到了不可信的共享代理或公共网络。${sharedNetworkHint}`,
      boundary,
      actionHint: '重要账号登录或支付建议暂时切回手机移动数据，或更换可信网络出口。',
    };
  }

  if (exit.level === 'warn') {
    const shortReadout =
      exit.reason === 'shared_neighbor_noise'
        ? '当前出口所在共享网段近期风控事件较多'
        : '当前网络出口存在少量历史风控记录';
    return {
      key: 'exit_reputation',
      label,
      level: 'warn',
      shortReadout,
      detail: `${shortReadout}。${sharedNetworkHint}`,
      boundary,
      actionHint: '如访问常用站点频繁弹验证码，可尝试切换网络或重新拨号获取新出口。',
    };
  }

  const okReadout =
    exit.exitKind === 'vpn_or_relay'
      ? '当前为加密中继或代理出口，未命中滥用黑名单'
      : exit.exitKind === 'datacenter'
        ? '当前为机房或云服务出口，未命中滥用黑名单'
        : exit.exitKind === 'mobile'
          ? '当前为移动蜂窝网络出口，未命中风险黑名单'
          : '当前网络出口未命中离线风险黑名单';

  return {
    key: 'exit_reputation',
    label,
    level: 'ok',
    shortReadout: okReadout,
    detail: `${okReadout}。在离线公开风险名单中未见高危恶意或频繁滥用记录。`,
    boundary,
  };
}

/**
 * 网页端 5 项安全与隐私体检纯函数评估器（单一真源）：
 * - 严禁返回任何公网 IP / ASN / 城市 / 内部黑话；
 * - 绝不打百分制安全分，严格按木桶原则输出 overall 与 3 项盲区。
 */
export function evaluateBoostSafety(input: BoostSafetyEvaluationInput): BoostSafetyReport {
  const checks: BoostSafetyCheckItem[] = [
    evaluateTransportIntegrityCheck(input),
    evaluateProxyInterceptionCheck(input),
    evaluateDnsPrivacyCheck(input),
    evaluateWebRtcExposureCheck(input),
    evaluateExitReputationCheck(input),
  ];

  const counts = summarizeSafetyCounts(checks);
  const overall = aggregateSafetyOverall(counts);
  const firstRisk = checks.find((item) => item.level === 'risk');
  const firstWarn = checks.find((item) => item.level === 'warn');

  let headline: string;
  let shortSummary: string;

  if (overall === 'risk') {
    headline = `发现 ${counts.risk} 项安全风险${counts.warn > 0 ? `（另有 ${counts.warn} 项提醒）` : ''}，建议先核查加固`;
    shortSummary = firstRisk?.shortReadout ?? '发现需要注意的网络安全风险';
  } else if (overall === 'warn') {
    headline = `发现 ${counts.warn} 项安全提醒，建议按下方指引核对`;
    shortSummary = firstWarn?.shortReadout ?? '存在需要留意的网络隐私提醒';
  } else if (overall === 'ok') {
    headline = '网页可测项未见明显异常';
    shortSummary = '网页可测项正常 · 仍需留意本机与 Wi-Fi 项';
  } else {
    headline = '部分安全项无法判定，建议按系统做本机自查';
    shortSummary = '受浏览器或网络限制，建议按系统做本机自查';
  }

  return {
    overall,
    headline,
    shortSummary,
    boundaryNote: BOOST_SAFETY_BOUNDARY_NOTE,
    counts,
    checks,
    blindSpots: buildSafetyBlindSpots(input.env),
    checkedAt: input.checkedAt ?? new Date().toISOString(),
  };
}

function describeSafetyOverallShort(
  overall: BoostSafetyLevel,
  counts: BoostSafetyCounts,
): string {
  if (overall === 'risk') return `${Math.max(1, counts.risk)} 项风险`;
  if (overall === 'warn') return `${Math.max(1, counts.warn)} 项提醒`;
  if (overall === 'ok') return '未见异常';
  return '无法判定';
}

/**
 * 复测前后安全与隐私状态变化纯函数（不污染流畅度 5 维总分与复测 5 分支判定）。
 */
export function buildSafetyRetestSummary(
  before: BoostSafetyReport,
  after: BoostSafetyReport,
): BoostSafetyRetestSummary {
  const beforeMap = new Map(before.checks.map((item) => [item.key, item]));
  const afterMap = new Map(after.checks.map((item) => [item.key, item]));

  const itemChanges: BoostSafetyRetestItemChange[] = BOOST_SAFETY_CHECK_ORDER.map((key) => {
    const b = beforeMap.get(key);
    const a = afterMap.get(key);
    const beforeLevel: BoostSafetyLevel = b?.level ?? 'unknown';
    const afterLevel: BoostSafetyLevel = a?.level ?? 'unknown';
    return {
      key,
      label: a?.label ?? b?.label ?? key,
      before: beforeLevel,
      after: afterLevel,
      changed: beforeLevel !== afterLevel,
    };
  });

  let resolvedRiskCount = 0;
  let resolvedWarnCount = 0;
  let newRiskCount = 0;
  let newWarnCount = 0;

  for (const ch of itemChanges) {
    if (ch.before === 'risk' && ch.after !== 'risk') {
      resolvedRiskCount += 1;
    } else if (ch.before === 'warn' && ch.after === 'ok') {
      resolvedWarnCount += 1;
    } else if (ch.before !== 'risk' && ch.after === 'risk') {
      newRiskCount += 1;
    } else if (ch.before !== 'warn' && ch.before !== 'risk' && ch.after === 'warn') {
      newWarnCount += 1;
    }
  }

  const sameHeadlineState =
    before.overall === after.overall &&
    before.counts.risk === after.counts.risk &&
    before.counts.warn === after.counts.warn;

  const badgeText = sameHeadlineState
    ? '安全状态无变化'
    : `${describeSafetyOverallShort(before.overall, before.counts)} → ${describeSafetyOverallShort(after.overall, after.counts)}`;

  let summary: string;
  if (newRiskCount > 0) {
    summary = `复测提醒：新增 ${newRiskCount} 项安全风险，建议先还原刚才的设置并核对连接。`;
  } else if (resolvedRiskCount > 0 && after.counts.risk === 0 && after.counts.warn === 0) {
    summary = `复测确认：上次发现的 ${resolvedRiskCount} 项安全风险已消除，网页可测项目前未见明显异常。`;
  } else if (resolvedRiskCount > 0 && after.counts.risk === 0) {
    summary = `复测确认：上次发现的 ${resolvedRiskCount} 项安全风险已消除${
      after.counts.warn > 0 ? `，仍保留 ${after.counts.warn} 项提醒供留意` : ''
    }。`;
  } else if (resolvedWarnCount > 0 && after.counts.warn === 0 && after.counts.risk === 0) {
    summary = `复测确认：上次发现的 ${resolvedWarnCount} 项提醒已消除，网页可测项目前未见明显异常。`;
  } else if (resolvedWarnCount > 0) {
    summary = `复测确认：已消除 ${resolvedWarnCount} 项提醒，仍有 ${after.counts.warn} 项提醒待核对。`;
  } else if (newWarnCount > 0) {
    summary = `复测发现新增 ${newWarnCount} 项安全提醒，建议查看下方具体变化。`;
  } else if (after.overall === 'ok') {
    summary = '复测确认：网页可测安全项持续未见明显异常。';
  } else {
    summary = '复测确认：安全体检状态与改前一致，可按下方加固建议核对或交 AI 深查。';
  }

  return {
    beforeOverall: before.overall,
    afterOverall: after.overall,
    resolvedRiskCount,
    resolvedWarnCount,
    newRiskCount,
    newWarnCount,
    badgeText,
    summary,
    itemChanges,
  };
}
