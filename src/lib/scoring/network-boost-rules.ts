/**
 * IPQC「网络体检与提速」评分与复测判定规则（单一真源 Single Source of Truth）
 *
 * 同时驱动：
 * - 实时浏览器体检打分（src/lib/tools/network-boost.ts）
 * - 5 套示例报告与手填带宽重算（src/lib/tools/network-boost-presets.ts）
 * - 前端「评分与检测说明」弹窗与复测 5 分支状态机
 */

import type {
  BoostBandwidthUnit,
  BoostDimensionKey,
  BoostDimensionMeta,
  BoostManualBandwidthApplied,
  BoostManualBandwidthInput,
  BoostPercentileBasis,
  BoostPercentileInfo,
  BoostRetestOutcome,
  BoostScoreTier,
  BoostScoreTierInfo,
  BoostTone,
  BoostWeightedInput,
  BoostWeightedSummary,
} from '@/lib/tools/network-boost-types';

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
