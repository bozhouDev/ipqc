/**
 * IPQC AB 实验统计引擎与互斥终局状态机（严格实现 v5 方案第三、四、七节，
 * 修复 P0-R2-05/06/07/08/09/11：
 * - 稀疏非劣恶化检验采用分支定界随机占优保守上界（Chan & Zhang Z_FM 排序），数学上保证 >= 真实上确界；
 * - 确认期必检全部决策指标的缺失/旧批/冲突批次附着完整性，支持核对运行时配置一致性；
 * - 公开报告严格白名单脱敏，完整拦截 <5 正向与互补小样本及一切含精确小样本数字的诊断文本）。
 * 纯 ESM、零外部依赖。
 */

import {
  CANONICAL_L1_GUARDRAIL_DIRECTIONS,
  CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT,
  DEFAULT_EXPERIMENT_SPECS,
  RELATED_EVENTS,
  validatePreRegistration,
} from './config.mjs';

const Z_95_TWO_SIDED = 1.959963984540054;
const Z_90_TWO_SIDED = 1.6448536269514722; // 对应单侧 95%
const Z_80_POWER = 0.8416212335729143;
const ONE_HOUR_MS = 3_600_000;
const THREE_HOURS_MS = 3 * ONE_HOUR_MS;
const FOUR_HOURS_MS = 4 * ONE_HOUR_MS;
export const ALLOWED_INTERIM_CHECKPOINTS = [0.25, 0.5, 0.75];
export const SMALL_CELL_THRESHOLD = 5;
export const DEFAULT_PROMO_BURST_CLICK_THRESHOLD = 4;

/** 标准正态分布累计概率 Φ(z)（Abramowitz & Stegun 7.1.26） */
export function normalCdf(z) {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t);
  const erf = 1 - poly * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

/** 标准正态逆累计分布 Φ^{-1}(p)（Beasley-Springer-Moro 近似，误差 < 1e-6） */
export function normalQuantile(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p === 0.5) return 0;
  const a = [
    -39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269,
    -30.66479806614716, 2.506628277459239,
  ];
  const b = [
    -54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972,
    -13.28068155288572,
  ];
  const c = [
    -0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [
    0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416,
  ];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(
    (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

/** Wilson 单样本比例区间 */
export function wilsonInterval(hits, total, z = Z_95_TWO_SIDED) {
  if (total <= 0) return { low: 0, high: 0 };
  const p = hits / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  return {
    low: Math.max(0, center - margin),
    high: Math.min(1, center + margin),
  };
}

/** Lanczos log-Gamma（精度 ~1e-15，支持任意大样本 n 的 O(1) 精确组合数计算） */
function logGamma(z) {
  const g = 7;
  const p = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm1 = z - 1;
  let x = p[0];
  for (let i = 1; i < g + 2; i += 1) {
    x += p[i] / (zm1 + i);
  }
  const t = zm1 + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
}

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  if (k === 0 || k === n) return 0;
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

function binomPmf(n, k, p) {
  if (k < 0 || k > n) return 0;
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === n ? 1 : 0;
  return Math.exp(logChoose(n, k) + k * Math.log(p) + (n - k) * Math.log1p(-p));
}

/**
 * 精确二项上尾概率保守上界 P(Bin(n, p) >= kMin)（回应 P0-R2-08）：
 * - 当 kMin <= mean 时，用下尾 1 - Σ_{k=lo}^{kMin-1} pmf(k)，省略 k < lo 仅使下尾变小，结果天然为严格上界；
 * - 当 kMin > mean 时，逐项累加至 pmf(k) <= 1e-16 * sum 后，利用单调递减相邻比 r = ((n-k)/(k+1))*(p/(1-p)) < 1
 *   加上精确等比级数尾上界 term * r / (1 - r)，数学上严格保证返回值 >= 真实上尾概率（杜绝 1e-40 或 p=1e-6 截断低估）！
 */
export function binomUpperTailUpper(n, kMin, p) {
  if (kMin <= 0) return 1;
  if (kMin > n) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const mean = n * p;
  if (kMin <= mean) {
    const sd = Math.sqrt(n * p * (1 - p));
    const lowStart = n <= 200 ? 0 : Math.max(0, Math.floor(mean - 14 * sd));
    let lower = 0;
    for (let k = lowStart; k < kMin; k += 1) {
      lower += binomPmf(n, k, p);
    }
    return Math.max(0, Math.min(1, (1 - lower) * (1 + 1e-12)));
  }
  let sum = 0;
  let k = kMin;
  let term = binomPmf(n, k, p);
  const odds = p / (1 - p);
  while (k <= n) {
    sum += term;
    if (k === n) break;
    const nextRatio = ((n - k) / (k + 1)) * odds;
    if (nextRatio < 1 && (term === 0 || (sum > 0 && term * nextRatio <= sum * 1e-15))) {
      // 加上精确等比级数余项上界 Σ_{m>=1} term * r^m = term * r / (1 - r)
      const tailBound = (term * nextRatio) / (1 - nextRatio);
      sum += tailBound;
      break;
    }
    term = term > 0 ? term * nextRatio : binomPmf(n, k + 1, p);
    k += 1;
  }
  return Math.max(0, Math.min(1, sum * (1 + 1e-12)));
}

/** 精确二项下尾概率保守上界 P(Bin(n, p) <= kMax)（利用对称性 P(Bin(n,p) <= kMax) = P(Bin(n,1-p) >= n - kMax)） */
function binomLowerTailUpper(n, kMax, p) {
  if (kMax < 0) return 0;
  if (kMax >= n) return 1;
  return binomUpperTailUpper(n, n - kMax, 1 - p);
}

/** 精确二项上尾点值（内部基准与单点下界共用） */
function binomUpperTail(n, kMin, p) {
  return binomUpperTailUpper(n, kMin, p);
}

/** 单侧 Fisher 精确检验（仅用于 H0: Δ = 0 的参考检验） */
export function fisherExactOneSided(cHits, cTotal, vHits, vTotal, tail = 'less') {
  const n = cTotal + vTotal;
  const k = cHits + vHits;
  if (n <= 0 || cTotal <= 0 || vTotal <= 0) return 1;
  const minX = Math.max(0, k - cTotal);
  const maxX = Math.min(vTotal, k);
  const denom = logChoose(n, k);
  const prob = (x) => Math.exp(logChoose(vTotal, x) + logChoose(cTotal, k - x) - denom);
  let p = 0;
  if (tail === 'less') {
    for (let x = minX; x <= vHits; x += 1) p += prob(x);
  } else {
    for (let x = vHits; x <= maxX; x += 1) p += prob(x);
  }
  return Math.max(0, Math.min(1, p));
}

/**
 * Farrington-Manning (1990) 约束 MLE 求解 p0Hat（满足 p1Hat = p0Hat + delta，delta >= 0）。
 */
export function solveConstrainedMleP0(x0, n0, x1, n1, delta) {
  const upper = 1 - delta;
  if (upper <= 0) return 0;
  if (delta <= 0) {
    return (x0 + x1) / Math.max(1, n0 + n1);
  }
  const eps = 1e-12;
  const deriv = (p0) => {
    const p1 = p0 + delta;
    let g = 0;
    g += x0 > 0 ? x0 / p0 : 0;
    g -= n0 - x0 > 0 ? (n0 - x0) / (1 - p0) : 0;
    g += x1 > 0 ? x1 / p1 : 0;
    g -= n1 - x1 > 0 ? (n1 - x1) / (1 - p1) : 0;
    return g;
  };
  let lo = eps;
  let hi = Math.max(eps, upper - eps);
  if (x0 === 0 && deriv(lo) <= 0) return 0;
  if (x1 === n1 && deriv(hi) >= 0) return upper;
  for (let iter = 0; iter < 64; iter += 1) {
    const mid = 0.5 * (lo + hi);
    if (deriv(mid) > 0) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** 计算 Farrington-Manning 约束得分统计量 Z_FM(k0, n0, k1, n1, delta) */
export function farringtonManningScoreZ(k0, n0, k1, n1, delta) {
  const diff = k1 / n1 - k0 / n0 - delta;
  if (diff <= 0) return -Infinity;
  const p0Hat = solveConstrainedMleP0(k0, n0, k1, n1, delta);
  const p1Hat = Math.min(1, p0Hat + delta);
  const se = Math.sqrt((p0Hat * (1 - p0Hat)) / n0 + (p1Hat * (1 - p1Hat)) / n1);
  if (se <= 0) return Infinity;
  return diff / se;
}

/**
 * 针对非零风险差边界 H0: p1 - p0 <= margin（margin >= 0）的保守恶化检验（修复 P0-11 & P0-R2-08）：
 * - 大样本非稀疏（expectedMin >= 10）：Farrington-Manning (1990) 约束 MLE 得分检验
 * - 稀疏 / 零命中 / 稀有事件：基于分支定界（Branch-and-Bound）+ 一阶随机占优（Stochastic Dominance）
 *   计算 Chan & Zhang Z_FM 排序下的**可证明保守上界（Certified Conservative Upper Bound）**：
 *   对每个子区间 [a, b] ⊆ [0, 1 - delta]，令 q_b(k0) = P(Bin(n1, b + delta) >= k1Min(k0)) 的非增包络 qEnv(k0)，
 *   由 Bin(n0, a) <=_st Bin(n0, p0) 且 p0 + delta <= b + delta，必有
 *     sup_{p0 ∈ [a, b]} f(p0) <= E_{Bin(n0, a)}[qEnv(X0)] + remMass(a)，
 *   迭代细分上界最大的子区间并返回 max_i U(a_i, b_i)，数学上杜绝任何点（如 0/20 vs 8/45 @ p0=0.96261）被低估！
 */
export function nonInferiorityHarmPValue(
  cHits,
  cTotal,
  vHits,
  vTotal,
  { direction = 'higher_is_better', margin = 0 } = {},
) {
  if (cTotal <= 0 || vTotal <= 0) return 1;
  const delta = Math.max(0, Number(margin) || 0);
  const x0 = direction === 'lower_is_better' ? cHits : cTotal - cHits;
  const n0 = cTotal;
  const x1 = direction === 'lower_is_better' ? vHits : vTotal - vHits;
  const n1 = vTotal;

  const dObs = x1 / n1 - x0 / n0;
  if (dObs <= delta) return 1;
  if (delta >= 1) return 1;

  const p0Hat = solveConstrainedMleP0(x0, n0, x1, n1, delta);
  const p1Hat = Math.min(1, p0Hat + delta);
  const expectedMin = Math.min(
    n0 * p0Hat,
    n0 * (1 - p0Hat),
    n1 * p1Hat,
    n1 * (1 - p1Hat),
  );

  const seFmObs = Math.sqrt(
    (p0Hat * (1 - p0Hat)) / n0 + (p1Hat * (1 - p1Hat)) / n1,
  );
  if (seFmObs <= 0) return 1;
  const zObs = (dObs - delta) / seFmObs;

  if (expectedMin >= 10) {
    return Math.max(0, Math.min(1, 1 - normalCdf(zObs)));
  }

  const upperP0 = 1 - delta;
  const k1MinCache = new Map();
  const findK1Min = (k0) => {
    if (k1MinCache.has(k0)) return k1MinCache.get(k0);
    let lo = Math.max(0, Math.ceil(n1 * (k0 / n0 + delta)));
    let hi = n1 + 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (farringtonManningScoreZ(k0, n0, mid, n1, delta) >= zObs - 1e-12) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }
    k1MinCache.set(k0, lo);
    return lo;
  };

  // 计算精确点值 f(p0)（用作合法下界）
  const evalPoint = (p0) => {
    const p1 = Math.min(1, p0 + delta);
    if (p0 <= 0) return binomUpperTail(n1, findK1Min(0), p1);
    if (p0 >= 1) return binomUpperTail(n1, findK1Min(n0), p1);
    const mean0 = n0 * p0;
    const sd0 = Math.sqrt(n0 * p0 * (1 - p0));
    const k0Lo = n0 <= 200 ? 0 : Math.max(0, Math.floor(mean0 - 10 * sd0));
    const k0Hi = n0 <= 200 ? n0 : Math.min(n0, Math.ceil(mean0 + 10 * sd0));
    let sum = 0;
    for (let k0 = k0Lo; k0 <= k0Hi; k0 += 1) {
      const pk0 = binomPmf(n0, k0, p0);
      if (pk0 === 0) continue;
      const k1Min = findK1Min(k0);
      if (k1Min <= n1) sum += pk0 * binomUpperTail(n1, k1Min, p1);
    }
    return Math.max(0, Math.min(1, sum));
  };

  // 计算子区间 [a, b] 上数学可证明的保守上界 U(a, b) >= sup_{p0 ∈ [a, b]} f(p0)（回应 P0-R2-08 三项严格分解定理）：
  // f(p0) = Σ_{k0 < k0Lo} P_{p0}(k0)*q_{p0}(k0) + Σ_{k0Lo <= k0 <= k0Hi} P_{p0}(k0)*q_{p0}(k0) + Σ_{k0 > k0Hi} P_{p0}(k0)*q_{p0}(k0)
  //      <= P_a(X0 < k0Lo)                      + E_{Bin(n0,a)}[qEnv(X0)]                      + P_b(X0 > k0Hi)
  // 其中 qEnv 在 [k0Lo, k0Hi] 为 q_b 的非增后缀最大包络（k0 < k0Lo 延拓为 1，k0 > k0Hi 延拓为 0），
  // 在全整数域 {0..n0} 上严格非增，配合 Bin(n0, a) <=_st Bin(n0, p0) 及 binomUpperTailUpper 精确余项上界，绝无截断低估！
  const evalIntervalUpper = (a, b) => {
    const p1Hi = Math.min(1, b + delta);
    const meanA = n0 * a;
    const sdA = Math.sqrt(n0 * a * (1 - a));
    const meanB = n0 * b;
    const sdB = Math.sqrt(n0 * b * (1 - b));

    const k0Lo = n0 <= 200 || a <= 0 ? 0 : Math.max(0, Math.floor(meanA - 12 * sdA));
    const k0Hi = n0 <= 200 || b >= 1 ? n0 : Math.min(n0, Math.ceil(meanB + 12 * sdB));
    const len = k0Hi - k0Lo + 1;

    const qEnv = new Float64Array(len);
    let suffixMax = 0;
    for (let idx = len - 1; idx >= 0; idx -= 1) {
      const k0 = k0Lo + idx;
      const k1Min = findK1Min(k0);
      const q = k1Min <= n1 ? binomUpperTailUpper(n1, k1Min, p1Hi) : 0;
      if (q > suffixMax) suffixMax = q;
      qEnv[idx] = suffixMax;
    }

    let midBound = 0;
    for (let idx = 0; idx < len; idx += 1) {
      const k0 = k0Lo + idx;
      const pk0 = binomPmf(n0, k0, a);
      if (pk0 > 0) midBound += pk0 * qEnv[idx];
    }

    const leftTailBound = k0Lo > 0 ? binomLowerTailUpper(n0, k0Lo - 1, a) : 0;
    const rightTailBound = k0Hi < n0 ? binomUpperTailUpper(n0, k0Hi + 1, b) : 0;
    return Math.min(1, leftTailBound + midBound + rightTailBound);
  };

  // 初始将整个 [0, 1 - delta] 划分为 64 个无缝子区间，绝不漏掉任何边界锋峰
  const initialBins = 64;
  const intervals = [];
  let bestLower = Math.max(evalPoint(0), evalPoint(p0Hat), evalPoint(upperP0));

  for (let i = 0; i < initialBins; i += 1) {
    const a = (upperP0 * i) / initialBins;
    const b = (upperP0 * (i + 1)) / initialBins;
    const mid = 0.5 * (a + b);
    const valMid = evalPoint(mid);
    if (valMid > bestLower) bestLower = valMid;
    intervals.push({ a, b, upper: evalIntervalUpper(a, b) });
  }

  // 分支定界：反复二分当前保守上界最大的区间，直到最坏上界逼近已知下界
  const maxSplits = 90;
  for (let step = 0; step < maxSplits; step += 1) {
    let bestIdx = 0;
    for (let i = 1; i < intervals.length; i += 1) {
      if (intervals[i].upper > intervals[bestIdx].upper) bestIdx = i;
    }
    const top = intervals[bestIdx];
    const tol = Math.max(1e-7, 0.005 * bestLower);
    if (top.upper <= bestLower + tol || top.b - top.a <= 1e-6) {
      break;
    }
    const mid = 0.5 * (top.a + top.b);
    const valMid = evalPoint(mid);
    if (valMid > bestLower) bestLower = valMid;
    const left = { a: top.a, b: mid, upper: evalIntervalUpper(top.a, mid) };
    const right = { a: mid, b: top.b, upper: evalIntervalUpper(mid, top.b) };
    intervals[bestIdx] = left;
    intervals.push(right);
  }

  let globalUpper = bestLower;
  for (const iv of intervals) {
    if (iv.upper > globalUpper) globalUpper = iv.upper;
  }
  return Math.max(0, Math.min(1, globalUpper));
}

/** SRM（样本比例失衡）检验：total < 20 强制返回 INSUFFICIENT_SAMPLE（绝不判 PASS）。 */
export function srmTest(controlN, variantN, expectedVariantRatio = 0.5) {
  const total = controlN + variantN;
  if (total < 20) {
    return {
      total,
      controlN,
      variantN,
      variantRatio: total > 0 ? variantN / total : 0,
      expectedVariantRatio,
      chiSquare: 0,
      pValue: 1,
      status: 'INSUFFICIENT_SAMPLE',
    };
  }
  const expectedV = total * expectedVariantRatio;
  const expectedC = total * (1 - expectedVariantRatio);
  const chiSquare =
    ((controlN - expectedC) ** 2) / expectedC + ((variantN - expectedV) ** 2) / expectedV;
  const pValue = Math.max(0, Math.min(1, 2 * (1 - normalCdf(Math.sqrt(chiSquare)))));
  let status = 'PASS';
  if (pValue < 0.01) status = 'FAIL';
  else if (pValue < 0.05) status = 'WARN';
  return {
    total,
    controlN,
    variantN,
    variantRatio: variantN / total,
    expectedVariantRatio,
    chiSquare,
    pValue,
    status,
  };
}

/** 两独立比例差（Δ = p_variant - p_control） */
export function twoProportionTest(cHits, cTotal, vHits, vTotal, opts = {}) {
  const direction = opts.direction ?? 'higher_is_better';
  const margin = Number(opts.nonInferiorityMargin ?? 0);
  const cRate = cTotal > 0 ? cHits / cTotal : 0;
  const vRate = vTotal > 0 ? vHits / vTotal : 0;
  const diff = vRate - cRate;
  const relLift = cRate > 0 ? diff / cRate : null;

  if (cTotal <= 0 || vTotal <= 0) {
    return {
      control: { hits: cHits, total: cTotal, rate: cRate },
      variant: { hits: vHits, total: vTotal, rate: vRate },
      diff,
      relLift,
      ci95: [0, 0],
      oneSided95Lower: 0,
      oneSided95Upper: 0,
      pValue: 1,
      harmPValue: 1,
      nonInferiorityStatus: 'INSUFFICIENT',
    };
  }

  const c95 = wilsonInterval(cHits, cTotal, Z_95_TWO_SIDED);
  const v95 = wilsonInterval(vHits, vTotal, Z_95_TWO_SIDED);
  const deltaLow95 = Math.sqrt((vRate - v95.low) ** 2 + (c95.high - cRate) ** 2);
  const deltaHigh95 = Math.sqrt((v95.high - vRate) ** 2 + (cRate - c95.low) ** 2);

  const c90 = wilsonInterval(cHits, cTotal, Z_90_TWO_SIDED);
  const v90 = wilsonInterval(vHits, vTotal, Z_90_TWO_SIDED);
  const deltaLow90 = Math.sqrt((vRate - v90.low) ** 2 + (c90.high - cRate) ** 2);
  const deltaHigh90 = Math.sqrt((v90.high - vRate) ** 2 + (cRate - c90.low) ** 2);

  const oneSided95Lower = Math.max(-1, diff - deltaLow90);
  const oneSided95Upper = Math.min(1, diff + deltaHigh90);

  const pPool = (cHits + vHits) / (cTotal + vTotal);
  const sePool = Math.sqrt(pPool * (1 - pPool) * (1 / cTotal + 1 / vTotal));
  const z = sePool > 0 ? diff / sePool : 0;
  const pValue = sePool > 0 ? Math.max(0, Math.min(1, 2 * (1 - normalCdf(Math.abs(z))))) : 1;

  const harmPValue = nonInferiorityHarmPValue(cHits, cTotal, vHits, vTotal, {
    direction,
    margin,
  });

  let nonInferiorityStatus = 'INCONCLUSIVE';
  if (margin > 0) {
    if (direction === 'higher_is_better') {
      if (oneSided95Lower >= -margin) nonInferiorityStatus = 'PASS';
      else if (oneSided95Upper < -margin) nonInferiorityStatus = 'HARM';
      else nonInferiorityStatus = 'INCONCLUSIVE';
    } else {
      if (oneSided95Upper <= margin) nonInferiorityStatus = 'PASS';
      else if (oneSided95Lower > margin) nonInferiorityStatus = 'HARM';
      else nonInferiorityStatus = 'INCONCLUSIVE';
    }
  }

  return {
    control: { hits: cHits, total: cTotal, rate: cRate },
    variant: { hits: vHits, total: vTotal, rate: vRate },
    diff,
    relLift,
    ci95: [Math.max(-1, diff - deltaLow95), Math.min(1, diff + deltaHigh95)],
    oneSided95Lower,
    oneSided95Upper,
    pValue,
    harmPValue,
    nonInferiorityStatus,
  };
}

/** Lan-DeMets O'Brien-Fleming 累计花费函数 α*(t) */
export function obrienFlemingCumulativeAlpha(infoFraction, totalAlpha = 0.01) {
  const t = Math.max(0.01, Math.min(1, infoFraction));
  const zAlpha = normalQuantile(1 - totalAlpha / 2);
  return Math.max(0, Math.min(totalAlpha, 2 * (1 - normalCdf(zAlpha / Math.sqrt(t)))));
}

/** 估算每组所需样本量 */
export function requiredSamplePerArm(p1, p2, { twoSided = true } = {}) {
  const delta = Math.abs(p2 - p1);
  if (delta <= 0) return Infinity;
  const zA = twoSided ? Z_95_TWO_SIDED : Z_90_TWO_SIDED;
  const pBar = (p1 + p2) / 2;
  const num =
    (zA * Math.sqrt(2 * pBar * (1 - pBar)) +
      Z_80_POWER * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) **
    2;
  return Math.ceil(num / (delta * delta));
}

/** 严格类型解析：防止 Umami 字符串 "false" 被误转为 true */
export function parseTypedValue(raw) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'boolean' || typeof raw === 'number') return raw;
  const str = String(raw);
  if (str === 'true') return true;
  if (str === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    const n = Number(str);
    if (Number.isFinite(n)) return n;
  }
  return str;
}

function parseStrictNonEmptyIdentifier(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : '';
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw);
  }
  return '';
}

/** 归一化 Umami v3.5.1 event-data-pivot 行，严格校验标识符类型（拒绝对象/空白，回应 P0-R2-09） */
export function normalizePivotRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    throw new Error('PIVOT_ROW_INVALID: row is not an object');
  }
  const ts =
    typeof row.ts === 'number'
      ? row.ts
      : typeof row.createdAt === 'number'
        ? row.createdAt
        : typeof row.createdAt === 'string'
          ? Date.parse(row.createdAt)
          : NaN;
  if (!Number.isFinite(ts)) {
    throw new Error(`PIVOT_ROW_INVALID_TS: ${String(row.createdAt)}`);
  }

  let props = {};
  if (row.props && typeof row.props === 'object' && !Array.isArray(row.props)) {
    for (const [k, v] of Object.entries(row.props)) {
      props[k] = parseTypedValue(v);
    }
  } else if (Array.isArray(row.propertyKeys) || Array.isArray(row.propertyValues)) {
    if (!Array.isArray(row.propertyKeys) || !Array.isArray(row.propertyValues)) {
      throw new Error('PIVOT_PROPS_MISMATCH: propertyKeys/propertyValues missing array');
    }
    if (row.propertyKeys.length !== row.propertyValues.length) {
      throw new Error(
        `PIVOT_PROPS_LENGTH_MISMATCH: keys=${row.propertyKeys.length} values=${row.propertyValues.length}`,
      );
    }
    const seen = new Set();
    for (let i = 0; i < row.propertyKeys.length; i += 1) {
      const key = parseStrictNonEmptyIdentifier(row.propertyKeys[i]);
      if (!key) throw new Error('PIVOT_EMPTY_KEY');
      if (seen.has(key)) throw new Error(`PIVOT_DUPLICATE_KEY: ${key}`);
      seen.add(key);
      props[key] = parseTypedValue(row.propertyValues[i]);
    }
  }

  return {
    eventId: parseStrictNonEmptyIdentifier(row.eventId),
    sessionKey: parseStrictNonEmptyIdentifier(
      row.sessionKey !== undefined ? row.sessionKey : row.sessionId,
    ),
    eventName: parseStrictNonEmptyIdentifier(row.eventName),
    urlPath: typeof row.urlPath === 'string' ? row.urlPath : '',
    ts,
    props,
  };
}

/** 左闭右开连续逻辑窗口计算（支持 3h / 6h / 12h / 24h 观测周期，默认 3h 兼容旧口径） */
export function computeWindows(scheduledRunMs, t0Ms, lagMinutes = 5, windowHours = 3) {
  const safeHours = Number.isFinite(windowHours) && windowHours > 0 ? windowHours : 3;
  const stepMs = safeHours * ONE_HOUR_MS;
  const reliableCutoffMs = scheduledRunMs - lagMinutes * 60_000;
  const instantStartMs = Math.max(t0Ms, reliableCutoffMs - stepMs);
  const newlyMaturedEndMs = reliableCutoffMs - ONE_HOUR_MS;
  const newlyMaturedStartMs = Math.max(t0Ms, newlyMaturedEndMs - stepMs);
  const cumulativeMaturedEndMs = Math.max(t0Ms, newlyMaturedEndMs);
  const immatureStartMs = Math.max(t0Ms, reliableCutoffMs - ONE_HOUR_MS);

  return {
    scheduledRunMs,
    t0Ms,
    windowHours: safeHours,
    reliableCutoffMs,
    instant: { startMs: instantStartMs, endMs: reliableCutoffMs },
    newlyMatured: {
      startMs: newlyMaturedStartMs,
      endMs: Math.max(newlyMaturedStartMs, newlyMaturedEndMs),
    },
    cumulativeMatured: {
      startMs: t0Ms,
      endMs: cumulativeMaturedEndMs,
    },
    immatureTail: {
      startMs: immatureStartMs,
      endMs: Math.max(immatureStartMs, reliableCutoffMs),
    },
  };
}

/** 检查单条事件是否满足机器可读谓词 */
export function matchesPredicate(ev, predicate) {
  if (!ev || !predicate) return false;
  if (Array.isArray(predicate.anyOf)) {
    return predicate.anyOf.some((sub) => matchesPredicate(ev, sub));
  }
  if (predicate.eventName && ev.eventName !== predicate.eventName) return false;
  if (predicate.urlPath) {
    const allowed = Array.isArray(predicate.urlPath) ? predicate.urlPath : [predicate.urlPath];
    if (!allowed.includes(ev.urlPath)) return false;
  }
  if (predicate.where) {
    for (const [key, cond] of Object.entries(predicate.where)) {
      const actual = ev.props?.[key];
      if (Array.isArray(cond)) {
        if (!cond.includes(actual)) return false;
      } else if (cond && typeof cond === 'object') {
        if ('gt' in cond && !(typeof actual === 'number' && actual > cond.gt)) return false;
        if ('gte' in cond && !(typeof actual === 'number' && actual >= cond.gte)) return false;
        if ('not' in cond && actual === cond.not) return false;
      } else if (actual !== cond) {
        return false;
      }
    }
  }
  return true;
}

function sortEventsDeterministic(events) {
  return [...events].sort((a, b) =>
    a.ts !== b.ts ? a.ts - b.ts : a.eventId.localeCompare(b.eventId),
  );
}

export function filterHalfOpen(events, startMs, endMs) {
  return events.filter((ev) => ev.ts >= startMs && ev.ts < endMs);
}

function baseExperimentPrefix(spec) {
  return `${spec.id}_`;
}

/**
 * 合并显式 attachmentChecks 与规范必需附着项（回应 P0-R2-05）：
 * 即使传入旧版注册表（缺少 attachmentChecks 或漏配 cli_linkage_result），也强制补齐主指标对应的必需附着检查。
 */
function resolveAttachmentChecks(spec) {
  const checks = [];
  const seen = new Set();
  const add = (checkObj) => {
    const eventName = checkObj?.eventName;
    if (!eventName) return;
    const urlPath = checkObj.urlPath ?? null;
    const key = `${eventName}|${urlPath ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    checks.push({
      eventName,
      urlPath,
      armScope: checkObj.armScope === 'variant_only' ? 'variant_only' : 'both',
      controlMustBeZero: Boolean(checkObj.controlMustBeZero),
    });
  };

  if (Array.isArray(spec.attachmentChecks) && spec.attachmentChecks.length > 0) {
    for (const c of spec.attachmentChecks) {
      add({
        eventName: c.eventName,
        urlPath: c.urlPath ?? (spec.entryPath || null),
        armScope: c.armScope,
        controlMustBeZero: c.controlMustBeZero,
      });
    }
  } else {
    for (const evName of spec.expectedCoreEvents ?? []) {
      add({ eventName: evName, urlPath: spec.entryPath || null });
    }
  }

  // 若已知实验的默认规范包含额外必需附着项（如 claude_desktop 的 cli_linkage_result），自动纳入防旧注册表绕过；
  // 推广实验按 (id, runId) 匹配，绝不把 r002 的新检查强加给历史 r001 批次。
  const canonical = DEFAULT_EXPERIMENT_SPECS.find(
    (d) => d.id === spec.id && (d.id !== 'ipsteady_promo' || d.runId === spec.runId),
  );
  for (const reqChk of canonical?.attachmentChecks ?? []) {
    add({
      eventName: reqChk.eventName,
      urlPath: reqChk.urlPath ?? (spec.entryPath || null),
      armScope: reqChk.armScope,
      controlMustBeZero: reqChk.controlMustBeZero,
    });
  }

  return checks;
}

function getOwnKeyCount(ev) {
  if (typeof ev.rawOwnKeyCount === 'number' && Number.isFinite(ev.rawOwnKeyCount)) {
    return ev.rawOwnKeyCount;
  }
  return Object.keys(ev.props ?? {}).filter((k) => k !== 'experiment' && k !== 'arm').length;
}

/**
 * 评估单个实验：支持跨窗成熟队列、每臂独立分母附着率、全决策指标漏附着与批次污染核算、
 * 运行时配置一致性核对、身份诊断与互斥终局状态机。
 */
export function evaluateExperiment(spec, eventsByName, windows, opts = {}) {
  const {
    dataIntegrityOk = true,
    backfillPending = false,
    dataIntegrityErrors = [],
    incidentTriggered = false,
    incidentReason = null,
    isFinalEndpoint = false,
    checkpointFraction = null,
    previousCheckpointFraction = null,
    manualReviewPassed = false,
    manualSlicesComplete = false,
    runtimeConfig = null,
  } = opts;

  const attWindowMs = spec.attributionWindowMs ?? ONE_HOUR_MS;
  const W = windows.reliableCutoffMs;
  const T0 = windows.t0Ms;
  const isConfirmatory = spec.runType === 'confirmatory';
  const preReg = validatePreRegistration(spec, { checkIdentity: false });

  const allEnterInCum = sortEventsDeterministic(
    filterHalfOpen(eventsByName.experiment_enter ?? [], T0, W),
  );

  const otherExpSessions = new Set();
  const targetPrefix = baseExperimentPrefix(spec);
  let legacyBatchEnterCount = 0;

  for (const ev of allEnterInCum) {
    const exp = String(ev.props?.experiment ?? '');
    if (!exp || !ev.sessionKey) continue;
    if (exp === spec.experimentKey) continue;
    if (exp.startsWith(targetPrefix)) {
      legacyBatchEnterCount += 1;
    } else {
      otherExpSessions.add(ev.sessionKey);
    }
  }

  const allowedEntryPathSet =
    Array.isArray(spec.entryPaths) && spec.entryPaths.length > 0 ? new Set(spec.entryPaths) : null;
  const targetEnters = allEnterInCum.filter(
    (ev) =>
      ev.props?.experiment === spec.experimentKey &&
      (allowedEntryPathSet
        ? allowedEntryPathSet.has(ev.urlPath)
        : !spec.entryPath || ev.urlPath === spec.entryPath) &&
      ev.sessionKey,
  );

  const sessionMap = new Map();
  const allTargetEnteredSessions = new Set();
  const invalidScenarioEnterSessionKeys = new Set();
  let repeatEnterEvents = 0;
  let invalidScenarioGroupEnterCount = 0;
  let missingScenarioGroupEnterCount = 0;

  for (const ev of targetEnters) {
    const arm = ev.props?.arm;
    if (arm !== 'control' && arm !== 'variant') continue;
    allTargetEnteredSessions.add(ev.sessionKey);

    // r004/r005：all_clean_ab / mobile_clean_ab 下高分实验入组仅允许 scenario_group === 'clean'
    // C1（r006）：ai_risk_ab 下 AI 问题实验入组仅允许 scenario_group === 'issue'
    if (
      spec.id === 'ipsteady_promo' &&
      (spec.triggerMode === 'all_clean_ab' ||
        spec.triggerMode === 'mobile_clean_ab' ||
        spec.triggerMode === 'ai_risk_ab')
    ) {
      const sg = ev.props?.scenario_group;
      const expectedGroup = spec.triggerMode === 'ai_risk_ab' ? 'issue' : 'clean';
      const forbiddenGroup = spec.triggerMode === 'ai_risk_ab' ? 'clean' : 'issue';
      if (sg === forbiddenGroup) {
        invalidScenarioGroupEnterCount += 1;
        invalidScenarioEnterSessionKeys.add(ev.sessionKey);
        continue;
      }
      if (sg !== expectedGroup) {
        missingScenarioGroupEnterCount += 1;
        invalidScenarioEnterSessionKeys.add(ev.sessionKey);
        continue;
      }
    }

    let rec = sessionMap.get(ev.sessionKey);
    if (!rec) {
      rec = { firstTs: ev.ts, firstArm: arm, arms: new Set([arm]), enterCount: 1 };
      sessionMap.set(ev.sessionKey, rec);
    } else {
      rec.enterCount += 1;
      repeatEnterEvents += 1;
      rec.arms.add(arm);
    }
  }

  const cleanSessions = new Map();
  const crossArmSessionKeys = new Set();
  let crossArmCount = 0;
  let crossExperimentCount = 0;
  let repeatEnterSessions = 0;

  for (const [sk, rec] of sessionMap.entries()) {
    if (rec.enterCount > 1) repeatEnterSessions += 1;
    if (rec.arms.size > 1) {
      crossArmCount += 1;
      crossArmSessionKeys.add(sk);
      continue;
    }
    if (otherExpSessions.has(sk)) crossExperimentCount += 1;
    cleanSessions.set(sk, { firstTs: rec.firstTs, arm: rec.firstArm });
  }
  // 若会话已具备合法入组，不重复列入仅无效入组集合
  for (const sk of sessionMap.keys()) {
    invalidScenarioEnterSessionKeys.delete(sk);
  }

  function cohortSlice(startMs, endMs) {
    const control = new Map();
    const variant = new Map();
    for (const [sk, rec] of cleanSessions.entries()) {
      if (rec.firstTs >= startMs && rec.firstTs < endMs) {
        if (rec.arm === 'control') control.set(sk, rec.firstTs);
        else variant.set(sk, rec.firstTs);
      }
    }
    return { control, variant };
  }

  const effectiveMatureEndMs = Math.max(T0, Math.min(windows.cumulativeMatured.endMs, W - attWindowMs));
  const effectiveNewMatEndMs = Math.max(T0, Math.min(windows.newlyMatured.endMs, W - attWindowMs));
  const stepHours =
    Number.isFinite(windows.windowHours) && windows.windowHours > 0 ? windows.windowHours : 3;
  const effectiveNewMatStartMs = Math.max(T0, effectiveNewMatEndMs - stepHours * ONE_HOUR_MS);

  const cumAllCohort = cohortSlice(T0, W);
  const cumMaturedCohort = cohortSlice(T0, effectiveMatureEndMs);
  const newlyMaturedCohort = cohortSlice(effectiveNewMatStartMs, effectiveNewMatEndMs);
  const immatureCohort = cohortSlice(effectiveMatureEndMs, W);
  const instantCohort = cohortSlice(windows.instant.startMs, windows.instant.endMs);

  const clippedEvents = {};
  for (const [name, list] of Object.entries(eventsByName)) {
    clippedEvents[name] = sortEventsDeterministic(filterHalfOpen(list ?? [], T0, W));
  }

  const enteredWithAnyFollowup = new Set();
  for (const name of RELATED_EVENTS) {
    for (const ev of clippedEvents[name] ?? []) {
      const rec = cleanSessions.get(ev.sessionKey);
      if (!rec) continue;
      if (ev.ts >= rec.firstTs && ev.ts < rec.firstTs + attWindowMs) {
        enteredWithAnyFollowup.add(ev.sessionKey);
      }
    }
  }
  const enterWithoutFollowupCount = cleanSessions.size - enteredWithAnyFollowup.size;

  // issue_only / all_clean_ab / mobile_clean_ab / ai_risk_ab 推广实验下，未纳入实验分层的扫描本就不应入组
  const targetPageResults =
    spec.triggerMode === 'issue_only' ||
    spec.triggerMode === 'all_clean_ab' ||
    spec.triggerMode === 'mobile_clean_ab' ||
    spec.triggerMode === 'ai_risk_ab'
      ? []
      : (clippedEvents.scan_result ?? []).filter(
          (ev) => ev.urlPath === spec.entryPath && ev.props?.mode === 'self',
        );
  const targetPageResultSessions = new Set(
    targetPageResults.map((ev) => ev.sessionKey).filter(Boolean),
  );
  let resultWithoutEnterSessions = 0;
  for (const sk of targetPageResultSessions) {
    if (!sessionMap.has(sk)) resultWithoutEnterSessions += 1;
  }

  const attachmentChecks = resolveAttachmentChecks(spec);
  const attachmentByEvent = [];
  const legacyResultEventIds = new Set();
  const conflictResultEventIds = new Set();
  const missingResultEventIds = new Set();
  const decisionMetricMissingIds = new Set();
  const attachmentFailures = [];
  const attachmentPending = [];
  const publicAttachmentFailures = [];
  const publicAttachmentPending = [];

  function recordContamination(ev, expectedArm, { isDecisionMetric = false } = {}) {
    const evExp = ev.props?.experiment;
    const evArm = ev.props?.arm;
    const idKey = ev.eventId || `${ev.eventName}:${ev.sessionKey}:${ev.ts}`;
    if (evExp === spec.experimentKey && evArm === expectedArm) return 'matched';
    if (!evExp || !evArm) {
      // P0-R2-06：必要决策指标（主指标与必要保护项）漏附着无条件计入，绝不因 11+ 自有字段跳过而放行 Gate 0！
      if (isDecisionMetric) {
        decisionMetricMissingIds.add(idKey);
        missingResultEventIds.add(idKey);
      } else if (getOwnKeyCount(ev) <= 10) {
        missingResultEventIds.add(idKey);
      }
      return 'missing';
    }
    if (String(evExp).startsWith(targetPrefix) && evExp !== spec.experimentKey) {
      legacyResultEventIds.add(idKey);
      return 'legacy';
    }
    conflictResultEventIds.add(idKey);
    return 'conflict';
  }

  for (const check of attachmentChecks) {
    const evName = check.eventName;
    const targetPath = check.urlPath;
    const armScope = check.armScope === 'variant_only' ? 'variant_only' : 'both';
    const controlMustBeZero = Boolean(check.controlMustBeZero);
    const perArm = {
      control: { eligible: 0, matched: 0 },
      variant: { eligible: 0, matched: 0 },
    };
    let controlViolations = 0;

    for (const ev of clippedEvents[evName] ?? []) {
      if (targetPath && ev.urlPath !== targetPath) continue;
      const rec = cleanSessions.get(ev.sessionKey);
      if (!rec) continue;
      if (ev.ts < rec.firstTs || ev.ts >= rec.firstTs + attWindowMs) continue;

      // 对照组必须恒为 0 的违规事件无条件计入（不被 >10 键过滤掩盖）
      if (controlMustBeZero && rec.arm === 'control') {
        controlViolations += 1;
      }
      if (getOwnKeyCount(ev) > 10) continue;

      perArm[rec.arm].eligible += 1;
      const outcome = recordContamination(ev, rec.arm);
      if (outcome === 'matched') {
        perArm[rec.arm].matched += 1;
      }
    }

    const totalEligible =
      armScope === 'variant_only'
        ? perArm.variant.eligible
        : perArm.control.eligible + perArm.variant.eligible;
    const totalMatched =
      armScope === 'variant_only'
        ? perArm.variant.matched
        : perArm.control.matched + perArm.variant.matched;
    const rate = totalEligible > 0 ? totalMatched / totalEligible : 0;
    const cRate = perArm.control.eligible > 0 ? perArm.control.matched / perArm.control.eligible : 0;
    const vRate = perArm.variant.eligible > 0 ? perArm.variant.matched / perArm.variant.eligible : 0;
    const armDiffTest =
      armScope === 'variant_only'
        ? { pValue: 1 }
        : twoProportionTest(
            perArm.control.matched,
            perArm.control.eligible,
            perArm.variant.matched,
            perArm.variant.eligible,
          );

    const tag = `${evName}${targetPath ? `(${targetPath})` : ''}`;
    let status = 'PASS';
    if (controlMustBeZero && controlViolations > 0) {
      status = 'FAIL';
      attachmentFailures.push(`${tag} 对照组违规出现 ${controlViolations} 条事件（要求恒为 0）`);
      publicAttachmentFailures.push(`${tag} 对照组违规出现事件`);
    } else if (armScope === 'variant_only') {
      if (perArm.variant.eligible < 30) {
        status = 'INSUFFICIENT_SAMPLE';
        attachmentPending.push(`${tag} 实验组附着分母不足 30（实验 ${perArm.variant.eligible}）`);
        publicAttachmentPending.push(`${tag} 实验组附着分母不足 30`);
      } else if (vRate < 0.9) {
        status = 'FAIL';
        attachmentFailures.push(`${tag} 实验组附着率 < 90%（${(vRate * 100).toFixed(1)}%）`);
        publicAttachmentFailures.push(`${tag} 实验组附着率低于 90% 门禁`);
      }
    } else if (perArm.control.eligible < 30 || perArm.variant.eligible < 30) {
      status = 'INSUFFICIENT_SAMPLE';
      attachmentPending.push(
        `${tag} 分臂附着分母不足 30（对照 ${perArm.control.eligible} / 实验 ${perArm.variant.eligible}）`,
      );
      publicAttachmentPending.push(`${tag} 分臂附着分母不足 30`);
    } else if (rate < 0.9 || cRate < 0.9 || vRate < 0.9) {
      status = 'FAIL';
      attachmentFailures.push(
        `${tag} 附着率 < 90%（总 ${(rate * 100).toFixed(1)}%, 对照 ${(cRate * 100).toFixed(1)}%, 实验 ${(vRate * 100).toFixed(1)}%）`,
      );
      publicAttachmentFailures.push(`${tag} 附着率低于 90% 门禁`);
    } else if (Math.abs(vRate - cRate) > 0.03 && armDiffTest.pValue < 0.01) {
      status = 'FAIL';
      attachmentFailures.push(
        `${tag} 两臂附着率差异显著（对照 ${(cRate * 100).toFixed(1)}% vs 实验 ${(vRate * 100).toFixed(1)}%, p=${armDiffTest.pValue.toFixed(4)}）`,
      );
      publicAttachmentFailures.push(`${tag} 两臂附着率差异显著`);
    }

    attachmentByEvent.push({
      eventName: evName,
      urlPath: targetPath,
      armScope,
      controlMustBeZero,
      controlViolations,
      eligible: totalEligible,
      matched: totalMatched,
      rate,
      control: { ...perArm.control, rate: cRate },
      variant: { ...perArm.variant, rate: vRate },
      diffPValue: armDiffTest.pValue,
      status,
    });
  }

  const strictMatching = isConfirmatory || spec.attributionMode === 'strict';

  function evalMetricOnCohort(metricSpec, cohort, { trackDecisionContamination = false } = {}) {
    const pred = metricSpec.successPredicate;
    const subPreds = Array.isArray(pred.anyOf) ? pred.anyOf : [pred];
    const eventNames = [...new Set(subPreds.map((p) => p.eventName).filter(Boolean))];
    const cHits = new Set();
    const vHits = new Set();
    const looseCHits = new Set();
    const looseVHits = new Set();
    let rejectedBatchMismatch = 0;

    for (const evName of eventNames) {
      const isWhitelisted = RELATED_EVENTS.includes(evName);
      for (const ev of clippedEvents[evName] ?? []) {
        if (!matchesPredicate(ev, pred)) continue;
        const arm = cohort.control.has(ev.sessionKey)
          ? 'control'
          : cohort.variant.has(ev.sessionKey)
            ? 'variant'
            : null;
        if (!arm) continue;
        const enterTs =
          arm === 'control' ? cohort.control.get(ev.sessionKey) : cohort.variant.get(ev.sessionKey);
        if (ev.ts < enterTs || ev.ts >= enterTs + attWindowMs) continue;

        // 独立宽松敏感性口径（仅排除显式其他实验事件，不重复计入污染、不参与统计决策）
        const isExplicitOtherExp =
          Boolean(ev.props?.experiment) && ev.props.experiment !== spec.experimentKey;
        if (strictMatching && isWhitelisted && !isExplicitOtherExp) {
          if (arm === 'control') looseCHits.add(ev.sessionKey);
          else looseVHits.add(ev.sessionKey);
        }

        if (strictMatching && isWhitelisted) {
          if (ev.props?.experiment !== spec.experimentKey || ev.props?.arm !== arm) {
            rejectedBatchMismatch += 1;
            if (trackDecisionContamination) {
              recordContamination(ev, arm, { isDecisionMetric: true });
            }
            continue;
          }
        } else if (isExplicitOtherExp) {
          rejectedBatchMismatch += 1;
          if (trackDecisionContamination) {
            recordContamination(ev, arm, { isDecisionMetric: true });
          }
          continue;
        }

        if (arm === 'control') cHits.add(ev.sessionKey);
        else vHits.add(ev.sessionKey);
      }
    }

    const looseControlRate = cohort.control.size > 0 ? looseCHits.size / cohort.control.size : 0;
    const looseVariantRate = cohort.variant.size > 0 ? looseVHits.size / cohort.variant.size : 0;

    return {
      id: metricSpec.id,
      label: metricSpec.label,
      direction: metricSpec.direction,
      decisionRole: metricSpec.decisionRole,
      nonInferiorityMargin: metricSpec.nonInferiorityMargin ?? null,
      minimumBusinessLift: metricSpec.minimumBusinessLift ?? null,
      rejectedBatchMismatch,
      ...(strictMatching
        ? {
            looseSensitivity: {
              controlHits: looseCHits.size,
              variantHits: looseVHits.size,
              controlRate: looseControlRate,
              variantRate: looseVariantRate,
              diff: looseVariantRate - looseControlRate,
            },
          }
        : {}),
      ...twoProportionTest(cHits.size, cohort.control.size, vHits.size, cohort.variant.size, {
        direction: metricSpec.direction,
        nonInferiorityMargin: metricSpec.nonInferiorityMargin ?? 0,
      }),
    };
  }

  // 推广链路完整性诊断（回应 Codex R2 P0-4）：
  // 严格按「无目标 enter / 跨臂剔除 / 无效入组剔除 / 早于入组 / 窗外 / 窗内」互斥分层，
  // 区分正常 after_view=false 快点与异常 after_view=true 孤立点击，并暴露无标签高分事件可见性。
  const CLEAN_SCENARIO_SET = new Set(['clean_price', 'res_pass_price']);
  const AI_RISK_PAGE_SET = new Set(['claude', 'chatgpt', 'gemini']);
  const isTargetPromoScenarioEvent = (ev) =>
    spec.triggerMode === 'ai_risk_ab'
      ? ev.props?.scenario === 'ai_risk' && AI_RISK_PAGE_SET.has(ev.props?.page)
      : CLEAN_SCENARIO_SET.has(ev.props?.scenario);
  let totalPromoClicksInVariant = 0;
  let totalPromoClicksInControl = 0;
  let orphanPromoClickCount = 0;
  const labeledViewsWithoutEnterByArm = { control: 0, variant: 0 };
  const labeledClicksWithoutEnterByArm = { control: 0, variant: 0 };
  const crossArmExcludedViewsByArm = { control: 0, variant: 0 };
  const crossArmExcludedClicksByArm = { control: 0, variant: 0 };
  let invalidScenarioExcludedViews = 0;
  let invalidScenarioExcludedClicks = 0;
  const preEnterLabeledViewsByArm = { control: 0, variant: 0 };
  const preEnterLabeledClicksByArm = { control: 0, variant: 0 };
  const outOfWindowLabeledViewsByArm = { control: 0, variant: 0 };
  const outOfWindowLabeledClicksByArm = { control: 0, variant: 0 };
  const wrongArmViewsByArm = { control: 0, variant: 0 };
  const wrongArmClicksByArm = { control: 0, variant: 0 };
  const fastClicksWithoutViewByArm = { control: 0, variant: 0 };
  const orphanAfterViewClicksByArm = { control: 0, variant: 0 };
  const unknownAfterViewClicksWithoutViewByArm = { control: 0, variant: 0 };
  let unlabeledCleanViewsWithoutEnter = 0;
  let unlabeledCleanClicksWithoutEnter = 0;
  let malformedLabelCleanViewsWithoutEnter = 0;
  let malformedLabelCleanClicksWithoutEnter = 0;
  const unlabeledCleanInWindowViewsByArm = { control: 0, variant: 0 };
  const unlabeledCleanInWindowClicksByArm = { control: 0, variant: 0 };
  const cleanScenarioViewAttachment = {
    control: { eligible: 0, matched: 0 },
    variant: { eligible: 0, matched: 0 },
  };
  const cleanScenarioClickAttachment = {
    control: { eligible: 0, matched: 0 },
    variant: { eligible: 0, matched: 0 },
  };
  const viewsBySession = new Map();
  for (const pv of clippedEvents.promo_view ?? []) {
    if (!pv.sessionKey) continue;
    const isTargetLabeled =
      pv.props?.experiment === spec.experimentKey &&
      (pv.props?.arm === 'control' || pv.props?.arm === 'variant');
    const isCleanScenario = isTargetPromoScenarioEvent(pv);

    if (!allTargetEnteredSessions.has(pv.sessionKey)) {
      if (isTargetLabeled) {
        labeledViewsWithoutEnterByArm[pv.props.arm] += 1;
      } else if (isCleanScenario) {
        if (!pv.props?.experiment && !pv.props?.arm) {
          unlabeledCleanViewsWithoutEnter += 1;
        } else if (
          pv.props?.experiment === spec.experimentKey ||
          (!pv.props?.experiment && Boolean(pv.props?.arm))
        ) {
          malformedLabelCleanViewsWithoutEnter += 1;
        }
      }
    } else if (crossArmSessionKeys.has(pv.sessionKey)) {
      if (isTargetLabeled) {
        crossArmExcludedViewsByArm[pv.props.arm] += 1;
      }
    } else if (invalidScenarioEnterSessionKeys.has(pv.sessionKey)) {
      if (isTargetLabeled) {
        invalidScenarioExcludedViews += 1;
      }
    } else {
      const rec = cleanSessions.get(pv.sessionKey);
      if (rec) {
        if (pv.ts < rec.firstTs) {
          if (isTargetLabeled) preEnterLabeledViewsByArm[rec.arm] += 1;
        } else if (pv.ts >= rec.firstTs + attWindowMs) {
          if (isTargetLabeled) outOfWindowLabeledViewsByArm[rec.arm] += 1;
        } else {
          if (isTargetLabeled && pv.props.arm !== rec.arm) {
            wrongArmViewsByArm[rec.arm] += 1;
          }
          if (isCleanScenario && (!pv.props?.experiment || !pv.props?.arm)) {
            unlabeledCleanInWindowViewsByArm[rec.arm] += 1;
          }
          if (isCleanScenario && getOwnKeyCount(pv) <= 10) {
            cleanScenarioViewAttachment[rec.arm].eligible += 1;
            if (pv.props?.experiment === spec.experimentKey && pv.props?.arm === rec.arm) {
              cleanScenarioViewAttachment[rec.arm].matched += 1;
            }
          }
        }
      }
    }
    let list = viewsBySession.get(pv.sessionKey);
    if (!list) {
      list = [];
      viewsBySession.set(pv.sessionKey, list);
    }
    list.push(pv);
  }
  for (const click of clippedEvents.promo_click ?? []) {
    if (!click.sessionKey) continue;
    const isTargetLabeled =
      click.props?.experiment === spec.experimentKey &&
      (click.props?.arm === 'control' || click.props?.arm === 'variant');
    const isCleanScenario = isTargetPromoScenarioEvent(click);

    if (!allTargetEnteredSessions.has(click.sessionKey)) {
      if (isTargetLabeled) {
        labeledClicksWithoutEnterByArm[click.props.arm] += 1;
      } else if (isCleanScenario) {
        if (!click.props?.experiment && !click.props?.arm) {
          unlabeledCleanClicksWithoutEnter += 1;
        } else if (
          click.props?.experiment === spec.experimentKey ||
          (!click.props?.experiment && Boolean(click.props?.arm))
        ) {
          malformedLabelCleanClicksWithoutEnter += 1;
        }
      }
      continue;
    }
    if (crossArmSessionKeys.has(click.sessionKey)) {
      if (isTargetLabeled) {
        crossArmExcludedClicksByArm[click.props.arm] += 1;
      }
      continue;
    }
    if (invalidScenarioEnterSessionKeys.has(click.sessionKey)) {
      if (isTargetLabeled) {
        invalidScenarioExcludedClicks += 1;
      }
      continue;
    }
    const rec = cleanSessions.get(click.sessionKey);
    if (!rec) continue;
    if (click.ts < rec.firstTs) {
      if (isTargetLabeled) preEnterLabeledClicksByArm[rec.arm] += 1;
      continue;
    }
    if (click.ts >= rec.firstTs + attWindowMs) {
      if (isTargetLabeled) outOfWindowLabeledClicksByArm[rec.arm] += 1;
      continue;
    }
    if (isTargetLabeled && click.props.arm !== rec.arm) {
      wrongArmClicksByArm[rec.arm] += 1;
    }
    if (isCleanScenario && (!click.props?.experiment || !click.props?.arm)) {
      unlabeledCleanInWindowClicksByArm[rec.arm] += 1;
    }
    if (isCleanScenario && getOwnKeyCount(click) <= 10) {
      cleanScenarioClickAttachment[rec.arm].eligible += 1;
      if (click.props?.experiment === spec.experimentKey && click.props?.arm === rec.arm) {
        cleanScenarioClickAttachment[rec.arm].matched += 1;
      }
    }
    if (strictMatching) {
      if (click.props?.experiment !== spec.experimentKey || click.props?.arm !== rec.arm) continue;
    } else if (click.props?.experiment && click.props.experiment !== spec.experimentKey) {
      continue;
    }
    if (rec.arm === 'variant') totalPromoClicksInVariant += 1;
    else totalPromoClicksInControl += 1;
    const candidates = viewsBySession.get(click.sessionKey) ?? [];
    const hasPrecedingView = candidates.some((pv) => {
      if (pv.ts < rec.firstTs || pv.ts > click.ts) return false;
      if (strictMatching && (pv.props?.experiment !== spec.experimentKey || pv.props?.arm !== rec.arm)) {
        return false;
      }
      const sameField = (k) => (click.props?.[k] ?? null) === (pv.props?.[k] ?? null);
      return (
        sameField('page') &&
        sameField('placement') &&
        sameField('scenario') &&
        sameField('mode') &&
        sameField('creative')
      );
    });
    if (!hasPrecedingView) {
      if (click.props?.after_view === false) {
        fastClicksWithoutViewByArm[rec.arm] += 1;
      } else if (click.props?.after_view === true) {
        orphanAfterViewClicksByArm[rec.arm] += 1;
        orphanPromoClickCount += 1;
      } else {
        unknownAfterViewClicksWithoutViewByArm[rec.arm] += 1;
      }
    }
  }

  const fastSignals = (spec.fastSignals ?? []).map((m) => evalMetricOnCohort(m, cumAllCohort));
  const primaryCum = evalMetricOnCohort(spec.primary, cumMaturedCohort, {
    trackDecisionContamination: true,
  });
  evalMetricOnCohort(spec.primary, cumAllCohort, { trackDecisionContamination: true });
  const primaryNewlyMatured = evalMetricOnCohort(spec.primary, newlyMaturedCohort);
  const secondary = (spec.secondary ?? []).map((m) => evalMetricOnCohort(m, cumMaturedCohort));
  const guardrails = (spec.guardrails ?? []).map((m) => {
    if (m.decisionRole === 'required_guardrail') {
      evalMetricOnCohort(m, cumAllCohort, { trackDecisionContamination: true });
    }
    return evalMetricOnCohort(m, cumMaturedCohort, {
      trackDecisionContamination: m.decisionRole === 'required_guardrail',
    });
  });
  const diagnostics = (spec.diagnostics ?? []).map((m) => evalMetricOnCohort(m, cumMaturedCohort));

  const legacyBatchResultCount = legacyResultEventIds.size;
  const conflictBatchResultCount = conflictResultEventIds.size;
  const missingBatchResultCount = missingResultEventIds.size;
  const decisionMetricMissingCount = decisionMetricMissingIds.size;

  const expectedVariantRatio =
    typeof spec.variantRatio === 'number' && spec.variantRatio > 0 && spec.variantRatio < 1
      ? spec.variantRatio
      : 0.5;
  const srm = srmTest(cumAllCohort.control.size, cumAllCohort.variant.size, expectedVariantRatio);
  const totalWithCrossArm = cleanSessions.size + crossArmCount;
  const crossArmRate = totalWithCrossArm > 0 ? crossArmCount / totalWithCrossArm : 0;
  const crossExperimentRate = cleanSessions.size > 0 ? crossExperimentCount / cleanSessions.size : 0;

  const gateFailReasons = [];
  const gatePendingReasons = [];
  const publicGateFailReasons = [];
  const publicGatePendingReasons = [];

  if (!dataIntegrityOk) {
    gateFailReasons.push(
      ...(dataIntegrityErrors.length > 0 ? dataIntegrityErrors : ['数据完整性对账失败']),
    );
    publicGateFailReasons.push('数据完整性对账未通过');
  }
  if (backfillPending) {
    gatePendingReasons.push('历史回填尚未完成（BACKFILL_PENDING）');
    publicGatePendingReasons.push('历史回填尚未完成（BACKFILL_PENDING）');
  }

  // P0-R2-06 / r004 P0-5 / R3 P0-5：三态区分（UNVERIFIED / VERIFIED / FAILED），与 schema.ts 及 apply-experiments-config.mjs 保持 100% 同步的策略包锁校验
  const STRUCTURED_PRICE_ANCHOR_RE = /^\$(\d{1,3}(?:\.\d{1,2})?)\/月起(?:·([^<>]{1,40}))?$/;
  const APPROVED_DISCOUNT_CLAUSES = new Set(['本渠道注册新客首单月付首条可享95折']);
  const isValidStrictPriceAnchor = (raw) => {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const match = STRUCTURED_PRICE_ANCHOR_RE.exec(trimmed);
    if (!match) return false;
    const num = Number(match[1]);
    if (!Number.isFinite(num) || num < 0.5 || num > 999) return false;
    const clause = (match[2] ?? '').trim();
    if (clause && !APPROVED_DISCOUNT_CLAUSES.has(clause)) return false;
    return true;
  };

  let runtimeConfigVerificationStatus = 'UNVERIFIED';
  if (runtimeConfig !== null && runtimeConfig !== undefined) {
    const rtFailStart = gateFailReasons.length;
    const runtimeSpec = runtimeConfig?.experiments?.[spec.id];
    if (!runtimeSpec) {
      gateFailReasons.push(`运行配置缺少目标实验定义：${spec.id}`);
      publicGateFailReasons.push('运行配置缺少目标实验定义');
    } else {
      if (
        typeof runtimeSpec.variantRatio !== 'number' ||
        Math.abs(runtimeSpec.variantRatio - expectedVariantRatio) > 1e-6
      ) {
        gateFailReasons.push(
          `运行配置与注册表分配比例不一致：runtime=${runtimeSpec.variantRatio} vs registry=${expectedVariantRatio}`,
        );
        publicGateFailReasons.push('运行配置与注册表分配比例不一致');
      }
      if (runtimeSpec.runId !== spec.runId) {
        gateFailReasons.push(
          `运行配置与注册表 runId 不一致：runtime=${runtimeSpec.runId} vs registry=${spec.runId}`,
        );
        publicGateFailReasons.push('运行配置与注册表批次 runId 不一致');
      }
      if (
        typeof runtimeSpec.ttlDays !== 'number' ||
        typeof spec.assignmentTtlHours !== 'number' ||
        runtimeSpec.ttlDays * 24 !== spec.assignmentTtlHours
      ) {
        gateFailReasons.push(
          `运行配置分组 TTL(${runtimeSpec.ttlDays * 24}h) 与注册表(${spec.assignmentTtlHours}h)不一致`,
        );
        publicGateFailReasons.push('运行配置分组有效期与注册表不一致');
      }
      if (spec.id === 'ipsteady_promo' && typeof spec.triggerMode === 'string') {
        if (runtimeSpec.triggerMode !== spec.triggerMode) {
          gateFailReasons.push(
            `运行配置 triggerMode(${String(runtimeSpec.triggerMode ?? 'undefined')}) 与注册表(${spec.triggerMode})不一致`,
          );
          publicGateFailReasons.push('运行配置触发模式与注册表不一致');
        }
      }
      if (spec.id === 'ipsteady_promo' && spec.triggerMode === 'all_clean_ab') {
        if (runtimeSpec.enabled !== true || runtimeSpec.mode !== 'ab') {
          gateFailReasons.push(
            `运行配置未处于活跃 ab 态：enabled=${String(runtimeSpec.enabled)}, mode=${String(runtimeSpec.mode)}`,
          );
          publicGateFailReasons.push('运行配置未处于活跃推广实验状态');
        }
        if (runtimeSpec.control?.visible !== true || runtimeSpec.variant?.visible !== true) {
          gateFailReasons.push('运行配置 all_clean_ab 存在单臂 visible !== true');
          publicGateFailReasons.push('运行配置存在实验臂不可见');
        }
        const cAngle = runtimeSpec.control?.cleanAngle;
        const vAngle = runtimeSpec.variant?.cleanAngle;
        if (!cAngle || !vAngle || cAngle === vAngle) {
          gateFailReasons.push('运行配置 all_clean_ab 两臂 cleanAngle 缺失或重复');
          publicGateFailReasons.push('运行配置两臂高分策略角度无效');
        }
        if (
          !runtimeSpec.control?.style ||
          runtimeSpec.control.style !== runtimeSpec.variant?.style
        ) {
          gateFailReasons.push('运行配置 all_clean_ab 两臂 style 缺失或不一致');
          publicGateFailReasons.push('运行配置两臂呈现样式不一致');
        }
        if (
          (runtimeSpec.control?.placement ?? 'after_card') !==
          (runtimeSpec.variant?.placement ?? 'after_card')
        ) {
          gateFailReasons.push('运行配置 all_clean_ab 两臂 placement 不一致');
          publicGateFailReasons.push('运行配置两臂版位不一致');
        }
        if (
          (runtimeSpec.control?.onlyWhenScoreBelow ?? 0) !==
          (runtimeSpec.variant?.onlyWhenScoreBelow ?? 0)
        ) {
          gateFailReasons.push('运行配置 all_clean_ab 两臂 onlyWhenScoreBelow 不一致');
          publicGateFailReasons.push('运行配置两臂分数阈值不一致');
        }
        if (
          runtimeSpec.control?.copyMode === 'static' ||
          runtimeSpec.variant?.copyMode === 'static'
        ) {
          gateFailReasons.push('运行配置 all_clean_ab 存在 copyMode=static 覆盖策略包');
          publicGateFailReasons.push('运行配置存在静态文案覆盖策略包');
        }
        if (spec.runId === 'r004') {
          if (runtimeSpec.ttlDays !== 28) {
            gateFailReasons.push(`r004 ttlDays=${String(runtimeSpec.ttlDays)} !== 28`);
            publicGateFailReasons.push('r004 分组有效期非 28 天');
          }
          if (cAngle !== 'price' || vAngle !== 'dedicated') {
            gateFailReasons.push(
              `r004 策略角度映射错误：control=${String(cAngle)} vs variant=${String(vAngle)}（要求 price / dedicated）`,
            );
            publicGateFailReasons.push('r004 策略角度映射与预注册不一致');
          }
          if (
            runtimeSpec.control?.style !== 'responsive' ||
            runtimeSpec.variant?.style !== 'responsive'
          ) {
            gateFailReasons.push('r004 两臂 style 必须为 responsive');
            publicGateFailReasons.push('r004 两臂样式非 responsive');
          }
          if (
            (runtimeSpec.control?.placement ?? 'after_card') !== 'after_card' ||
            (runtimeSpec.variant?.placement ?? 'after_card') !== 'after_card'
          ) {
            gateFailReasons.push('r004 两臂 placement 必须固定为 after_card');
            publicGateFailReasons.push('r004 两臂版位与预注册不一致');
          }
          if (
            (runtimeSpec.control?.onlyWhenScoreBelow ?? 0) !== 0 ||
            (runtimeSpec.variant?.onlyWhenScoreBelow ?? 0) !== 0
          ) {
            gateFailReasons.push('r004 两臂 onlyWhenScoreBelow 必须为 0');
            publicGateFailReasons.push('r004 存在非法分数阈值过滤');
          }
          if (runtimeSpec.trafficPercent !== 100) {
            gateFailReasons.push(`r004 trafficPercent=${String(runtimeSpec.trafficPercent)} !== 100`);
            publicGateFailReasons.push('r004 流量比例与预注册不一致');
          }
          const defaultRootHref = 'https://ipsteady.com/?c=ipqc';
          if (
            runtimeSpec.control?.href !== defaultRootHref ||
            runtimeSpec.variant?.href !== defaultRootHref
          ) {
            gateFailReasons.push('r004 存在臂级 href 覆盖 8 页策略包承接页');
            publicGateFailReasons.push('r004 臂级链接覆盖破坏策略包');
          }
          for (const armName of ['control', 'variant']) {
            const armObj = runtimeSpec[armName] ?? {};
            for (const fk of ['headline', 'body', 'compactBody', 'cta', 'compactCta']) {
              if (typeof armObj[fk] === 'string' && armObj[fk].trim() !== '') {
                gateFailReasons.push(`r004 禁止通过臂级静态文案 ${armName}.${fk} 覆盖策略包`);
                publicGateFailReasons.push('r004 存在臂级静态文案覆盖策略包');
              }
            }
            if (
              armObj.scenarioOverrides &&
              (armObj.scenarioOverrides.clean_price !== undefined ||
                armObj.scenarioOverrides.res_pass_price !== undefined)
            ) {
              gateFailReasons.push(`r004 禁止通过 ${armName}.scenarioOverrides 覆写高分实验场景`);
              publicGateFailReasons.push('r004 存在高分场景覆写破坏策略包');
            }
            const pa = typeof armObj.priceAnchor === 'string' ? armObj.priceAnchor.trim() : '';
            if (pa !== '' && !isValidStrictPriceAnchor(pa)) {
              gateFailReasons.push(`r004 ${armName}.priceAnchor 不符合正数金额与经审核优惠枚举`);
              publicGateFailReasons.push('r004 价格锚点不符合合规枚举');
            }
          }
          const cPrice = typeof runtimeSpec.control?.priceAnchor === 'string' ? runtimeSpec.control.priceAnchor.trim() : '';
          const vPrice = typeof runtimeSpec.variant?.priceAnchor === 'string' ? runtimeSpec.variant.priceAnchor.trim() : '';
          if (cPrice !== vPrice) {
            gateFailReasons.push('r004 两臂 priceAnchor 不一致');
            publicGateFailReasons.push('r004 两臂价格锚点不一致');
          }
        }
      }
      if (spec.id === 'ipsteady_promo' && spec.triggerMode === 'ai_risk_ab') {
        const C1_CTA = '查看 AI 线路选型表';
        const C1_COMPACT_CTA = '看线路选型';
        const defaultRootHref = 'https://ipsteady.com/?c=ipqc';
        if (runtimeSpec.enabled !== true || runtimeSpec.mode !== 'ab') {
          gateFailReasons.push(
            `C1 运行配置未处于活跃 ab 态：enabled=${String(runtimeSpec.enabled)}, mode=${String(runtimeSpec.mode)}`,
          );
          publicGateFailReasons.push('C1 运行配置未处于活跃推广实验状态');
        }
        if (runtimeSpec.trafficPercent !== 100) {
          gateFailReasons.push(`C1 trafficPercent=${String(runtimeSpec.trafficPercent)} !== 100`);
          publicGateFailReasons.push('C1 流量比例与预注册不一致');
        }
        if (runtimeSpec.ttlDays !== 28) {
          gateFailReasons.push(`C1 ttlDays=${String(runtimeSpec.ttlDays)} !== 28`);
          publicGateFailReasons.push('C1 分组有效期非 28 天');
        }
        if (runtimeSpec.control?.visible !== true || runtimeSpec.variant?.visible !== true) {
          gateFailReasons.push('C1 运行配置存在单臂 visible !== true');
          publicGateFailReasons.push('C1 运行配置存在实验臂不可见');
        }
        if (
          runtimeSpec.control?.style !== 'responsive' ||
          runtimeSpec.variant?.style !== 'responsive'
        ) {
          gateFailReasons.push('C1 两臂 style 必须为 responsive');
          publicGateFailReasons.push('C1 两臂样式非 responsive');
        }
        if (
          (runtimeSpec.control?.placement ?? 'after_card') !== 'after_card' ||
          (runtimeSpec.variant?.placement ?? 'after_card') !== 'after_card'
        ) {
          gateFailReasons.push('C1 两臂 placement 必须固定为 after_card');
          publicGateFailReasons.push('C1 两臂版位与预注册不一致');
        }
        if (
          runtimeSpec.control?.copyMode === 'static' ||
          runtimeSpec.variant?.copyMode === 'static'
        ) {
          gateFailReasons.push('C1 禁止 copyMode=static 覆盖场景文案');
          publicGateFailReasons.push('C1 存在静态文案覆盖');
        }
        if (
          runtimeSpec.control?.cleanAngle !== 'price' ||
          runtimeSpec.variant?.cleanAngle !== 'price'
        ) {
          gateFailReasons.push('C1 两臂 cleanAngle 均须保持 price');
          publicGateFailReasons.push('C1 两臂常驻基线角度与预注册不一致');
        }
        if (
          (runtimeSpec.control?.onlyWhenScoreBelow ?? 0) !== 0 ||
          (runtimeSpec.variant?.onlyWhenScoreBelow ?? 0) !== 0
        ) {
          gateFailReasons.push('C1 两臂 onlyWhenScoreBelow 必须为 0');
          publicGateFailReasons.push('C1 存在非法分数阈值过滤');
        }
        if (
          runtimeSpec.control?.href !== defaultRootHref ||
          runtimeSpec.variant?.href !== defaultRootHref
        ) {
          gateFailReasons.push('C1 禁止臂级 href 覆盖 /use-cases/ai 承接页');
          publicGateFailReasons.push('C1 臂级链接覆盖破坏单变量约束');
        }
        for (const armName of ['control', 'variant']) {
          const armObj = runtimeSpec[armName] ?? {};
          for (const fk of ['headline', 'body', 'compactBody', 'cta', 'compactCta']) {
            if (typeof armObj[fk] === 'string' && armObj[fk].trim() !== '') {
              gateFailReasons.push(`C1 禁止通过臂级静态文案 ${armName}.${fk} 覆盖全站文案`);
              publicGateFailReasons.push('C1 存在臂级静态文案覆盖');
            }
          }
          const pa = typeof armObj.priceAnchor === 'string' ? armObj.priceAnchor.trim() : '';
          if (pa !== '' && !isValidStrictPriceAnchor(pa)) {
            gateFailReasons.push(`C1 ${armName}.priceAnchor 不符合正数金额与经审核优惠枚举`);
            publicGateFailReasons.push('C1 价格锚点不符合合规枚举');
          }
        }
        const cPrice =
          typeof runtimeSpec.control?.priceAnchor === 'string'
            ? runtimeSpec.control.priceAnchor.trim()
            : '';
        const vPrice =
          typeof runtimeSpec.variant?.priceAnchor === 'string'
            ? runtimeSpec.variant.priceAnchor.trim()
            : '';
        if (cPrice !== vPrice) {
          gateFailReasons.push('C1 两臂 priceAnchor 不一致');
          publicGateFailReasons.push('C1 两臂价格锚点不一致');
        }
        const cOv = runtimeSpec.control?.scenarioOverrides;
        if (cOv && Object.keys(cOv).length > 0) {
          gateFailReasons.push('C1 A 臂禁止配置 scenarioOverrides');
          publicGateFailReasons.push('C1 A 臂存在非法文案覆写');
        }
        const vOv = runtimeSpec.variant?.scenarioOverrides;
        const vKeys = vOv ? Object.keys(vOv) : [];
        if (!vOv || vKeys.length !== 1 || vKeys[0] !== 'ai_risk' || !vOv.ai_risk) {
          gateFailReasons.push('C1 B 臂必须且仅允许配置 scenarioOverrides.ai_risk');
          publicGateFailReasons.push('C1 B 臂场景覆写范围不符合单变量约束');
        } else {
          for (const fk of ['href', 'headline', 'body', 'compactBody']) {
            if (vOv.ai_risk[fk] !== undefined && String(vOv.ai_risk[fk]).trim() !== '') {
              gateFailReasons.push(`C1 单变量实验禁止覆写 ai_risk.${fk}`);
              publicGateFailReasons.push('C1 B 臂存在按钮以外的文案/链接覆写');
            }
          }
          if (vOv.ai_risk.cta !== C1_CTA || vOv.ai_risk.compactCta !== C1_COMPACT_CTA) {
            gateFailReasons.push('C1 B 臂按钮文案与预注册选型表文案不一致');
            publicGateFailReasons.push('C1 B 臂按钮文案与预注册不一致');
          }
        }
      }
    }
    runtimeConfigVerificationStatus =
      gateFailReasons.length === rtFailStart ? 'VERIFIED' : 'FAILED';
  }
  const runtimeConfigVerified = runtimeConfigVerificationStatus === 'VERIFIED';

  if (
    spec.id === 'ipsteady_promo' &&
    (spec.triggerMode === 'all_clean_ab' ||
      spec.triggerMode === 'mobile_clean_ab' ||
      spec.triggerMode === 'ai_risk_ab')
  ) {
    const modeLabel = spec.triggerMode;
    const forbiddenGroup = spec.triggerMode === 'ai_risk_ab' ? 'clean' : 'issue';
    if (invalidScenarioGroupEnterCount > 0) {
      gateFailReasons.push(
        `${modeLabel} 检出 ${invalidScenarioGroupEnterCount} 条 scenario_group=${forbiddenGroup} 非法入组（已剔除有效分母）`,
      );
      publicGateFailReasons.push(
        spec.triggerMode === 'ai_risk_ab'
          ? 'AI 问题实验检出高分人群非法入组事件（已剔除有效分母）'
          : '高分实验检出问题人群非法入组事件（已剔除有效分母）',
      );
    }
    if (missingScenarioGroupEnterCount > 0) {
      gateFailReasons.push(
        `${modeLabel} 检出 ${missingScenarioGroupEnterCount} 条缺失或未知 scenario_group 入组（已剔除有效分母）`,
      );
      publicGateFailReasons.push('分层实验检出缺失场景分层标签的入组事件（已剔除有效分母）');
    }
  }

  if (srm.status === 'FAIL') {
    gateFailReasons.push(
      `SRM 显著失衡：对照 ${srm.controlN} vs 实验 ${srm.variantN}（预期实验占比 ${(expectedVariantRatio * 100).toFixed(1)}%, p=${srm.pValue.toFixed(4)}）`,
    );
    publicGateFailReasons.push('SRM 样本比例显著失衡');
  } else if (srm.status === 'INSUFFICIENT_SAMPLE') {
    gatePendingReasons.push(`SRM 样本不足（合计 ${srm.total} < 20）`);
    publicGatePendingReasons.push('SRM 样本不足（总入组 < 20）');
  } else if (srm.status === 'WARN') {
    gatePendingReasons.push(`SRM 预警未消除（p=${srm.pValue.toFixed(4)}）`);
    publicGatePendingReasons.push('SRM 样本比例预警未消除');
  }

  if (crossArmRate > 0.02 && crossArmCount >= 3) {
    gateFailReasons.push(
      `同会话跨臂串组超限：${crossArmCount} 会话（${(crossArmRate * 100).toFixed(1)}%）`,
    );
    publicGateFailReasons.push('同会话跨臂串组比例超限');
  }
  if (crossExperimentRate > 0.01 && crossExperimentCount >= 3) {
    gateFailReasons.push(
      `跨实验串组超限：${crossExperimentCount} 会话（${(crossExperimentRate * 100).toFixed(1)}%）`,
    );
    publicGateFailReasons.push('跨实验串组比例超限');
  }
  if (attachmentFailures.length > 0) {
    gateFailReasons.push(...attachmentFailures);
    publicGateFailReasons.push(...publicAttachmentFailures);
  }
  if (attachmentPending.length > 0) {
    gatePendingReasons.push(...attachmentPending);
    publicGatePendingReasons.push(...publicAttachmentPending);
  }

  // P0-R2-06：确认期除 legacy / conflict 外，必要决策指标（主指标 + 必要保护项）存在漏附着同样必须阻断 Gate 0！
  if (
    isConfirmatory &&
    (legacyBatchResultCount > 0 ||
      conflictBatchResultCount > 0 ||
      decisionMetricMissingCount > 0)
  ) {
    gateFailReasons.push(
      `确认期检出批次污染或必要决策指标漏附着：legacy=${legacyBatchResultCount}, conflict=${conflictBatchResultCount}, decisionMissing=${decisionMetricMissingCount}`,
    );
    publicGateFailReasons.push('确认期检出批次污染或必要决策指标漏附着');
  }

  const maturedTotal = cumMaturedCohort.control.size + cumMaturedCohort.variant.size;
  const primaryExpectedHits = maturedTotal * Number(spec.primary.baselineRate ?? 0);
  if (primaryExpectedHits >= 10 && primaryCum.control.hits + primaryCum.variant.hits === 0) {
    gateFailReasons.push(`主指标异常归零（预期命中 ${primaryExpectedHits.toFixed(1)} >= 10，实得 0）`);
    publicGateFailReasons.push('主指标异常归零');
  }

  let gate0Status = 'PASS';
  if (gateFailReasons.length > 0) gate0Status = 'GATE_FAIL';
  else if (gatePendingReasons.length > 0) gate0Status = 'GATE_PENDING';

  const elapsedHours = Math.max(0, (W - T0) / ONE_HOUR_MS);
  const maturedC = cumMaturedCohort.control.size;
  const maturedV = cumMaturedCohort.variant.size;
  const targetPerArm = spec.targetSamplePerArm;
  const identityStatus = spec.identityStatus ?? 'UNVERIFIED';
  const requiredGuardrails = guardrails.filter((g) => g.decisionRole === 'required_guardrail');

  // P0-R2-07：统一中期止损节点资格判定（必须同时满足合法节点、严格递增、每臂成熟 >= 100 且真实信息量 >= checkpointFraction）
  const actualInfoFraction =
    typeof targetPerArm === 'number' && targetPerArm > 0
      ? Math.min(maturedC, maturedV) / targetPerArm
      : 0;
  const isInterimCheckpointEligible =
    checkpointFraction != null &&
    ALLOWED_INTERIM_CHECKPOINTS.includes(checkpointFraction) &&
    (previousCheckpointFraction == null || checkpointFraction > previousCheckpointFraction) &&
    maturedC >= 100 &&
    maturedV >= 100 &&
    actualInfoFraction >= checkpointFraction;

  let decisionState = 'COLLECTING';
  let decisionReason = '样本收集中';
  let publicDecisionReason = '样本收集中';
  const harmDetails = [];

  if (incidentTriggered) {
    decisionState = 'INCIDENT_ALERT';
    decisionReason = `工程事故告警（独立于统计显著性）：${incidentReason ?? '核心功能/隐私异常'}`;
    publicDecisionReason = '工程事故告警（独立于统计显著性）';
  } else if (backfillPending) {
    decisionState = 'BACKFILL_PENDING';
    decisionReason = '历史桶回填未完成，暂停完整累计结论与裁决';
    publicDecisionReason = decisionReason;
  } else if (!isConfirmatory || spec.decisionEnabled !== true) {
    if (gate0Status === 'GATE_FAIL') {
      decisionState = 'GATE_FAIL';
      decisionReason = `探索期链路体检红灯：${gateFailReasons.join('；')}`;
      publicDecisionReason = `探索期链路体检红灯：${publicGateFailReasons.join('；')}`;
    } else {
      decisionState = 'EXPLORATORY_ONLY';
      decisionReason =
        '探索期/非确认批次（runType !== confirmatory），仅做只读观测与 Gate 0 体检，禁止统计止损或放量';
      publicDecisionReason = decisionReason;
    }
  } else if (!preReg.valid) {
    decisionState = 'INVALID';
    decisionReason = `预注册校验失败：${preReg.errors.join('；')}`;
    publicDecisionReason = decisionReason;
  } else if (isFinalEndpoint) {
    if (gate0Status === 'GATE_FAIL' || identityStatus === 'INVALID') {
      decisionState = 'INVALID';
      decisionReason =
        identityStatus === 'INVALID'
          ? '身份可信度状态为 INVALID，本次实验作废'
          : `Gate 0 失败：${gateFailReasons.join('；')}`;
      publicDecisionReason =
        identityStatus === 'INVALID'
          ? '身份可信度状态为 INVALID，本次实验作废'
          : `Gate 0 失败：${publicGateFailReasons.join('；')}`;
    } else {
      const canUseStatisticalInference = identityStatus === 'VALIDATED' && gate0Status === 'PASS';

      if (canUseStatisticalInference) {
        for (const g of requiredGuardrails) {
          if (g.nonInferiorityStatus === 'HARM') {
            harmDetails.push(`${g.label} 确认恶化（Δ=${(g.diff * 100).toFixed(2)}pp）`);
          }
        }
      }

      if (harmDetails.length > 0) {
        decisionState = 'HARM';
        decisionReason = `必要保护项确认不可接受恶化：${harmDetails.join('；')}`;
        publicDecisionReason = '必要保护项确认不可接受恶化';
      } else {
        const inconclusiveReasons = [];
        const publicInconclusiveReasons = [];
        if (identityStatus !== 'VALIDATED') {
          inconclusiveReasons.push(`identityStatus=${identityStatus}（独立阻断放量与统计止损）`);
          publicInconclusiveReasons.push(`identityStatus=${identityStatus}（独立阻断放量与统计止损）`);
        }
        if (gate0Status !== 'PASS') {
          inconclusiveReasons.push(`gate0=${gate0Status}（${gatePendingReasons.join('；')}）`);
          publicInconclusiveReasons.push(`gate0=${gate0Status}（${publicGatePendingReasons.join('；')}）`);
        }
        if (maturedC < targetPerArm || maturedV < targetPerArm) {
          inconclusiveReasons.push(`成熟样本未达锁定目标（${maturedC}/${maturedV} < ${targetPerArm}）`);
          publicInconclusiveReasons.push('成熟样本未达锁定目标');
        }
        if (elapsedHours < spec.minDurationHours) {
          inconclusiveReasons.push(
            `运行时长不足最短整周要求（${elapsedHours.toFixed(1)}h < ${spec.minDurationHours}h）`,
          );
          publicInconclusiveReasons.push('运行时长不足最短整周要求');
        }
        const inconclusiveGuardrails = requiredGuardrails.filter(
          (g) => g.nonInferiorityStatus !== 'PASS',
        );
        if (inconclusiveGuardrails.length > 0) {
          inconclusiveReasons.push(
            `必要保护项证据不足未通过非劣检验：${inconclusiveGuardrails.map((g) => g.label).join('、')}`,
          );
          publicInconclusiveReasons.push(
            `必要保护项证据不足未通过非劣检验：${inconclusiveGuardrails.map((g) => g.label).join('、')}`,
          );
        }

        if (inconclusiveReasons.length > 0) {
          decisionState = 'INCONCLUSIVE';
          decisionReason = inconclusiveReasons.join('；');
          publicDecisionReason = publicInconclusiveReasons.join('；');
        } else {
          const minLift = Number(spec.primary.minimumBusinessLift ?? 0);
          if (primaryCum.ci95[0] <= 0 || primaryCum.diff < minLift) {
            decisionState = 'NO_LIFT';
            decisionReason =
              primaryCum.ci95[0] <= 0
                ? `主指标未达统计显著（95% CI 下限 ${(primaryCum.ci95[0] * 100).toFixed(2)}pp <= 0），正式结案`
                : `主指标点估计 ${(primaryCum.diff * 100).toFixed(2)}pp 低于最小业务收益 ${(minLift * 100).toFixed(2)}pp，正式结案`;
            publicDecisionReason = '主指标未达显著或最小业务收益门槛，正式结案';
          } else if (manualReviewPassed && manualSlicesComplete) {
            decisionState = 'READY_TO_SHIP';
            decisionReason = '全部统计门禁、身份验收、保护项非劣检验与三维度人工复核均已通过';
            publicDecisionReason = decisionReason;
          } else {
            decisionState = 'PENDING_MANUAL_REVIEW';
            decisionReason = '全部统计门禁通过，统计快照已冻结，待完成人工回归与三维度切片复核';
            publicDecisionReason = decisionReason;
          }
        }
      }
    }
  } else {
    if (gate0Status === 'GATE_FAIL') {
      decisionState = 'GATE_FAIL';
      decisionReason = gateFailReasons.join('；');
      publicDecisionReason = publicGateFailReasons.join('；');
    } else if (gate0Status === 'GATE_PENDING') {
      decisionState = 'GATE_PENDING';
      decisionReason = gatePendingReasons.join('；');
      publicDecisionReason = publicGatePendingReasons.join('；');
    } else if (
      spec.interimKillCalibrated === true &&
      isInterimCheckpointEligible &&
      identityStatus === 'VALIDATED' &&
      gate0Status === 'PASS'
    ) {
      const mGuardrails = Math.max(1, requiredGuardrails.length);
      const cumAlpha = obrienFlemingCumulativeAlpha(checkpointFraction, 0.01);
      const prevAlpha =
        previousCheckpointFraction != null
          ? obrienFlemingCumulativeAlpha(previousCheckpointFraction, 0.01)
          : 0;
      const incrementalAlpha = Math.max(0, cumAlpha - prevAlpha) / mGuardrails;
      for (const g of requiredGuardrails) {
        if (g.nonInferiorityStatus === 'HARM' && g.harmPValue < incrementalAlpha) {
          harmDetails.push(
            `${g.label} 在 ${Math.round(checkpointFraction * 100)}% 节点突破校准增量止损线（p=${g.harmPValue.toExponential(2)} < ${incrementalAlpha.toExponential(2)}）`,
          );
        }
      }
      if (harmDetails.length > 0) {
        decisionState = 'CHECKPOINT_HARM_ALERT';
        decisionReason = harmDetails.join('；');
        publicDecisionReason = '预注册中期止损节点检出保护项显著恶化';
      } else {
        decisionState = 'COLLECTING';
        decisionReason = `已完成 ${Math.round(checkpointFraction * 100)}% 稀疏止损检查，未见显著恶化，继续收集`;
        publicDecisionReason = decisionReason;
      }
    } else {
      decisionState = 'COLLECTING';
      decisionReason =
        identityStatus !== 'VALIDATED'
          ? `样本收集中（identityStatus=${identityStatus}，独立阻断统计止损与放量）`
          : spec.interimKillCalibrated !== true
            ? '样本收集中（中期统计止损未启用校准节点，仅保留工程事故止损与终局评估）'
            : '样本收集中，持续监控 Gate 0 与方向读数';
      publicDecisionReason = decisionReason;
    }
  }

  // P0-10 / P0-R2-07：非终局状态下仅在命中合法预注册中期节点且完成校准时允许统计止损；
  // checkpointFraction 为 null 或非法值（如 0.33）时严格为 false
  const blockedKillStates = new Set([
    'INVALID',
    'BACKFILL_PENDING',
    'GATE_FAIL',
    'GATE_PENDING',
    'EXPLORATORY_ONLY',
    'INCIDENT_ALERT',
  ]);
  const canStatisticalKill =
    isConfirmatory &&
    spec.decisionEnabled === true &&
    spec.interimKillCalibrated === true &&
    (isFinalEndpoint || isInterimCheckpointEligible) &&
    preReg.valid &&
    identityStatus === 'VALIDATED' &&
    gate0Status === 'PASS' &&
    dataIntegrityOk &&
    !backfillPending &&
    !incidentTriggered &&
    !blockedKillStates.has(decisionState);

  const promoIntegrityDiagnostics = {
    totalPromoClicksInControl,
    totalPromoClicksInVariant,
    orphanPromoClickCount,
    orphanAfterViewClicksByArm,
    fastClicksWithoutViewByArm,
    unknownAfterViewClicksWithoutViewByArm,
    labeledViewsWithoutEnterByArm,
    labeledClicksWithoutEnterByArm,
    crossArmExcludedViewsByArm,
    crossArmExcludedClicksByArm,
    invalidScenarioGroupEnterCount,
    missingScenarioGroupEnterCount,
    invalidScenarioExcludedViews,
    invalidScenarioExcludedClicks,
    preEnterLabeledViewsByArm,
    preEnterLabeledClicksByArm,
    outOfWindowLabeledViewsByArm,
    outOfWindowLabeledClicksByArm,
    wrongArmViewsByArm,
    wrongArmClicksByArm,
    unlabeledCleanViewsWithoutEnter,
    unlabeledCleanClicksWithoutEnter,
    malformedLabelCleanViewsWithoutEnter,
    malformedLabelCleanClicksWithoutEnter,
    unlabeledCleanInWindowViewsByArm,
    unlabeledCleanInWindowClicksByArm,
    cleanScenarioViewAttachment,
    cleanScenarioClickAttachment,
  };

  return {
    id: spec.id,
    name: spec.name,
    experimentKey: spec.experimentKey,
    runId: spec.runId,
    runType: spec.runType,
    ...(spec.triggerMode ? { triggerMode: spec.triggerMode } : {}),
    cohortScope: spec.cohortScope,
    identityStatus,
    proxyBadge: identityStatus !== 'VALIDATED' ? '匿名访客代理估计（Proxy Estimate）' : null,
    preRegistration: preReg,
    canShip: decisionState === 'READY_TO_SHIP',
    canStatisticalKill,
    elapsedHours,
    sample: {
      cumulativeAll: { control: cumAllCohort.control.size, variant: cumAllCohort.variant.size },
      cumulativeMatured: { control: maturedC, variant: maturedV, targetPerArm },
      newlyMatured: { control: newlyMaturedCohort.control.size, variant: newlyMaturedCohort.variant.size },
      immatureTail: { control: immatureCohort.control.size, variant: immatureCohort.variant.size },
      instant3h: { control: instantCohort.control.size, variant: instantCohort.variant.size },
    },
    gate0: {
      status: gate0Status,
      runtimeConfigVerificationStatus,
      runtimeConfigVerified,
      srm,
      dataIntegrityOk,
      backfillPending,
      failReasons: gateFailReasons,
      pendingReasons: gatePendingReasons,
      publicFailReasons: publicGateFailReasons,
      publicPendingReasons: publicGatePendingReasons,
      attachmentByEvent,
      promoIntegrityDiagnostics,
      promoDiagnostics: promoIntegrityDiagnostics,
      batchContamination: {
        legacyBatchEnterCount,
        legacyBatchResultCount,
        conflictBatchResultCount,
        missingBatchResultCount,
        decisionMetricMissingCount,
      },
      identityDiagnostics: {
        totalCleanSessions: cleanSessions.size,
        crossArmCount,
        crossArmRate,
        crossExperimentCount,
        crossExperimentRate,
        repeatEnterSessions,
        repeatEnterEvents,
        repeatEnterRate: cleanSessions.size > 0 ? repeatEnterSessions / cleanSessions.size : 0,
        enterWithoutFollowupCount,
        enterWithoutFollowupRate:
          cleanSessions.size > 0 ? enterWithoutFollowupCount / cleanSessions.size : 0,
        targetPageResultSessions: targetPageResultSessions.size,
        resultWithoutEnterSessions,
        resultWithoutEnterRate:
          targetPageResultSessions.size > 0
            ? resultWithoutEnterSessions / targetPageResultSessions.size
            : 0,
        targetEventToEnterProxyRatio:
          targetPageResultSessions.size > 0 ? cleanSessions.size / targetPageResultSessions.size : null,
      },
    },
    fastSignals,
    primary: primaryCum,
    primaryNewlyMatured,
    secondary,
    guardrails,
    diagnostics,
    manualGates: spec.manualGates ?? [],
    decisionState,
    decisionReason,
    publicDecisionReason,
  };
}

function isSmallCellCount(val, threshold = SMALL_CELL_THRESHOLD) {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 && val < threshold;
}

function redactCount(val, threshold = SMALL_CELL_THRESHOLD) {
  return isSmallCellCount(val, threshold) ? `<${threshold}` : val;
}

function redactHitsWithComplementary(hits, total, threshold = SMALL_CELL_THRESHOLD) {
  if (isSmallCellCount(hits, threshold)) return `<${threshold}`;
  if (
    typeof hits === 'number' &&
    typeof total === 'number' &&
    total >= threshold &&
    isSmallCellCount(total - hits, threshold)
  ) {
    // 互补小样本（如 99/100）同样抑制为 >95，防止反推出只有 1 条未命中（回应 P0-R2-11）
    return `>${total - threshold}`;
  }
  return hits;
}

function isSmallCellMetric(m, threshold = SMALL_CELL_THRESHOLD) {
  if (!m || !m.control || !m.variant) return false;
  const cH = m.control.hits;
  const cT = m.control.total;
  const vH = m.variant.hits;
  const vT = m.variant.total;
  if (isSmallCellCount(cT, threshold) || isSmallCellCount(vT, threshold)) return true;
  if (isSmallCellCount(cH, threshold) || isSmallCellCount(vH, threshold)) return true;
  if (cT > 0 && isSmallCellCount(cT - cH, threshold)) return true;
  if (vT > 0 && isSmallCellCount(vT - vH, threshold)) return true;
  return false;
}

function redactMetricForPublicReport(
  m,
  threshold = SMALL_CELL_THRESHOLD,
  { forceSuppressDenom = false } = {},
) {
  if (!m) return m;
  const safeRejected = redactCount(m.rejectedBatchMismatch, threshold);
  if (!forceSuppressDenom && !isSmallCellMetric(m, threshold)) {
    return {
      id: m.id,
      label: m.label,
      direction: m.direction,
      decisionRole: m.decisionRole,
      nonInferiorityMargin: m.nonInferiorityMargin,
      minimumBusinessLift: m.minimumBusinessLift,
      rejectedBatchMismatch: safeRejected,
      suppressed: false,
      control: { hits: m.control.hits, total: m.control.total, rate: m.control.rate },
      variant: { hits: m.variant.hits, total: m.variant.total, rate: m.variant.rate },
      diff: m.diff,
      relLift: m.relLift,
      ci95: m.ci95,
      oneSided95Lower: m.oneSided95Lower,
      oneSided95Upper: m.oneSided95Upper,
      pValue: m.pValue,
      harmPValue: m.harmPValue,
      nonInferiorityStatus: m.nonInferiorityStatus,
    };
  }
  const totalPair = redactPairedArmCounts(m.control.total, m.variant.total, threshold);
  const suppressTotal = forceSuppressDenom || totalPair.anySmall;
  return {
    id: m.id,
    label: m.label,
    direction: m.direction,
    decisionRole: m.decisionRole,
    nonInferiorityMargin: m.nonInferiorityMargin,
    minimumBusinessLift: m.minimumBusinessLift,
    rejectedBatchMismatch: safeRejected,
    suppressed: true,
    suppressionReason: `SMALL_CELL_<${threshold}`,
    control: {
      hits: suppressTotal
        ? (isSmallCellCount(m.control.hits, threshold) ? `<${threshold}` : '已抑制')
        : redactHitsWithComplementary(m.control.hits, m.control.total, threshold),
      total: forceSuppressDenom
        ? (isSmallCellCount(m.control.total, threshold) ? `<${threshold}` : '已抑制')
        : totalPair.control,
      rate: null,
    },
    variant: {
      hits: suppressTotal
        ? (isSmallCellCount(m.variant.hits, threshold) ? `<${threshold}` : '已抑制')
        : redactHitsWithComplementary(m.variant.hits, m.variant.total, threshold),
      total: forceSuppressDenom
        ? (isSmallCellCount(m.variant.total, threshold) ? `<${threshold}` : '已抑制')
        : totalPair.variant,
      rate: null,
    },
    diff: null,
    relLift: null,
    ci95: null,
    oneSided95Lower: null,
    oneSided95Upper: null,
    pValue: null,
    harmPValue: null,
    nonInferiorityStatus: m.nonInferiorityStatus,
  };
}

/** 关联单元格二次抑制（回应 P0-R2-11：若任一臂为 <5 小样本，同步隐藏 total 以防通过 total - otherArm 相减还原） */
function redactPairedArmCounts(controlN, variantN, threshold = SMALL_CELL_THRESHOLD) {
  const cSmall = isSmallCellCount(controlN, threshold);
  const vSmall = isSmallCellCount(variantN, threshold);
  const total = controlN + variantN;
  const tSmall = isSmallCellCount(total, threshold);
  const anySmall = cSmall || vSmall || tSmall;
  return {
    anySmall,
    control: anySmall ? (cSmall ? `<${threshold}` : '已抑制') : controlN,
    variant: anySmall ? (vSmall ? `<${threshold}` : '已抑制') : variantN,
    total: anySmall ? (tSmall ? `<${threshold}` : '已抑制') : total,
  };
}

function redactArmPairObject(pair, threshold = SMALL_CELL_THRESHOLD) {
  const c = typeof pair?.control === 'number' && Number.isFinite(pair.control) ? pair.control : 0;
  const v = typeof pair?.variant === 'number' && Number.isFinite(pair.variant) ? pair.variant : 0;
  const redacted = redactPairedArmCounts(c, v, threshold);
  return {
    control: redacted.control,
    variant: redacted.variant,
    total: redacted.total,
  };
}

function redactCleanAttachmentForPublic(att, threshold = SMALL_CELL_THRESHOLD) {
  const cElig = att?.control?.eligible ?? 0;
  const cMat = att?.control?.matched ?? 0;
  const vElig = att?.variant?.eligible ?? 0;
  const vMat = att?.variant?.matched ?? 0;
  const totElig = cElig + vElig;
  const totMat = cMat + vMat;
  const small =
    isSmallCellCount(totElig, threshold) ||
    isSmallCellCount(totMat, threshold) ||
    (totElig > 0 && isSmallCellCount(totElig - totMat, threshold)) ||
    isSmallCellCount(cElig, threshold) ||
    isSmallCellCount(vElig, threshold) ||
    isSmallCellCount(cMat, threshold) ||
    isSmallCellCount(vMat, threshold) ||
    (cElig > 0 && isSmallCellCount(cElig - cMat, threshold)) ||
    (vElig > 0 && isSmallCellCount(vElig - vMat, threshold));
  if (!small) {
    return {
      suppressed: false,
      control: { eligible: cElig, matched: cMat, rate: cElig > 0 ? cMat / cElig : null },
      variant: { eligible: vElig, matched: vMat, rate: vElig > 0 ? vMat / vElig : null },
    };
  }
  const eligPairSmall = isSmallCellCount(cElig, threshold) || isSmallCellCount(vElig, threshold);
  return {
    suppressed: true,
    control: {
      eligible: eligPairSmall ? (isSmallCellCount(cElig, threshold) ? `<${threshold}` : '已抑制') : cElig,
      matched: eligPairSmall
        ? (isSmallCellCount(cMat, threshold) ? `<${threshold}` : '已抑制')
        : redactHitsWithComplementary(cMat, cElig, threshold),
      rate: null,
    },
    variant: {
      eligible: eligPairSmall ? (isSmallCellCount(vElig, threshold) ? `<${threshold}` : '已抑制') : vElig,
      matched: eligPairSmall
        ? (isSmallCellCount(vMat, threshold) ? `<${threshold}` : '已抑制')
        : redactHitsWithComplementary(vMat, vElig, threshold),
      rate: null,
    },
  };
}

function redactPromoIntegrityDiagnostics(diag, threshold = SMALL_CELL_THRESHOLD) {
  if (!diag || typeof diag !== 'object') return null;
  const orphanPair = redactArmPairObject(diag.orphanAfterViewClicksByArm, threshold);
  // R3 P1-2：跨表互补抑制——若全场景窗内匹配点击减去高分场景匹配点击出现 <5 小差值（如 41 - 40 = 1），
  // 同步抑制 inWindowMatchedClicks，防止外部通过两表相减反推出问题层单条点击
  const totC = diag.totalPromoClicksInControl ?? 0;
  const totV = diag.totalPromoClicksInVariant ?? 0;
  const cleanMatC = diag.cleanScenarioClickAttachment?.control?.matched ?? 0;
  const cleanMatV = diag.cleanScenarioClickAttachment?.variant?.matched ?? 0;
  const diffC = Math.max(0, totC - cleanMatC);
  const diffV = Math.max(0, totV - cleanMatV);
  const crossTableSmallDiff =
    isSmallCellCount(diffC, threshold) ||
    isSmallCellCount(diffV, threshold) ||
    isSmallCellCount(diffC + diffV, threshold);
  const rawMatchedClicksPair = redactArmPairObject({ control: totC, variant: totV }, threshold);
  const inWindowMatchedClicks = crossTableSmallDiff
    ? {
        control: isSmallCellCount(totC, threshold) ? `<${threshold}` : '已抑制',
        variant: isSmallCellCount(totV, threshold) ? `<${threshold}` : '已抑制',
        total: isSmallCellCount(totC + totV, threshold) ? `<${threshold}` : '已抑制',
      }
    : rawMatchedClicksPair;

  return {
    inWindowMatchedClicks,
    orphanAfterViewClicks: orphanPair,
    orphanPromoClickCount: orphanPair.total,
    fastClicksWithoutView: redactArmPairObject(diag.fastClicksWithoutViewByArm, threshold),
    unknownAfterViewClicksWithoutView: redactArmPairObject(
      diag.unknownAfterViewClicksWithoutViewByArm,
      threshold,
    ),
    labeledViewsWithoutEnter: redactArmPairObject(diag.labeledViewsWithoutEnterByArm, threshold),
    labeledClicksWithoutEnter: redactArmPairObject(diag.labeledClicksWithoutEnterByArm, threshold),
    crossArmExcludedViews: redactArmPairObject(diag.crossArmExcludedViewsByArm, threshold),
    crossArmExcludedClicks: redactArmPairObject(diag.crossArmExcludedClicksByArm, threshold),
    invalidScenarioGroupEnterCount: redactCount(diag.invalidScenarioGroupEnterCount ?? 0, threshold),
    missingScenarioGroupEnterCount: redactCount(diag.missingScenarioGroupEnterCount ?? 0, threshold),
    invalidScenarioExcludedViews: redactCount(diag.invalidScenarioExcludedViews ?? 0, threshold),
    invalidScenarioExcludedClicks: redactCount(diag.invalidScenarioExcludedClicks ?? 0, threshold),
    preEnterLabeledViews: redactArmPairObject(diag.preEnterLabeledViewsByArm, threshold),
    preEnterLabeledClicks: redactArmPairObject(diag.preEnterLabeledClicksByArm, threshold),
    outOfWindowLabeledViews: redactArmPairObject(diag.outOfWindowLabeledViewsByArm, threshold),
    outOfWindowLabeledClicks: redactArmPairObject(diag.outOfWindowLabeledClicksByArm, threshold),
    wrongArmViews: redactArmPairObject(diag.wrongArmViewsByArm, threshold),
    wrongArmClicks: redactArmPairObject(diag.wrongArmClicksByArm, threshold),
    unlabeledCleanViewsWithoutEnter: redactCount(diag.unlabeledCleanViewsWithoutEnter ?? 0, threshold),
    unlabeledCleanClicksWithoutEnter: redactCount(diag.unlabeledCleanClicksWithoutEnter ?? 0, threshold),
    malformedLabelCleanViewsWithoutEnter: redactCount(
      diag.malformedLabelCleanViewsWithoutEnter ?? 0,
      threshold,
    ),
    malformedLabelCleanClicksWithoutEnter: redactCount(
      diag.malformedLabelCleanClicksWithoutEnter ?? 0,
      threshold,
    ),
    unlabeledCleanInWindowViews: redactArmPairObject(diag.unlabeledCleanInWindowViewsByArm, threshold),
    unlabeledCleanInWindowClicks: redactArmPairObject(diag.unlabeledCleanInWindowClicksByArm, threshold),
    cleanScenarioViewAttachment: redactCleanAttachmentForPublic(diag.cleanScenarioViewAttachment, threshold),
    cleanScenarioClickAttachment: redactCleanAttachmentForPublic(diag.cleanScenarioClickAttachment, threshold),
  };
}

/**
 * 构建外部可读的严格白名单脱敏聚合报告（回应 P0-13 & P0-R2-11 & r004 P0-4）：
 * - 绝不使用对象展开复制原始诊断字段
 * - 全部小样本正向/互补计数（含分臂附着率 99/100）、关联单元格二次抑制（防 11-10=1 相减还原）、
 *   SRM 派生值、身份诊断计数/比率、batchContamination、rejectedBatchMismatch、preRegistration 与自然语言说明均零泄露
 */
function sanitizeCohortRetentionExperimentForPublic(exp, threshold = SMALL_CELL_THRESHOLD) {
  const enrolledC = exp.sample?.cumulativeEnrolled?.control ?? 0;
  const enrolledV = exp.sample?.cumulativeEnrolled?.variant ?? 0;
  const maturedC = exp.sample?.cumulativeMatured?.control ?? 0;
  const maturedV = exp.sample?.cumulativeMatured?.variant ?? 0;
  const immatureC = Math.max(0, enrolledC - maturedC);
  const immatureV = Math.max(0, enrolledV - maturedV);

  const enrolledPair = redactPairedArmCounts(enrolledC, enrolledV, threshold);
  const maturedPair = redactPairedArmCounts(maturedC, maturedV, threshold);
  const immaturePair = redactPairedArmCounts(immatureC, immatureV, threshold);
  const srmPair = redactPairedArmCounts(
    exp.gate0?.srm?.controlN ?? enrolledC,
    exp.gate0?.srm?.variantN ?? enrolledV,
    threshold,
  );
  const forceSuppressDenom = immaturePair.anySmall || enrolledPair.anySmall;
  const suppressSrmAndDerived =
    srmPair.anySmall || immaturePair.anySmall || enrolledPair.anySmall || maturedPair.anySmall;

  const primaryPublic = exp.primary
    ? redactMetricForPublicReport(exp.primary, threshold, { forceSuppressDenom })
    : null;
  const guardrailsPublic = (exp.guardrails ?? []).map((g) => {
    if (g.measurable === false) {
      return {
        id: g.id,
        label: g.label ?? g.id,
        direction: g.direction,
        decisionRole: 'required_guardrail',
        nonInferiorityMargin: g.nonInferiorityMargin ?? g.margin ?? null,
        measurable: false,
        suppressed: true,
        suppressionReason: g.status ?? 'UNMEASURABLE',
        nonInferiorityStatus: g.status ?? 'UNMEASURABLE',
        control: { hits: '未知', total: '未知', rate: null },
        variant: { hits: '未知', total: '未知', rate: null },
        diff: null,
        ci95: null,
        oneSided95Lower: null,
        oneSided95Upper: null,
        pValue: null,
      };
    }
    return {
      ...redactMetricForPublicReport(g, threshold, { forceSuppressDenom }),
      measurable: true,
    };
  });

  // 诊断计数脱敏（闭环 R8 P1 + P2：跨字段联动抑制，禁止由 attempted - expired - unexplained 反推被抑制小计；缺失不回填 0）
  const rawDiag = exp.cohortRetention?.diagnosticsSummary ?? null;
  const rawGuardrailById = new Map((exp.guardrails ?? []).map((g) => [g?.id, g]));

  const isArmDiagSensitive = (businessCount, businessTotal, a, e, u, forceSuppressArm = false) => {
    if (suppressSrmAndDerived || forceSuppressArm) return true;
    if (Number.isFinite(businessCount) && isSmallCellCount(businessCount, threshold)) return true;
    if (
      Number.isFinite(businessTotal) &&
      businessTotal > 0 &&
      Number.isFinite(businessCount) &&
      isSmallCellCount(Math.max(0, businessTotal - businessCount), threshold)
    ) {
      return true;
    }
    if (Number.isFinite(a) && isSmallCellCount(a, threshold)) return true;
    if (Number.isFinite(e) && isSmallCellCount(e, threshold)) return true;
    if (Number.isFinite(u) && isSmallCellCount(u, threshold)) return true;
    if (Number.isFinite(a) && a > 0 && Number.isFinite(e) && isSmallCellCount(Math.max(0, a - e), threshold)) {
      return true;
    }
    if (Number.isFinite(a) && a > 0 && Number.isFinite(u) && isSmallCellCount(Math.max(0, a - u), threshold)) {
      return true;
    }
    if (
      Number.isFinite(a) &&
      a > 0 &&
      Number.isFinite(e) &&
      Number.isFinite(u) &&
      isSmallCellCount(Math.max(0, a - e - u), threshold)
    ) {
      return true;
    }
    return false;
  };

  const redactSubDiag = (sub, ctx = {}) => {
    if (!sub) return { status: 'MISSING' };
    const cA = Number.isFinite(sub.controlAttempted) ? sub.controlAttempted : null;
    const vA = Number.isFinite(sub.variantAttempted) ? sub.variantAttempted : null;
    const cE = Number.isFinite(sub.controlExpiredUnknown) ? sub.controlExpiredUnknown : null;
    const vE = Number.isFinite(sub.variantExpiredUnknown) ? sub.variantExpiredUnknown : null;
    const cU = Number.isFinite(sub.controlUnexplainedDrop) ? sub.controlUnexplainedDrop : null;
    const vU = Number.isFinite(sub.variantUnexplainedDrop) ? sub.variantUnexplainedDrop : null;

    const cSensitive = isArmDiagSensitive(
      ctx.businessC,
      ctx.businessTotalC ?? null,
      cA,
      cE,
      cU,
      ctx.forceSuppressControl,
    );
    const vSensitive = isArmDiagSensitive(
      ctx.businessV,
      ctx.businessTotalV ?? null,
      vA,
      vE,
      vU,
      ctx.forceSuppressVariant,
    );

    return {
      status: sub.status ?? 'UNKNOWN',
      controlAttempted: cA === null ? null : cSensitive ? '已抑制' : redactCount(cA, threshold),
      variantAttempted: vA === null ? null : vSensitive ? '已抑制' : redactCount(vA, threshold),
      controlExpiredUnknown:
        cE === null ? null : cSensitive ? '已抑制' : redactHitsWithComplementary(cE, cA ?? 0, threshold),
      variantExpiredUnknown:
        vE === null ? null : vSensitive ? '已抑制' : redactHitsWithComplementary(vE, vA ?? 0, threshold),
      controlUnexplainedDrop:
        cU === null ? null : cSensitive ? '已抑制' : redactHitsWithComplementary(cU, cA ?? 0, threshold),
      variantUnexplainedDrop:
        vU === null ? null : vSensitive ? '已抑制' : redactHitsWithComplementary(vU, vA ?? 0, threshold),
      controlExpiredRate: cSensitive ? null : (sub.controlExpiredRate ?? null),
      variantExpiredRate: vSensitive ? null : (sub.variantExpiredRate ?? null),
      __cSensitive: cSensitive,
      __vSensitive: vSensitive,
    };
  };

  const stripInternalDiagFlags = (d) => {
    if (!d) return d;
    const { __cSensitive, __vSensitive, ...clean } = d;
    return clean;
  };

  const NORMAL_DIAG_STATUSES = new Set(['OK', 'NO_EVENTS', 'NOT_YET_MATURE', 'VERIFIED_ZERO']);
  let anyGuardrailControlSensitive = false;
  let anyGuardrailVariantSensitive = false;
  for (const g of exp.guardrails ?? []) {
    if (!g || g.measurable === false) continue;
    const cHits = g.control?.hits;
    const cTotal = g.control?.total;
    const vHits = g.variant?.hits;
    const vTotal = g.variant?.total;
    if (
      (Number.isFinite(cHits) && isSmallCellCount(cHits, threshold)) ||
      (Number.isFinite(cTotal) &&
        cTotal > 0 &&
        Number.isFinite(cHits) &&
        isSmallCellCount(Math.max(0, cTotal - cHits), threshold))
    ) {
      anyGuardrailControlSensitive = true;
    }
    if (
      (Number.isFinite(vHits) && isSmallCellCount(vHits, threshold)) ||
      (Number.isFinite(vTotal) &&
        vTotal > 0 &&
        Number.isFinite(vHits) &&
        isSmallCellCount(Math.max(0, vTotal - vHits), threshold))
    ) {
      anyGuardrailVariantSensitive = true;
    }
  }
  const flaggedGuardrailDiags = [];

  for (const [id, sub] of Object.entries(rawDiag?.guardrail?.byGuardrailId ?? {})) {
    const g = rawGuardrailById.get(id);
    const businessC = g?.control?.hits ?? null;
    const businessTotalC = g?.control?.total ?? null;
    const businessV = g?.variant?.hits ?? null;
    const businessTotalV = g?.variant?.total ?? null;
    const redactedItem = redactSubDiag(sub, { businessC, businessTotalC, businessV, businessTotalV });
    if (redactedItem.__cSensitive) anyGuardrailControlSensitive = true;
    if (redactedItem.__vSensitive) anyGuardrailVariantSensitive = true;
    if (sub && !NORMAL_DIAG_STATUSES.has(sub.status)) {
      flaggedGuardrailDiags.push({ id, ...stripInternalDiagFlags(redactedItem) });
    }
  }

  const enrollBusinessC = exp.sample?.cumulativeEnrolled?.control ?? null;
  const enrollBusinessV = exp.sample?.cumulativeEnrolled?.variant ?? null;
  const revisitBusinessC = exp.primary?.control?.hits ?? null;
  const revisitTotalC = exp.primary?.control?.total ?? null;
  const revisitBusinessV = exp.primary?.variant?.hits ?? null;
  const revisitTotalV = exp.primary?.variant?.total ?? null;
  const totalGuardrailBusinessC = (exp.guardrails ?? []).reduce(
    (s, g) => s + (Number.isFinite(g?.control?.hits) ? g.control.hits : 0),
    0,
  );
  const totalGuardrailBusinessV = (exp.guardrails ?? []).reduce(
    (s, g) => s + (Number.isFinite(g?.variant?.hits) ? g.variant.hits : 0),
    0,
  );

  const enrollPublic = rawDiag
    ? stripInternalDiagFlags(
        redactSubDiag(rawDiag.enroll ?? rawDiag, {
          businessC: enrollBusinessC,
          businessV: enrollBusinessV,
        }),
      )
    : { status: 'MISSING' };
  const revisitPublic = rawDiag
    ? stripInternalDiagFlags(
        redactSubDiag(rawDiag.revisit, {
          businessC: revisitBusinessC,
          businessTotalC: revisitTotalC,
          businessV: revisitBusinessV,
          businessTotalV: revisitTotalV,
        }),
      )
    : { status: 'MISSING' };
  const guardrailPublicBase = rawDiag
    ? stripInternalDiagFlags(
        redactSubDiag(rawDiag.guardrail, {
          businessC: totalGuardrailBusinessC,
          businessV: totalGuardrailBusinessV,
          forceSuppressControl: anyGuardrailControlSensitive,
          forceSuppressVariant: anyGuardrailVariantSensitive,
        }),
      )
    : { status: 'MISSING' };

  const diagPublic = rawDiag
    ? {
        available: Boolean(rawDiag.available),
        source: rawDiag.source ?? 'none',
        controlAttempted: enrollPublic.controlAttempted ?? null,
        variantAttempted: enrollPublic.variantAttempted ?? null,
        controlExpiredUnknown: enrollPublic.controlExpiredUnknown ?? null,
        variantExpiredUnknown: enrollPublic.variantExpiredUnknown ?? null,
        controlExpiredRate: enrollPublic.controlExpiredRate ?? null,
        variantExpiredRate: enrollPublic.variantExpiredRate ?? null,
        byEventType: {
          enroll: enrollPublic,
          revisit: revisitPublic,
          guardrail: {
            ...guardrailPublicBase,
            ...(flaggedGuardrailDiags.length > 0 ? { flaggedGuardrails: flaggedGuardrailDiags } : {}),
          },
        },
      }
    : { available: false, source: 'none', byEventType: { enroll: { status: 'MISSING' }, revisit: { status: 'MISSING' }, guardrail: { status: 'MISSING' } } };

  const rt = exp.realtimeSafety ?? {
    status: 'UNKNOWN_NO_3H_DATA',
    triggered: false,
    reasons: [],
    metrics: {},
  };
  const rtMetricsPublic = {};
  for (const [k, v] of Object.entries(rt.metrics ?? {})) {
    if (!v || v.status === 'unknown') {
      rtMetricsPublic[k] = { status: 'unknown' };
    } else if (v.control && v.variant) {
      rtMetricsPublic[k] = {
        status: v.status ?? 'observed',
        ...redactMetricForPublicReport(
          {
            id: k,
            label: v.label ?? k,
            direction: v.direction ?? 'lower_is_better',
            decisionRole: 'realtime_safety',
            nonInferiorityMargin: v.margin ?? null,
            minimumBusinessLift: null,
            rejectedBatchMismatch: 0,
            control: v.control,
            variant: v.variant,
            diff: v.diff ?? null,
            relLift: null,
            ci95: v.ci95 ?? null,
            oneSided95Lower: v.oneSided95Lower ?? null,
            oneSided95Upper: v.oneSided95Upper ?? null,
            pValue: v.pValue ?? null,
            harmPValue: null,
            nonInferiorityStatus: v.triggered ? 'INCIDENT' : 'OK',
          },
          threshold,
        ),
      };
    } else if (v.variant) {
      const small =
        isSmallCellCount(v.variant.total, threshold) ||
        isSmallCellCount(v.variant.hits, threshold) ||
        (v.variant.total > 0 && isSmallCellCount(v.variant.total - v.variant.hits, threshold));
      rtMetricsPublic[k] = {
        status: v.status ?? 'observed',
        suppressed: small,
        variant: small
          ? {
              hits: isSmallCellCount(v.variant.hits, threshold) ? `<${threshold}` : '已抑制',
              total: redactCount(v.variant.total, threshold),
              rate: null,
            }
          : v.variant,
        pValue: small ? null : (v.pValue ?? null),
        triggered: Boolean(v.triggered),
      };
    } else {
      rtMetricsPublic[k] = { status: 'unknown' };
    }
  }

  return {
    id: exp.id,
    name: exp.name,
    experimentKey: exp.experimentKey,
    runId: exp.runId,
    runType: exp.runType,
    metricMode: 'cohort_day_retention',
    cohortScope: exp.cohortScope ?? null,
    preRegistration: {
      valid: Boolean(exp.preRegistration?.valid),
      errorCount: Array.isArray(exp.preRegistration?.errors)
        ? exp.preRegistration.errors.length
        : 0,
    },
    canShip: false,
    allowAutoAdvance: false,
    reachedFinalFreeze: Boolean(exp.cohortRetention?.reachedFinalFreeze),
    verdict: exp.cohortRetention?.verdict ?? 'OBSERVING',
    decisionState: exp.decisionState,
    decisionReason: exp.publicDecisionReason ?? exp.decisionState,
    sample: {
      cumulativeEnrolled:
        enrolledPair.anySmall || immaturePair.anySmall
          ? {
              control: isSmallCellCount(enrolledC, threshold) ? `<${threshold}` : '已抑制',
              variant: isSmallCellCount(enrolledV, threshold) ? `<${threshold}` : '已抑制',
            }
          : { control: enrolledPair.control, variant: enrolledPair.variant },
      cumulativeMatured: {
        control: maturedPair.control,
        variant: maturedPair.variant,
        targetPerArm: exp.sample?.cumulativeMatured?.targetPerArm ?? 3780,
      },
      immatureTail: {
        control: immaturePair.control,
        variant: immaturePair.variant,
      },
    },
    gate0: {
      status: exp.gate0?.status ?? 'GATE_FAIL',
      runtimeConfigVerificationStatus:
        exp.gate0?.runtimeConfigVerificationStatus ?? 'FAILED',
      failCount: (exp.gate0?.reasons ?? []).length,
      srm: {
        controlN: suppressSrmAndDerived
          ? isSmallCellCount(exp.gate0?.srm?.controlN ?? enrolledC, threshold)
            ? `<${threshold}`
            : '已抑制'
          : srmPair.control,
        variantN: suppressSrmAndDerived
          ? isSmallCellCount(exp.gate0?.srm?.variantN ?? enrolledV, threshold)
            ? `<${threshold}`
            : '已抑制'
          : srmPair.variant,
        expectedVariantRatio: exp.gate0?.srm?.expectedVariantRatio ?? 0.5,
        pValue: suppressSrmAndDerived ? null : (exp.gate0?.srm?.pValue ?? null),
        status: exp.gate0?.srm?.status ?? 'UNKNOWN',
      },
      diagnostics: diagPublic,
      guardrailTelemetryStatus: exp.cohortRetention?.guardrailTelemetryStatus ?? 'UNKNOWN',
    },
    realtimeSafety: {
      status: rt.status,
      triggered: Boolean(rt.triggered),
      reasonCount: Array.isArray(rt.reasons) ? rt.reasons.length : 0,
      metrics: rtMetricsPublic,
    },
    primary: primaryPublic,
    guardrails: guardrailsPublic,
    manualGates: exp.manualGates ?? [],
  };
}

function dedupeEventsById(events) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const seen = new Set();
  const out = [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const id = typeof ev.eventId === 'string' && ev.eventId ? ev.eventId : '';
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    out.push(ev);
  }
  return out;
}

function isHomePromoEvent(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.urlPath === '/') return true;
  return !ev.urlPath && ev.props?.page === 'home';
}

function summarizePromoHealthSlice(views, clicks, burstClickThreshold) {
  const viewEvents = views.length;
  const clickEvents = clicks.length;
  const eventCtr = viewEvents > 0 ? clickEvents / viewEvents : null;

  const viewSessionSet = new Set();
  const freshSessionSet = new Set();
  const cachedSessionSet = new Set();
  const unknownSessionSet = new Set();
  let freshEvents = 0;
  let cachedEvents = 0;
  let unknownEvents = 0;

  for (const pv of views) {
    const sk = typeof pv.sessionKey === 'string' && pv.sessionKey ? pv.sessionKey : '';
    if (sk) viewSessionSet.add(sk);
    const rc = pv.props?.restored_cache;
    if (rc === false) {
      freshEvents += 1;
      if (sk) freshSessionSet.add(sk);
    } else if (rc === true) {
      cachedEvents += 1;
      if (sk) cachedSessionSet.add(sk);
    } else {
      unknownEvents += 1;
      if (sk) unknownSessionSet.add(sk);
    }
  }

  const clickSessionSet = new Set();
  const clicksBySession = new Map();
  for (const pc of clicks) {
    const sk = typeof pc.sessionKey === 'string' && pc.sessionKey ? pc.sessionKey : '';
    if (!sk) continue;
    clickSessionSet.add(sk);
    clicksBySession.set(sk, (clicksBySession.get(sk) ?? 0) + 1);
  }

  const viewSessions = viewSessionSet.size;
  const clickSessions = clickSessionSet.size;
  const sessionCtr = viewSessions > 0 ? clickSessions / viewSessions : null;

  let burstSessions = 0;
  let burstClickEvents = 0;
  for (const count of clicksBySession.values()) {
    if (count >= burstClickThreshold) {
      burstSessions += 1;
      burstClickEvents += count;
    }
  }
  const filteredClickEvents = Math.max(0, clickEvents - burstClickEvents);
  const filteredEventCtr = viewEvents > 0 ? filteredClickEvents / viewEvents : null;

  return {
    viewEvents,
    clickEvents,
    eventCtr,
    viewSessions,
    clickSessions,
    sessionCtr,
    restoredCacheBreakdown: {
      hasRestoredCacheField: freshEvents > 0 || cachedEvents > 0,
      fresh: {
        events: freshEvents,
        sessions: freshSessionSet.size,
        eventShare: viewEvents > 0 ? freshEvents / viewEvents : null,
      },
      cached: {
        events: cachedEvents,
        sessions: cachedSessionSet.size,
        eventShare: viewEvents > 0 ? cachedEvents / viewEvents : null,
      },
      unknown: {
        events: unknownEvents,
        sessions: unknownSessionSet.size,
        eventShare: viewEvents > 0 ? unknownEvents / viewEvents : null,
      },
    },
    burstClicks: {
      threshold: burstClickThreshold,
      burstSessions,
      burstClickEvents,
      filteredClickEvents,
      filteredEventCtr,
    },
  };
}

/**
 * 构建站内广告 CTR 健康快照（只读监控口径，独立于各实验统计表）：
 * - 全站与首页 `/` 并列统计 Session 去重 CTR（独立点击会话 / 独立曝光会话）与 Event CTR（点击事件 / 曝光事件）；
 * - 拆分 `restored_cache=false`（新鲜实时曝光）vs `restored_cache=true`（10m 缓存恢复曝光）vs 未标记（历史旧事件）；
 * - 检测窗口内单会话异常刷点（默认 `promo_click >= 4`）并计算剔除刷点后的 Event CTR 对照（绝不输出任何 sessionId/IP 明细）。
 */
export function buildPromoHealthSnapshot(eventsByName, windowRange, options = {}) {
  const startMs = Number(windowRange?.startMs);
  const endMs = Number(windowRange?.endMs);
  const burstClickThreshold =
    Number.isInteger(options.burstClickThreshold) && options.burstClickThreshold >= 2
      ? options.burstClickThreshold
      : DEFAULT_PROMO_BURST_CLICK_THRESHOLD;

  const hasValidRange = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;
  const views = hasValidRange
    ? dedupeEventsById(filterHalfOpen(eventsByName?.promo_view ?? [], startMs, endMs))
    : [];
  const clicks = hasValidRange
    ? dedupeEventsById(filterHalfOpen(eventsByName?.promo_click ?? [], startMs, endMs))
    : [];

  const homeViews = views.filter(isHomePromoEvent);
  const homeClicks = clicks.filter(isHomePromoEvent);

  return {
    windowStartMs: hasValidRange ? startMs : null,
    windowEndMs: hasValidRange ? endMs : null,
    burstClickThreshold,
    siteWide: summarizePromoHealthSlice(views, clicks, burstClickThreshold),
    home: summarizePromoHealthSlice(homeViews, homeClicks, burstClickThreshold),
  };
}

function redactPromoHealthSlice(slice, threshold, extraSuppress = {}) {
  const viewEvents = Number(slice?.viewEvents ?? 0);
  const clickEvents = Number(slice?.clickEvents ?? 0);
  const viewSessions = Number(slice?.viewSessions ?? 0);
  const clickSessions = Number(slice?.clickSessions ?? 0);

  const suppressViewEvents = Boolean(extraSuppress.viewEvents);
  const suppressClickEvents = Boolean(extraSuppress.clickEvents);
  const evSmall =
    suppressViewEvents ||
    suppressClickEvents ||
    isSmallCellCount(viewEvents, threshold) ||
    isSmallCellCount(clickEvents, threshold);
  const pubViewEvents = suppressViewEvents
    ? isSmallCellCount(viewEvents, threshold)
      ? `<${threshold}`
      : '已抑制'
    : redactCount(viewEvents, threshold);
  const pubClickEvents = suppressClickEvents
    ? isSmallCellCount(clickEvents, threshold)
      ? `<${threshold}`
      : '已抑制'
    : redactCount(clickEvents, threshold);
  const pubEventCtr = evSmall ? null : (slice?.eventCtr ?? null);

  const suppressViewSessions = Boolean(extraSuppress.viewSessions);
  const suppressClickSessions = Boolean(extraSuppress.clickSessions);
  const sessCompSmall =
    viewSessions > 0 &&
    clickSessions <= viewSessions &&
    isSmallCellCount(viewSessions - clickSessions, threshold);
  const sessSmall =
    suppressViewSessions ||
    suppressClickSessions ||
    isSmallCellCount(viewSessions, threshold) ||
    isSmallCellCount(clickSessions, threshold) ||
    sessCompSmall;
  const pubViewSessions = suppressViewSessions
    ? isSmallCellCount(viewSessions, threshold)
      ? `<${threshold}`
      : '已抑制'
    : redactCount(viewSessions, threshold);
  const pubClickSessions = suppressClickSessions
    ? isSmallCellCount(clickSessions, threshold)
      ? `<${threshold}`
      : '已抑制'
    : clickSessions <= viewSessions
      ? redactHitsWithComplementary(clickSessions, viewSessions, threshold)
      : redactCount(clickSessions, threshold);
  const pubSessionCtr = sessSmall ? null : (slice?.sessionCtr ?? null);

  const rc = slice?.restoredCacheBreakdown ?? {
    hasRestoredCacheField: false,
    fresh: { events: 0, sessions: 0, eventShare: null },
    cached: { events: 0, sessions: 0, eventShare: null },
    unknown: { events: 0, sessions: 0, eventShare: null },
  };
  const rcEvAnySmall =
    suppressViewEvents ||
    Boolean(extraSuppress.cacheEvents) ||
    isSmallCellCount(viewEvents, threshold) ||
    isSmallCellCount(rc.fresh?.events ?? 0, threshold) ||
    isSmallCellCount(rc.cached?.events ?? 0, threshold) ||
    isSmallCellCount(rc.unknown?.events ?? 0, threshold);
  const rcSessAnySmall =
    suppressViewSessions ||
    Boolean(extraSuppress.cacheSessions) ||
    isSmallCellCount(viewSessions, threshold) ||
    isSmallCellCount(rc.fresh?.sessions ?? 0, threshold) ||
    isSmallCellCount(rc.cached?.sessions ?? 0, threshold) ||
    isSmallCellCount(rc.unknown?.sessions ?? 0, threshold);
  const redactBucket = (b) => {
    const evCount = Number(b?.events ?? 0);
    const sessCount = Number(b?.sessions ?? 0);
    return {
      events: rcEvAnySmall
        ? evCount === 0
          ? 0
          : isSmallCellCount(evCount, threshold)
            ? `<${threshold}`
            : '已抑制'
        : evCount,
      sessions: rcSessAnySmall
        ? sessCount === 0
          ? 0
          : isSmallCellCount(sessCount, threshold)
            ? `<${threshold}`
            : '已抑制'
        : sessCount,
      eventShare: rcEvAnySmall ? null : (b?.eventShare ?? null),
    };
  };

  const bc = slice?.burstClicks ?? {
    threshold: DEFAULT_PROMO_BURST_CLICK_THRESHOLD,
    burstSessions: 0,
    burstClickEvents: 0,
    filteredClickEvents: clickEvents,
    filteredEventCtr: slice?.eventCtr ?? null,
  };
  const burstThreshold = Number(bc.threshold ?? DEFAULT_PROMO_BURST_CLICK_THRESHOLD);
  const burstSessions = Number(bc.burstSessions ?? 0);
  const burstClickEvents = Number(bc.burstClickEvents ?? 0);
  const filteredClickEvents = Number(bc.filteredClickEvents ?? 0);

  const pubBurstSessions = extraSuppress.burstSessions
    ? isSmallCellCount(burstSessions, threshold)
      ? `<${threshold}`
      : '已抑制'
    : redactCount(burstSessions, threshold);

  let pubBurstClickEvents;
  let pubFilteredClickEvents;
  let pubFilteredEventCtr;
  if (burstSessions === 0 && burstClickEvents === 0 && !extraSuppress.burstClicks) {
    pubBurstClickEvents = 0;
    pubFilteredClickEvents = pubClickEvents;
    pubFilteredEventCtr = pubEventCtr;
  } else {
    // 防止鸽笼反推：若 0 < burstSessions < threshold 且 burstClickEvents < 2 * burstThreshold（如阈值 4 时 4..7 次），
    // 精确点击数会唯一锁定 burstSessions === 1，故同步二次抑制点击数与剔除后 CTR
    const pigeonholeSessionReveal =
      isSmallCellCount(burstSessions, threshold) &&
      burstClickEvents > 0 &&
      burstClickEvents < burstThreshold * 2;
    const burstClicksSuppressed =
      suppressViewEvents ||
      suppressClickEvents ||
      Boolean(extraSuppress.burstClicks) ||
      isSmallCellCount(viewEvents, threshold) ||
      isSmallCellCount(clickEvents, threshold) ||
      isSmallCellCount(burstClickEvents, threshold) ||
      isSmallCellCount(filteredClickEvents, threshold) ||
      pigeonholeSessionReveal;
    if (burstClicksSuppressed) {
      pubBurstClickEvents =
        burstClickEvents === 0
          ? 0
          : isSmallCellCount(burstClickEvents, threshold)
            ? `<${threshold}`
            : '已抑制';
      pubFilteredClickEvents =
        filteredClickEvents === 0
          ? 0
          : isSmallCellCount(filteredClickEvents, threshold)
            ? `<${threshold}`
            : '已抑制';
      pubFilteredEventCtr = null;
    } else {
      pubBurstClickEvents = burstClickEvents;
      pubFilteredClickEvents = filteredClickEvents;
      pubFilteredEventCtr = bc.filteredEventCtr ?? null;
    }
  }

  return {
    viewEvents: pubViewEvents,
    clickEvents: pubClickEvents,
    eventCtr: pubEventCtr,
    viewSessions: pubViewSessions,
    clickSessions: pubClickSessions,
    sessionCtr: pubSessionCtr,
    restoredCacheBreakdown: {
      hasRestoredCacheField: Boolean(rc.hasRestoredCacheField),
      suppressed: rcEvAnySmall,
      fresh: redactBucket(rc.fresh),
      cached: redactBucket(rc.cached),
      unknown: redactBucket(rc.unknown),
    },
    burstClicks: {
      threshold: burstThreshold,
      burstSessions: pubBurstSessions,
      burstClickEvents: pubBurstClickEvents,
      filteredClickEvents: pubFilteredClickEvents,
      filteredEventCtr: pubFilteredEventCtr,
    },
  };
}

/** 公开报告严格脱敏：全站与首页 `/` 双向拦截直接 <5、互补 <5、跨切片相减（全站 - 首页 <5）与刷点鸽笼反推 */
export function redactPromoHealthSnapshotForPublic(snapshot, threshold = SMALL_CELL_THRESHOLD) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const s = snapshot.siteWide;
  const h = snapshot.home;
  if (!s || !h) return null;

  const diffSmall = (siteVal, homeVal) => {
    const sv = Number(siteVal ?? 0);
    const hv = Number(homeVal ?? 0);
    return sv >= threshold && sv >= hv && isSmallCellCount(sv - hv, threshold);
  };

  const homeExtraSuppress = {
    viewEvents: diffSmall(s.viewEvents, h.viewEvents),
    clickEvents: diffSmall(s.clickEvents, h.clickEvents),
    viewSessions: diffSmall(s.viewSessions, h.viewSessions),
    clickSessions: diffSmall(s.clickSessions, h.clickSessions),
    cacheEvents:
      diffSmall(s.restoredCacheBreakdown?.fresh?.events, h.restoredCacheBreakdown?.fresh?.events) ||
      diffSmall(s.restoredCacheBreakdown?.cached?.events, h.restoredCacheBreakdown?.cached?.events) ||
      diffSmall(s.restoredCacheBreakdown?.unknown?.events, h.restoredCacheBreakdown?.unknown?.events),
    cacheSessions:
      diffSmall(s.restoredCacheBreakdown?.fresh?.sessions, h.restoredCacheBreakdown?.fresh?.sessions) ||
      diffSmall(s.restoredCacheBreakdown?.cached?.sessions, h.restoredCacheBreakdown?.cached?.sessions) ||
      diffSmall(s.restoredCacheBreakdown?.unknown?.sessions, h.restoredCacheBreakdown?.unknown?.sessions),
    burstSessions: diffSmall(s.burstClicks?.burstSessions, h.burstClicks?.burstSessions),
    burstClicks:
      diffSmall(s.burstClicks?.burstClickEvents, h.burstClicks?.burstClickEvents) ||
      diffSmall(s.burstClicks?.filteredClickEvents, h.burstClicks?.filteredClickEvents),
  };

  return {
    windowStartMs: snapshot.windowStartMs ?? null,
    windowEndMs: snapshot.windowEndMs ?? null,
    burstClickThreshold: Number(snapshot.burstClickThreshold ?? DEFAULT_PROMO_BURST_CLICK_THRESHOLD),
    siteWide: redactPromoHealthSlice(s, threshold),
    home: redactPromoHealthSlice(h, threshold, homeExtraSuppress),
  };
}

export function buildSanitizedPublicReport(report, threshold = SMALL_CELL_THRESHOLD) {
  if (!report || typeof report !== 'object') return report;
  return {
    schemaVersion: report.schemaVersion,
    demo: Boolean(report.demo),
    ...(report.mode ? { mode: report.mode } : {}),
    runStatus: report.runStatus,
    scheduledWindowKey: report.scheduledWindowKey,
    revision: report.revision,
    scheduledRunMs: report.scheduledRunMs,
    actualRunMs: report.actualRunMs,
    windows: report.windows,
    smallCellSuppressionThreshold: threshold,
    siteStats: report.siteStats
      ? {
          visits: redactCount(report.siteStats.visits, threshold),
          visitors: redactCount(report.siteStats.visitors, threshold),
          pageviews: redactCount(report.siteStats.pageviews, threshold),
        }
      : null,
    ...(report.promoHealth
      ? { promoHealth: redactPromoHealthSnapshotForPublic(report.promoHealth, threshold) }
      : {}),
    fetchStats: report.fetchStats ?? null,
    experiments: (report.experiments ?? []).map((exp) => {
      if (exp?.metricMode === 'cohort_day_retention') {
        return sanitizeCohortRetentionExperimentForPublic(exp, threshold);
      }
      const srmPair = redactPairedArmCounts(exp.gate0.srm.controlN, exp.gate0.srm.variantN, threshold);
      const cumAllPair = redactPairedArmCounts(
        exp.sample.cumulativeAll.control,
        exp.sample.cumulativeAll.variant,
        threshold,
      );
      const cumMatPair = redactPairedArmCounts(
        exp.sample.cumulativeMatured.control,
        exp.sample.cumulativeMatured.variant,
        threshold,
      );
      const newMatPair = redactPairedArmCounts(
        exp.sample.newlyMatured.control,
        exp.sample.newlyMatured.variant,
        threshold,
      );
      const immPair = redactPairedArmCounts(
        exp.sample.immatureTail.control,
        exp.sample.immatureTail.variant,
        threshold,
      );
      const instPair = redactPairedArmCounts(
        exp.sample.instant3h.control,
        exp.sample.instant3h.variant,
        threshold,
      );
      const idDiag = exp.gate0.identityDiagnostics;
      const totalSmall = isSmallCellCount(idDiag.totalCleanSessions, threshold);
      const targetResSmall = isSmallCellCount(idDiag.targetPageResultSessions, threshold);
      const bc = exp.gate0.batchContamination;

      return {
        id: exp.id,
        name: exp.name,
        experimentKey: exp.experimentKey,
        runId: exp.runId,
        runType: exp.runType,
        ...(exp.triggerMode ? { triggerMode: exp.triggerMode } : {}),
        cohortScope: exp.cohortScope,
        identityStatus: exp.identityStatus,
        proxyBadge: exp.proxyBadge,
        preRegistration: {
          valid: Boolean(exp.preRegistration?.valid),
          errorCount: Array.isArray(exp.preRegistration?.errors)
            ? exp.preRegistration.errors.length
            : 0,
        },
        canShip: exp.canShip,
        canStatisticalKill: exp.canStatisticalKill,
        elapsedHours: exp.elapsedHours,
        sample: {
          cumulativeAll:
            cumAllPair.anySmall || immPair.anySmall
              ? {
                  control: isSmallCellCount(exp.sample.cumulativeAll.control, threshold)
                    ? `<${threshold}`
                    : '已抑制',
                  variant: isSmallCellCount(exp.sample.cumulativeAll.variant, threshold)
                    ? `<${threshold}`
                    : '已抑制',
                }
              : { control: cumAllPair.control, variant: cumAllPair.variant },
          cumulativeMatured: {
            control: cumMatPair.control,
            variant: cumMatPair.variant,
            targetPerArm: exp.sample.cumulativeMatured.targetPerArm,
          },
          newlyMatured: { control: newMatPair.control, variant: newMatPair.variant },
          immatureTail: { control: immPair.control, variant: immPair.variant },
          instant3h: { control: instPair.control, variant: instPair.variant },
        },
        gate0: {
          status: exp.gate0.status,
          runtimeConfigVerificationStatus:
            exp.gate0.runtimeConfigVerificationStatus ??
            (exp.gate0.runtimeConfigVerified ? 'VERIFIED' : 'UNVERIFIED'),
          runtimeConfigVerified:
            (exp.gate0.runtimeConfigVerificationStatus ??
              (exp.gate0.runtimeConfigVerified ? 'VERIFIED' : 'UNVERIFIED')) === 'VERIFIED',
          dataIntegrityOk: exp.gate0.dataIntegrityOk,
          backfillPending: exp.gate0.backfillPending,
          failReasons: exp.gate0.publicFailReasons ?? [],
          pendingReasons: exp.gate0.publicPendingReasons ?? [],
          promoIntegrityDiagnostics: redactPromoIntegrityDiagnostics(
            exp.gate0.promoIntegrityDiagnostics ?? exp.gate0.promoDiagnostics,
            threshold,
          ),
          srm: (() => {
            const suppressSrm = srmPair.anySmall || immPair.anySmall;
            return {
              status: exp.gate0.srm.status,
              expectedVariantRatio: exp.gate0.srm.expectedVariantRatio,
              controlN: suppressSrm
                ? (isSmallCellCount(exp.gate0.srm.controlN, threshold) ? `<${threshold}` : '已抑制')
                : srmPair.control,
              variantN: suppressSrm
                ? (isSmallCellCount(exp.gate0.srm.variantN, threshold) ? `<${threshold}` : '已抑制')
                : srmPair.variant,
              total: suppressSrm
                ? (isSmallCellCount(exp.gate0.srm.total, threshold) ? `<${threshold}` : '已抑制')
                : srmPair.total,
              variantRatio: suppressSrm ? null : exp.gate0.srm.variantRatio,
              chiSquare: suppressSrm ? null : exp.gate0.srm.chiSquare,
              pValue: suppressSrm ? null : exp.gate0.srm.pValue,
            };
          })(),
          batchContamination: {
            legacyBatchEnterCount: redactCount(bc.legacyBatchEnterCount, threshold),
            legacyBatchResultCount: redactCount(bc.legacyBatchResultCount, threshold),
            conflictBatchResultCount: redactCount(bc.conflictBatchResultCount, threshold),
            missingBatchResultCount: redactCount(bc.missingBatchResultCount, threshold),
            decisionMetricMissingCount: redactCount(bc.decisionMetricMissingCount ?? 0, threshold),
          },
          attachmentByEvent: (exp.gate0.attachmentByEvent ?? []).map((att) => {
            // P0-R2-11：同时检查总体与分臂的正向 <5 及互补（eligible - matched < 5）小样本，
            // 任一臂触发即对总体与双臂执行二次抑制，防止通过 194 - 95 = 99 反推
            const small =
              isSmallCellCount(att.eligible, threshold) ||
              isSmallCellCount(att.matched, threshold) ||
              (att.eligible > 0 && isSmallCellCount(att.eligible - att.matched, threshold)) ||
              isSmallCellCount(att.control.eligible, threshold) ||
              isSmallCellCount(att.variant.eligible, threshold) ||
              isSmallCellCount(att.control.matched, threshold) ||
              isSmallCellCount(att.variant.matched, threshold) ||
              (att.control.eligible > 0 &&
                isSmallCellCount(att.control.eligible - att.control.matched, threshold)) ||
              (att.variant.eligible > 0 &&
                isSmallCellCount(att.variant.eligible - att.variant.matched, threshold));
            if (!small) {
              return {
                eventName: att.eventName,
                urlPath: att.urlPath,
                suppressed: false,
                eligible: att.eligible,
                matched: att.matched,
                rate: att.rate,
                control: { ...att.control },
                variant: { ...att.variant },
                diffPValue: att.diffPValue,
                status: att.status,
              };
            }
            const cEligRed = redactCount(att.control.eligible, threshold);
            const vEligRed = redactCount(att.variant.eligible, threshold);
            const eligPairSmall =
              isSmallCellCount(att.control.eligible, threshold) ||
              isSmallCellCount(att.variant.eligible, threshold);
            return {
              eventName: att.eventName,
              urlPath: att.urlPath,
              suppressed: true,
              eligible: eligPairSmall ? '已抑制' : att.eligible,
              matched: '已抑制',
              rate: null,
              control: {
                eligible: eligPairSmall ? (isSmallCellCount(att.control.eligible, threshold) ? cEligRed : '已抑制') : att.control.eligible,
                matched: eligPairSmall
                  ? (isSmallCellCount(att.control.matched, threshold) ? `<${threshold}` : '已抑制')
                  : redactHitsWithComplementary(att.control.matched, att.control.eligible, threshold),
                rate: null,
              },
              variant: {
                eligible: eligPairSmall ? (isSmallCellCount(att.variant.eligible, threshold) ? vEligRed : '已抑制') : att.variant.eligible,
                matched: eligPairSmall
                  ? (isSmallCellCount(att.variant.matched, threshold) ? `<${threshold}` : '已抑制')
                  : redactHitsWithComplementary(att.variant.matched, att.variant.eligible, threshold),
                rate: null,
              },
              diffPValue: null,
              status: att.status,
            };
          }),
          identityDiagnostics: (() => {
            const totalSuppressed = totalSmall || srmPair.anySmall || immPair.anySmall;
            const compSmall = (n, tot) =>
              isSmallCellCount(n, threshold) || (tot > 0 && isSmallCellCount(tot - n, threshold));
            return {
              totalCleanSessions: totalSmall
                ? `<${threshold}`
                : totalSuppressed
                  ? '已抑制'
                  : idDiag.totalCleanSessions,
              crossArmCount: totalSuppressed
                ? (isSmallCellCount(idDiag.crossArmCount, threshold) ? `<${threshold}` : '已抑制')
                : redactHitsWithComplementary(
                    idDiag.crossArmCount,
                    idDiag.totalCleanSessions,
                    threshold,
                  ),
              crossArmRate:
                totalSuppressed || compSmall(idDiag.crossArmCount, idDiag.totalCleanSessions)
                  ? null
                  : idDiag.crossArmRate,
              crossExperimentCount: totalSuppressed
                ? (isSmallCellCount(idDiag.crossExperimentCount, threshold) ? `<${threshold}` : '已抑制')
                : redactHitsWithComplementary(
                    idDiag.crossExperimentCount,
                    idDiag.totalCleanSessions,
                    threshold,
                  ),
              crossExperimentRate:
                totalSuppressed || compSmall(idDiag.crossExperimentCount, idDiag.totalCleanSessions)
                  ? null
                  : idDiag.crossExperimentRate,
              repeatEnterSessions: totalSuppressed
                ? (isSmallCellCount(idDiag.repeatEnterSessions, threshold) ? `<${threshold}` : '已抑制')
                : redactHitsWithComplementary(
                    idDiag.repeatEnterSessions,
                    idDiag.totalCleanSessions,
                    threshold,
                  ),
              repeatEnterEvents: redactCount(idDiag.repeatEnterEvents, threshold),
              repeatEnterRate:
                totalSuppressed || compSmall(idDiag.repeatEnterSessions, idDiag.totalCleanSessions)
                  ? null
                  : idDiag.repeatEnterRate,
              enterWithoutFollowupCount: totalSuppressed
                ? (isSmallCellCount(idDiag.enterWithoutFollowupCount, threshold) ? `<${threshold}` : '已抑制')
                : redactHitsWithComplementary(
                    idDiag.enterWithoutFollowupCount,
                    idDiag.totalCleanSessions,
                    threshold,
                  ),
              enterWithoutFollowupRate:
                totalSuppressed ||
                compSmall(idDiag.enterWithoutFollowupCount, idDiag.totalCleanSessions)
                  ? null
                  : idDiag.enterWithoutFollowupRate,
              targetPageResultSessions: redactCount(idDiag.targetPageResultSessions, threshold),
              resultWithoutEnterSessions: redactHitsWithComplementary(
                idDiag.resultWithoutEnterSessions,
                idDiag.targetPageResultSessions,
                threshold,
              ),
              resultWithoutEnterRate:
                targetResSmall ||
                compSmall(idDiag.resultWithoutEnterSessions, idDiag.targetPageResultSessions)
                  ? null
                  : idDiag.resultWithoutEnterRate,
              targetEventToEnterProxyRatio:
                totalSuppressed || targetResSmall ? null : idDiag.targetEventToEnterProxyRatio,
            };
          })(),
        },
        fastSignals: (exp.fastSignals ?? []).map((m) =>
          redactMetricForPublicReport(m, threshold, { forceSuppressDenom: immPair.anySmall }),
        ),
        primary: redactMetricForPublicReport(exp.primary, threshold),
        primaryNewlyMatured: redactMetricForPublicReport(exp.primaryNewlyMatured, threshold),
        secondary: (exp.secondary ?? []).map((m) => redactMetricForPublicReport(m, threshold)),
        guardrails: (exp.guardrails ?? []).map((m) => redactMetricForPublicReport(m, threshold)),
        diagnostics: (exp.diagnostics ?? []).map((m) => redactMetricForPublicReport(m, threshold)),
        manualGates: exp.manualGates ?? [],
        decisionState: exp.decisionState,
        decisionReason: exp.publicDecisionReason ?? exp.decisionState,
      };
    }),
  };
}

function pct(v, digits = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(digits)}%`;
}

function pp(v, digits = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${(v * 100).toFixed(digits)}pp`;
}

function fmtUtc8(ms) {
  return new Date(ms).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 渲染 1 页只读中文简报（零明文 sessionId、零凭证、严格基于公开脱敏报告渲染） */
export function renderExperimentMarkdownReport(rawReport) {
  const report = buildSanitizedPublicReport(rawReport, SMALL_CELL_THRESHOLD);
  const windowHours =
    Number.isFinite(report.windows?.windowHours) && report.windows.windowHours > 0
      ? report.windows.windowHours
      : 3;
  const lines = [];
  lines.push(`# IPQC ${windowHours} 小时只读实验观测简报${report.demo ? '（离线演示）' : ''}`);
  lines.push('');
  lines.push(
    `- **计划窗口键（Asia/Shanghai）**：\`${report.scheduledWindowKey}\`（修订 \`r${report.revision}\`）`,
  );
  lines.push(
    `- **计划触发 / 实际执行**：${fmtUtc8(report.scheduledRunMs)} / ${fmtUtc8(report.actualRunMs)}`,
  );
  lines.push(`- **可靠数据截止 W**：${fmtUtc8(report.windows.reliableCutoffMs)}（已扣除采集缓冲）`);
  lines.push(
    `- **左闭右开窗口**：即时 \`[${fmtUtc8(report.windows.instant.startMs)}, ${fmtUtc8(report.windows.instant.endMs)})\` · 新增成熟 \`[${fmtUtc8(report.windows.newlyMatured.startMs)}, ${fmtUtc8(report.windows.newlyMatured.endMs)})\` · 尾部未成熟 \`[${fmtUtc8(report.windows.immatureTail.startMs)}, ${fmtUtc8(report.windows.immatureTail.endMs)})\``,
  );
  lines.push(
    `- **运行状态**：\`${report.runStatus}\` · 请求数 ${report.fetchStats?.requestsUsed ?? 0}/${report.fetchStats?.requestBudget ?? 150} · 小样本抑制阈值 \`<${SMALL_CELL_THRESHOLD}\``,
  );
  lines.push('');

  if (report.siteStats || report.promoHealth) {
    const sectionTitle = report.promoHealth
      ? `## 一、站内基础流量与广告健康快照（本 ${windowHours}h 窗，不乘换算预测月访问）`
      : `## 一、站内基础流量快照（本 ${windowHours}h 窗，不乘换算预测月访问）`;
    lines.push(sectionTitle);
    lines.push('');
    if (report.siteStats) {
      lines.push(
        `- Umami \`stats\`（含 pageview 口径）：访问 **${report.siteStats.visits}** · 匿名访客 **${report.siteStats.visitors}** · PV **${report.siteStats.pageviews}**（与自定义事件去重会话分开解释）`,
      );
    }
    if (report.promoHealth) {
      const ph = report.promoHealth;
      const burstTh = ph.burstClickThreshold ?? DEFAULT_PROMO_BURST_CLICK_THRESHOLD;
      const fmtCtrCell = (hits, total, rate) => {
        if (rate != null) return `${hits}/${total} (${pct(rate)})`;
        if (total === 0) return `${hits}/0 (—)`;
        return `${hits}/${total} (已抑制)`;
      };
      const fmtCacheCell = (slice) => {
        const rc = slice.restoredCacheBreakdown;
        if (slice.viewEvents === 0) return '无曝光';
        if (!rc.hasRestoredCacheField) {
          return `未标记（历史旧事件 ${rc.unknown.events}）`;
        }
        const parts = [];
        if (rc.fresh.eventShare != null && rc.cached.eventShare != null) {
          parts.push(`新鲜 ${rc.fresh.events} (${pct(rc.fresh.eventShare, 1)})`);
          parts.push(`缓存 ${rc.cached.events} (${pct(rc.cached.eventShare, 1)})`);
          if (rc.unknown.events !== 0) {
            parts.push(`未标记 ${rc.unknown.events} (${pct(rc.unknown.eventShare, 1)})`);
          }
          return parts.join(' · ');
        }
        parts.push(`新鲜 ${rc.fresh.events}`);
        parts.push(`缓存 ${rc.cached.events}`);
        if (rc.unknown.events !== 0) {
          parts.push(`未标记 ${rc.unknown.events}`);
        }
        return `${parts.join(' · ')}（小样本已抑制）`;
      };
      const fmtBurstCell = (slice) => {
        const bc = slice.burstClicks;
        if (bc.burstSessions === 0 && bc.burstClickEvents === 0) {
          return '未检出刷点（0 会话 / 0 次）';
        }
        const filteredText =
          bc.filteredEventCtr != null
            ? `${bc.filteredClickEvents}/${slice.viewEvents} (${pct(bc.filteredEventCtr)})`
            : `${bc.filteredClickEvents}/${slice.viewEvents} (已抑制)`;
        return `刷点 ${bc.burstSessions} 会话 / ${bc.burstClickEvents} 次 · 剔除后 ${filteredText}`;
      };
      lines.push(
        `- **广告 CTR 双口径监控（\`promo_view\` / \`promo_click\`，按 \`<${SMALL_CELL_THRESHOLD}\` 公开脱敏，严禁输出明文 IP/sessionId）**：`,
      );
      lines.push('');
      lines.push(
        `| 范围 | Session 去重 CTR（点击会话/曝光会话） | Event CTR（点击事件/曝光事件） | 曝光来源拆分（新鲜 \`false\` / 10m 缓存 \`true\` / 未标记） | 单会话异常刷点（≥${burstTh} 次点击）与剔除后 Event CTR |`,
      );
      lines.push('|---|---:|---:|---|---|');
      for (const [label, slice] of [
        ['全站', ph.siteWide],
        ['首页 `/`', ph.home],
      ]) {
        lines.push(
          `| ${label} | ${fmtCtrCell(slice.clickSessions, slice.viewSessions, slice.sessionCtr)} | ${fmtCtrCell(slice.clickEvents, slice.viewEvents, slice.eventCtr)} | ${fmtCacheCell(slice)} | ${fmtBurstCell(slice)} |`,
        );
      }
    }
    lines.push('');
  }

  lines.push('## 二、实验体检与描述性对照');
  lines.push('');

  for (const exp of report.experiments) {
    if (exp?.metricMode === 'cohort_day_retention') {
      lines.push(`### ${exp.id} — ${exp.name}（\`${exp.runId}\` · \`${exp.runType}\` · 跨日留存队列）`);
      lines.push(`- **决策状态**：\`${exp.decisionState}\`（终点裁决 \`${exp.verdict}\` · 自动放行=\`false\`）`);
      const rt = exp.realtimeSafety ?? { status: 'UNKNOWN_NO_3H_DATA', triggered: false, reasonCount: 0, metrics: {} };
      lines.push(
        `- **独立 3h 实时事故安全通道（不受 DATA_INVALID 阻断）**：\`${rt.status}\` · 触发回退 \`${rt.triggered ? 'YES' : 'NO'}\` · 告警数 ${rt.reasonCount}`,
      );
      const rtMetricEntries = Object.entries(rt.metrics ?? {});
      if (rtMetricEntries.length > 0) {
        const parts = rtMetricEntries.map(([k, v]) => `${k}=\`${v?.status ?? 'unknown'}\``);
        lines.push(`  - 3h/辅助通道观测状态：${parts.join(' · ')}`);
      }
      const srmPText =
        exp.gate0?.srm?.pValue == null ? '已抑制' : Number(exp.gate0.srm.pValue).toFixed(3);
      const diagByType = exp.gate0?.diagnostics?.byEventType;
      const diagStatusText = exp.gate0?.diagnostics?.available
        ? `enroll=${diagByType?.enroll?.status ?? 'OK'} · revisit=${diagByType?.revisit?.status ?? 'UNKNOWN'} · guardrail=${diagByType?.guardrail?.status ?? 'UNKNOWN'}`
        : 'MISSING';
      lines.push(
        `- **Gate 0 & 诊断**：\`${exp.gate0?.status}\` · 运行配置核验 \`${exp.gate0?.runtimeConfigVerificationStatus}\` · 预注册 \`${exp.preRegistration?.valid ? 'VALID' : 'INVALID'}\` · SRM \`${exp.gate0?.srm?.status}\` (p=${srmPText}) · 传输诊断 \`${diagStatusText}\` · 护栏遥测 \`${exp.gate0?.guardrailTelemetryStatus}\``,
      );
      const flaggedGuardrails = diagByType?.guardrail?.flaggedGuardrails ?? [];
      if (flaggedGuardrails.length > 0) {
        const flagDesc = flaggedGuardrails
          .map((fg) => `${fg.id}=${fg.status}(缺口 ${fg.controlUnexplainedDrop ?? '未知'}/${fg.variantUnexplainedDrop ?? '未知'})`)
          .join(' · ');
        lines.push(`  - 护栏诊断异常明细（已脱敏）：${flagDesc}`);
      }
      lines.push(
        `- **队列分母**：累计入组 ${exp.sample.cumulativeEnrolled.control}/${exp.sample.cumulativeEnrolled.variant} · 累计成熟 ${exp.sample.cumulativeMatured.control}/${exp.sample.cumulativeMatured.variant}（目标 ${exp.sample.cumulativeMatured.targetPerArm}/组） · 尾部未成熟 ${exp.sample.immatureTail.control}/${exp.sample.immatureTail.variant} · 末批冻结 \`${exp.reachedFinalFreeze ? 'YES' : 'NO'}\``,
      );
      lines.push('');
      lines.push('| 角色 | 指标 | 对照组 | 实验组 | 差值 (95% Newcombe-Wilson CI) | 方向/状态 |');
      lines.push('|---|---|---:|---:|---:|---|');
      const cohortRows = [
        ...(exp.primary ? [{ tag: '**主指标(D1–D7 成熟)**', m: exp.primary }] : []),
        ...(exp.guardrails ?? []).map((m) => ({ tag: '必需硬护栏', m })),
      ];
      for (const { tag, m } of cohortRows) {
        if (m.measurable === false) {
          lines.push(`| ${tag} | ${m.label} | 未知 | 未知 | 不可测量 | ${m.nonInferiorityStatus ?? 'UNMEASURABLE'} |`);
          continue;
        }
        if (m.suppressed) {
          lines.push(
            `| ${tag} | ${m.label} | ${m.control.hits}/${m.control.total} (已抑制) | ${m.variant.hits}/${m.variant.total} (已抑制) | 已抑制（小样本 <${SMALL_CELL_THRESHOLD}） | ${m.decisionRole === 'required_guardrail' ? m.nonInferiorityStatus : '已抑制'} |`,
          );
          continue;
        }
        const boundText =
          m.decisionRole === 'required_guardrail'
            ? m.direction === 'lower_is_better'
              ? `上限 ${pp(m.oneSided95Upper)} (${m.nonInferiorityStatus})`
              : `下限 ${pp(m.oneSided95Lower)} (${m.nonInferiorityStatus})`
            : `p=${m.pValue.toFixed(3)}`;
        lines.push(
          `| ${tag} | ${m.label} | ${m.control.hits}/${m.control.total} (${pct(m.control.rate)}) | ${m.variant.hits}/${m.variant.total} (${pct(m.variant.rate)}) | ${pp(m.diff)} [${pp(m.ci95[0])}, ${pp(m.ci95[1])}] | ${boundText} |`,
        );
      }
      lines.push('');
      if ((exp.manualGates ?? []).length > 0) {
        lines.push(`**人工回归必过项**：${exp.manualGates.join('；')}`);
        lines.push('');
      }
      continue;
    }
    lines.push(`### ${exp.id} — ${exp.name}（\`${exp.runId}\` · \`${exp.runType}\`）`);
    if (exp.proxyBadge) {
      lines.push(
        `> ⚠️ **${exp.proxyBadge}**（\`identityStatus=${exp.identityStatus}\`）— 仅作观测与排障，禁止自动放量或统计止损。`,
      );
    }
    lines.push(`- **决策状态**：\`${exp.decisionState}\` — ${exp.decisionReason}`);
    const srmPText =
      exp.gate0.srm.pValue == null ? '已抑制' : exp.gate0.srm.pValue.toFixed(3);
    const rtStatusZh =
      exp.gate0.runtimeConfigVerificationStatus === 'VERIFIED'
        ? '已核验'
        : exp.gate0.runtimeConfigVerificationStatus === 'FAILED'
          ? '校验失败'
          : '未核验';
    lines.push(
      `- **Gate 0**：\`${exp.gate0.status}\` · 运行配置核验 \`${rtStatusZh}\` · SRM \`${exp.gate0.srm.status}\` (p=${srmPText}) · 跨臂串组 ${exp.gate0.identityDiagnostics.crossArmCount} · 跨实验 ${exp.gate0.identityDiagnostics.crossExperimentCount} · 重复入组 ${exp.gate0.identityDiagnostics.repeatEnterSessions}`,
    );
    if (exp.gate0.failReasons.length > 0) {
      lines.push(`- **Gate 0 失败项**：${exp.gate0.failReasons.join('；')}`);
    }
    if (exp.gate0.pendingReasons.length > 0) {
      lines.push(`- **Gate 0 待满足项**：${exp.gate0.pendingReasons.join('；')}`);
    }
    lines.push(
      `- **分母拆解**：累计入组 ${exp.sample.cumulativeAll.control}/${exp.sample.cumulativeAll.variant} · 累计成熟 ${exp.sample.cumulativeMatured.control}/${exp.sample.cumulativeMatured.variant}（目标 ${exp.sample.cumulativeMatured.targetPerArm}/组） · 本轮新增成熟 ${exp.sample.newlyMatured.control}/${exp.sample.newlyMatured.variant} · 尾部未成熟 ${exp.sample.immatureTail.control}/${exp.sample.immatureTail.variant}`,
    );
    lines.push('');
    lines.push('| 角色 | 指标 | 对照组 | 实验组 | 差值 (95% Newcombe-Wilson CI) | 方向/状态 |');
    lines.push('|---|---|---:|---:|---:|---|');
    const allRows = [
      ...exp.fastSignals.map((m) => ({ tag: '快信号', m })),
      { tag: '**主指标(累计成熟)**', m: exp.primary },
      { tag: '主指标(本轮新增成熟)', m: exp.primaryNewlyMatured },
      ...exp.secondary.map((m) => ({ tag: '次指标', m })),
      ...exp.guardrails.map((m) => ({ tag: '必要保护项', m })),
      ...exp.diagnostics.map((m) => ({ tag: '诊断', m })),
    ];
    for (const { tag, m } of allRows) {
      if (m.suppressed) {
        lines.push(
          `| ${tag} | ${m.label} | ${m.control.hits}/${m.control.total} (已抑制) | ${m.variant.hits}/${m.variant.total} (已抑制) | 已抑制（小样本 <${SMALL_CELL_THRESHOLD}） | ${m.decisionRole === 'required_guardrail' ? m.nonInferiorityStatus : '已抑制'} |`,
        );
        continue;
      }
      const boundText =
        m.decisionRole === 'required_guardrail'
          ? m.direction === 'lower_is_better'
            ? `上限 ${pp(m.oneSided95Upper)} (${m.nonInferiorityStatus})`
            : `下限 ${pp(m.oneSided95Lower)} (${m.nonInferiorityStatus})`
          : `p=${m.pValue.toFixed(3)}`;
      lines.push(
        `| ${tag} | ${m.label} | ${m.control.hits}/${m.control.total} (${pct(m.control.rate)}) | ${m.variant.hits}/${m.variant.total} (${pct(m.variant.rate)}) | ${pp(m.diff)} [${pp(m.ci95[0])}, ${pp(m.ci95[1])}] | ${boundText} |`,
      );
    }
    lines.push('');
    if (exp.gate0.attachmentByEvent.length > 0) {
      lines.push('**核心事件附着率（每臂独立分母）**：');
      for (const att of exp.gate0.attachmentByEvent) {
        const label = att.urlPath ? `${att.eventName}@${att.urlPath}` : att.eventName;
        if (att.suppressed) {
          lines.push(
            `- \`${label}\`：${att.matched}/${att.eligible}（小样本 <${SMALL_CELL_THRESHOLD} 已抑制） · \`${att.status}\``,
          );
        } else {
          lines.push(
            `- \`${label}\`：${att.matched}/${att.eligible} (${pct(att.rate, 1)}) · 对照 ${pct(att.control.rate, 1)} / 实验 ${pct(att.variant.rate, 1)} · \`${att.status}\``,
          );
        }
      }
      lines.push('');
    }
    if (exp.id === 'ipsteady_promo' && exp.gate0.promoIntegrityDiagnostics) {
      const pd = exp.gate0.promoIntegrityDiagnostics;
      const fmtPair = (p) => `对照 ${p.control} / 实验 ${p.variant}（合计 ${p.total}）`;
      const fmtCleanAtt = (a) =>
        a.suppressed
          ? `对照 ${a.control.matched}/${a.control.eligible} · 实验 ${a.variant.matched}/${a.variant.eligible}（小样本 <${SMALL_CELL_THRESHOLD} 已抑制）`
          : `对照 ${a.control.matched}/${a.control.eligible} (${pct(a.control.rate, 1)}) · 实验 ${a.variant.matched}/${a.variant.eligible} (${pct(a.variant.rate, 1)})`;
      lines.push(`**推广链路完整性诊断（已按 <${SMALL_CELL_THRESHOLD} 脱敏）**：`);
      lines.push(
        `- 无入组带标签事件：曝光 ${fmtPair(pd.labeledViewsWithoutEnter)} · 点击 ${fmtPair(pd.labeledClicksWithoutEnter)}`,
      );
      lines.push(
        `- 跨臂剔除带标签事件：曝光 ${fmtPair(pd.crossArmExcludedViews)} · 点击 ${fmtPair(pd.crossArmExcludedClicks)}`,
      );
      lines.push(
        `- 早于入组 / 超窗带标签曝光：早于入组 ${fmtPair(pd.preEnterLabeledViews)} · 超窗 ${fmtPair(pd.outOfWindowLabeledViews)}`,
      );
      lines.push(
        `- 早于入组 / 超窗带标签点击：早于入组 ${fmtPair(pd.preEnterLabeledClicks)} · 超窗 ${fmtPair(pd.outOfWindowLabeledClicks)}`,
      );
      lines.push(
        `- 异臂冲突事件：曝光 ${fmtPair(pd.wrongArmViews)} · 点击 ${fmtPair(pd.wrongArmClicks)}`,
      );
      lines.push(
        `- 点击先行曝光核查：\`after_view=true\` 孤立点击 ${fmtPair(pd.orphanAfterViewClicks)} · \`after_view=false\` 正常快点 ${fmtPair(pd.fastClicksWithoutView)} · \`after_view\` 未知/缺失 ${fmtPair(pd.unknownAfterViewClicksWithoutView)}`,
      );
      const isAiRiskAb = exp.triggerMode === 'ai_risk_ab';
      const targetLayerLabel = isAiRiskAb ? 'AI 目标场景' : '高分';
      const forbiddenSgLabel = isAiRiskAb ? 'scenario_group=clean' : 'scenario_group=issue';
      lines.push(
        `- 无标签/残缺标签${targetLayerLabel}事件（无入组）：无标签曝光 ${pd.unlabeledCleanViewsWithoutEnter} / 点击 ${pd.unlabeledCleanClicksWithoutEnter} · 残缺标签曝光 ${pd.malformedLabelCleanViewsWithoutEnter} / 点击 ${pd.malformedLabelCleanClicksWithoutEnter}`,
      );
      lines.push(
        `- 窗内无标签${targetLayerLabel}事件：曝光 ${fmtPair(pd.unlabeledCleanInWindowViews)} · 点击 ${fmtPair(pd.unlabeledCleanInWindowClicks)}`,
      );
      lines.push(
        `- ${targetLayerLabel}场景专属附着：曝光 ${fmtCleanAtt(pd.cleanScenarioViewAttachment)} · 点击 ${fmtCleanAtt(pd.cleanScenarioClickAttachment)}`,
      );
      if (pd.invalidScenarioGroupEnterCount !== 0 || pd.missingScenarioGroupEnterCount !== 0) {
        lines.push(
          `- ⚠️ **入组场景分层异常（已剔除有效分母）**：\`${forbiddenSgLabel}\` ${pd.invalidScenarioGroupEnterCount} 条 · 缺失/未知 ${pd.missingScenarioGroupEnterCount} 条`,
        );
      }
      lines.push('');
    }
    if (exp.manualGates.length > 0) {
      lines.push(`**人工回归必过项**：${exp.manualGates.join('；')}`);
      lines.push('');
    }
  }

  lines.push('## 三、本轮人工检查清单');
  lines.push('');
  lines.push('1. [ ] 确认 Gate 0 与三方精确对账是否无红灯；');
  lines.push('2. [ ] 确认探索期数据仅作观测，不据此直接全量或统计淘汰；');
  lines.push('3. [ ] 若发现工程事故（报错飙升/功能损坏），立即人工关闭对应开关。');
  lines.push('');
  return lines.join('\n');
}

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function isValidStrictCalendarDayStr(raw) {
  if (typeof raw !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function shanghaiMidnightUtcMs(dayStr) {
  if (!isValidStrictCalendarDayStr(dayStr)) return NaN;
  const [y, m, d] = dayStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - SHANGHAI_OFFSET_MS;
}

function toShanghaiDayStr(ms) {
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function addDaysShanghai(dayStr, offset) {
  const base = shanghaiMidnightUtcMs(dayStr);
  if (!Number.isFinite(base)) return '';
  return toShanghaiDayStr(base + offset * DAY_MS);
}

function isConsistentStartBucketAndCompleteDelta(dayBucket, completeDelta) {
  if (!Number.isInteger(completeDelta) || completeDelta < 1 || completeDelta > 7) return false;
  // 开始日最多早于完成日 1 天（允许 D1 23:55 开始、D2 00:02 完成，闭环 B07）
  if (dayBucket === 'd1') return completeDelta === 1 || completeDelta === 2;
  if (dayBucket === 'd2_3') return completeDelta >= 2 && completeDelta <= 4;
  if (dayBucket === 'd4_7') return completeDelta >= 4 && completeDelta <= 7;
  return false;
}

const DEFAULT_L1_REQUIRED_GUARDRAILS =
  CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline ?? [
    'l1_promo_click_60m',
    'l1_next_scan_fail_60m',
    'l1_adjacent_task_60m',
    'l1_adjacent_network_boost_60m',
    'l1_adjacent_residential_60m',
    'l1_adjacent_outbound_60m',
    'l1_auto_disable_60m',
  ];

const L1_GUARDRAIL_LABELS = {
  l1_promo_click_60m: '60m 广告点击率',
  l1_next_scan_fail_60m: '入组后首次自检报错率',
  l1_adjacent_task_60m: '60m 邻近核心工具完成率(并集)',
  l1_adjacent_network_boost_60m: '60m 节点体检完成率',
  l1_adjacent_residential_60m: '60m 住宅验货完成率',
  l1_adjacent_outbound_60m: '60m 多站分流完成率',
  l1_auto_disable_60m: '60m 自动留档停用率',
};

const L1_GUARDRAIL_KIND_MAP = {
  l1_promo_click_60m: { kind: 'promo_click', win: '60m' },
  l1_next_scan_fail_60m: { kind: 'next_scan_fail', win: '60m' },
  l1_adjacent_task_60m: { kind: 'adjacent_task', win: '60m' },
  l1_adjacent_network_boost_60m: { kind: 'adjacent_network_boost', win: '60m' },
  l1_adjacent_residential_60m: { kind: 'adjacent_residential', win: '60m' },
  l1_adjacent_outbound_60m: { kind: 'adjacent_outbound', win: '60m' },
  l1_auto_disable_60m: { kind: 'auto_disable', win: '60m' },
};

const VALID_GUARDRAIL_PROOF_METHODS = new Set([
  'e2e_canary',
  'smoke_probe',
  'synthetic_verification',
]);

const ALLOWED_V2_IPSTEADY_HREFS = new Set([
  'https://ipsteady.com/?c=ipqc',
  'https://ipsteady.com/pricing?c=ipqc',
  'https://ipsteady.com/static-residential?c=ipqc',
  'https://ipsteady.com/static-residential?c=ipqc#fixed-exit',
  'https://ipsteady.com/quality?c=ipqc',
  'https://ipsteady.com/quality?c=ipqc#delivery-checks',
  'https://ipsteady.com/quality?c=ipqc#risk',
  'https://ipsteady.com/use-cases/ai?c=ipqc',
  'https://ipsteady.com/us-static-residential-proxy?c=ipqc',
  'https://ipsteady.com/verify-residential-ip?c=ipqc',
  'https://ipsteady.com/static-vs-rotating-proxies?c=ipqc',
  'https://ipsteady.com/use-cases/social?c=ipqc',
  'https://ipsteady.com/use-cases/ecommerce?c=ipqc',
  'https://ipsteady.com/use-cases/tiktok?c=ipqc',
  'https://ipsteady.com/muse-static-residential-ip?c=ipqc',
]);

const SAFE_V2_TEXT_RE = /^[^<>]{0,120}$/;
const SAFE_V2_RUN_ID_RE = /^(?:|[a-zA-Z0-9][a-zA-Z0-9_-]{0,23})$/;
const VALID_PROMO_TRIGGER_MODES = new Set([
  'issue_only',
  'all',
  'all_clean_ab',
  'mobile_clean_ab',
  'ai_risk_ab',
]);

function isStrictArmHealthProof(entry, bounds = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  if (entry.verified !== true) return false;
  if (!VALID_GUARDRAIL_PROOF_METHODS.has(entry.method)) return false;
  if (typeof entry.verifiedAt !== 'string') return false;
  const ts = Date.parse(entry.verifiedAt);
  if (!Number.isFinite(ts)) return false;
  if (Number.isFinite(bounds.minMs) && ts < bounds.minMs) return false;
  if (Number.isFinite(bounds.maxMs) && ts > bounds.maxMs) return false;
  if (typeof entry.evidence !== 'string' || entry.evidence.trim().length < 6) return false;
  return true;
}

/**
 * 校验逐项、逐臂零命中采集健康证明文件（覆盖 7 项必需护栏 + 回访通道，闭环 R5 P0-2 / P1-2）：
 * - 强绑定 experimentKey 与 runId，禁止跨批次复用；
 * - 每一项每一臂必须独立提供结构化证据对象（verified=true、合法校验方法、合法时间窗与非空证据文本），
 *   严禁裸布尔值绕过校验；
 * - 裁决边界统一调用，CLI 与程序调用口径 100% 一致。
 */
export function validateGuardrailHealthProof(rawProof, options = {}) {
  if (!rawProof || typeof rawProof !== 'object' || Array.isArray(rawProof)) {
    throw new Error('采集健康证明必须为合法 JSON 对象');
  }
  if (
    options.expectedExperimentKey &&
    rawProof.experimentKey !== options.expectedExperimentKey
  ) {
    throw new Error(
      `采集健康证明 experimentKey(${String(rawProof.experimentKey ?? 'missing')}) 与当前实验(${options.expectedExperimentKey})不匹配`,
    );
  }
  if (options.expectedRunId && rawProof.runId !== options.expectedRunId) {
    throw new Error(
      `采集健康证明 runId(${String(rawProof.runId ?? 'missing')}) 与当前批次(${options.expectedRunId})不匹配`,
    );
  }
  const hasGuardrailsMap =
    rawProof.guardrails && typeof rawProof.guardrails === 'object' && !Array.isArray(rawProof.guardrails);
  const hasRevisitMap =
    rawProof.revisit && typeof rawProof.revisit === 'object' && !Array.isArray(rawProof.revisit);
  if (!hasGuardrailsMap && !hasRevisitMap) {
    throw new Error('采集健康证明缺少 guardrails 或 revisit 映射对象');
  }
  const bounds = {
    minMs: Number.isFinite(options.t0Ms) ? options.t0Ms - 7 * 24 * 3600_000 : -Infinity,
    maxMs: Number.isFinite(options.reliableCutoffMs) ? options.reliableCutoffMs + 3600_000 : Infinity,
  };
  const guardrails = {};
  if (hasGuardrailsMap) {
    for (const reqId of DEFAULT_L1_REQUIRED_GUARDRAILS) {
      const item = rawProof.guardrails[reqId];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      guardrails[reqId] = {
        control: isStrictArmHealthProof(item.control, bounds),
        variant: isStrictArmHealthProof(item.variant, bounds),
      };
    }
  }
  const revisit = hasRevisitMap
    ? {
        control: isStrictArmHealthProof(rawProof.revisit.control, bounds),
        variant: isStrictArmHealthProof(rawProof.revisit.variant, bounds),
      }
    : { control: false, variant: false };
  return { guardrails, revisit };
}

function assertBaseV2ExperimentFields(exp, expectedId, maxTtlDays = 60) {
  if (!exp || typeof exp !== 'object' || Array.isArray(exp)) {
    throw new Error(`原生 v2 实验 ${expectedId} 必须为对象`);
  }
  if (exp.id !== expectedId) {
    throw new Error(`原生 v2 实验 ${expectedId} 的 id 字段不匹配（当前为 ${String(exp.id)}）`);
  }
  if (!['off', 'aa', 'ab'].includes(exp.mode)) {
    throw new Error(`原生 v2 实验 ${expectedId} mode 非法：${String(exp.mode)}`);
  }
  if (typeof exp.runId !== 'string' || !SAFE_V2_RUN_ID_RE.test(exp.runId)) {
    throw new Error(`原生 v2 实验 ${expectedId} runId 非法`);
  }
  if (typeof exp.trafficPercent !== 'number' || !Number.isFinite(exp.trafficPercent) || exp.trafficPercent < 0 || exp.trafficPercent > 100) {
    throw new Error(`原生 v2 实验 ${expectedId} trafficPercent 非法`);
  }
  if (typeof exp.variantRatio !== 'number' || !Number.isFinite(exp.variantRatio) || exp.variantRatio < 0 || exp.variantRatio > 1) {
    throw new Error(`原生 v2 实验 ${expectedId} variantRatio 非法`);
  }
  if (!Number.isInteger(exp.ttlDays) || exp.ttlDays < 1 || exp.ttlDays > maxTtlDays) {
    throw new Error(`原生 v2 实验 ${expectedId} ttlDays 非法（需在 1..${maxTtlDays}）`);
  }
  if (!exp.control || typeof exp.control !== 'object' || Array.isArray(exp.control)) {
    throw new Error(`原生 v2 实验 ${expectedId} 缺少合法 control 对象`);
  }
  if (!exp.variant || typeof exp.variant !== 'object' || Array.isArray(exp.variant)) {
    throw new Error(`原生 v2 实验 ${expectedId} 缺少合法 variant 对象`);
  }
}

function assertSafeV2Text(val, label) {
  if (typeof val !== 'string' || !SAFE_V2_TEXT_RE.test(val)) {
    throw new Error(`原生 v2 配置字段 ${label} 必须为 <=120 字符纯文本`);
  }
}

const VALID_PROMO_STYLES = new Set(['card', 'compact', 'responsive']);
const VALID_PROMO_PLACEMENTS = new Set(['after_card', 'after_todos']);
const VALID_PROMO_COPY_MODES = new Set(['contextual', 'static']);
const VALID_PROMO_CLEAN_ANGLES = new Set(['price', 'dedicated']);
const VALID_PROMO_SCENARIO_KEYS = new Set([
  'ai_risk',
  'res_fail',
  'blacklist_hit',
  'broadcast_geo',
  'retest_hopping',
  'vps_clean',
  'general_risk',
  'res_pass_price',
  'clean_price',
]);
const VALID_PROMO_OVERRIDE_FIELDS = new Set([
  'href',
  'headline',
  'body',
  'compactBody',
  'cta',
  'compactCta',
]);
const VALID_PROMO_ARM_KEYS = new Set([
  'visible',
  'href',
  'headline',
  'body',
  'compactBody',
  'cta',
  'compactCta',
  'style',
  'placement',
  'copyMode',
  'cleanAngle',
  'priceAnchor',
  'scenarioOverrides',
  'onlyWhenScoreBelow',
]);
const VALID_HOME_MOBILE_ARM_KEYS = new Set(['showClaude', 'cta', 'mobileTopSlot']);
const VALID_CLAUDE_DESKTOP_ARM_KEYS = new Set(['explainTerminal', 'cta', 'note']);
const VALID_HOME_BASELINE_ARM_KEYS = new Set(['autoSaveBaseline']);
const VALID_BASE_EXP_KEYS = new Set([
  'id',
  'runId',
  'mode',
  'trafficPercent',
  'variantRatio',
  'ttlDays',
  'control',
  'variant',
]);
const VALID_PROMO_EXP_KEYS = new Set([...VALID_BASE_EXP_KEYS, 'enabled', 'triggerMode']);
const VALID_HOME_BASELINE_EXP_KEYS = new Set([
  ...VALID_BASE_EXP_KEYS,
  'phase',
  'recruitStartDay',
  'recruitEndDay',
]);
const STRUCTURED_V2_PRICE_ANCHOR_RE = /^\$(\d{1,3}(?:\.\d{1,2})?)\/月起(?:·([^<>]{1,40}))?$/;
const APPROVED_V2_DISCOUNT_CLAUSES = new Set(['本渠道注册新客首单月付首条可享95折']);
const LEGACY_V2_PROMO_RUN_IDS = new Set(['', 'r001', 'r002', 'r003']);

function assertOnlyAllowedKeys(obj, allowedSet, label) {
  for (const k of Object.keys(obj)) {
    if (!allowedSet.has(k)) {
      throw new Error(`原生 v2 配置 ${label} 包含未注册字段：${k}`);
    }
  }
}

function isValidStrictV2PriceAnchor(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const m = STRUCTURED_V2_PRICE_ANCHOR_RE.exec(trimmed);
  if (!m) return false;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num < 0.5 || num > 999) return false;
  const clause = (m[2] ?? '').trim();
  if (clause && !APPROVED_V2_DISCOUNT_CLAUSES.has(clause)) return false;
  return true;
}

function assertStrictV2PromoArm(arm, label) {
  assertOnlyAllowedKeys(arm, VALID_PROMO_ARM_KEYS, label);
  if (typeof arm.visible !== 'boolean') throw new Error(`原生 v2 ${label}.visible 必须为布尔`);
  if (typeof arm.href !== 'string' || !ALLOWED_V2_IPSTEADY_HREFS.has(arm.href)) {
    throw new Error(`原生 v2 ${label}.href 缺失或不在白名单中`);
  }
  for (const k of ['headline', 'body', 'compactBody', 'cta', 'compactCta']) {
    assertSafeV2Text(arm[k], `${label}.${k}`);
  }
  if (arm.style !== undefined && !VALID_PROMO_STYLES.has(arm.style)) {
    throw new Error(`原生 v2 ${label}.style 非法：${String(arm.style)}`);
  }
  if (arm.placement !== undefined && !VALID_PROMO_PLACEMENTS.has(arm.placement)) {
    throw new Error(`原生 v2 ${label}.placement 非法：${String(arm.placement)}`);
  }
  if (arm.copyMode !== undefined && !VALID_PROMO_COPY_MODES.has(arm.copyMode)) {
    throw new Error(`原生 v2 ${label}.copyMode 非法：${String(arm.copyMode)}`);
  }
  if (arm.cleanAngle !== undefined && !VALID_PROMO_CLEAN_ANGLES.has(arm.cleanAngle)) {
    throw new Error(`原生 v2 ${label}.cleanAngle 非法：${String(arm.cleanAngle)}`);
  }
  if (arm.priceAnchor !== undefined) {
    assertSafeV2Text(arm.priceAnchor, `${label}.priceAnchor`);
  }
  if (arm.scenarioOverrides !== undefined) {
    if (!arm.scenarioOverrides || typeof arm.scenarioOverrides !== 'object' || Array.isArray(arm.scenarioOverrides)) {
      throw new Error(`原生 v2 ${label}.scenarioOverrides 必须为对象`);
    }
    for (const [scKey, ov] of Object.entries(arm.scenarioOverrides)) {
      if (!VALID_PROMO_SCENARIO_KEYS.has(scKey)) {
        throw new Error(`原生 v2 ${label}.scenarioOverrides 包含未注册场景：${scKey}`);
      }
      if (ov === undefined) continue;
      if (!ov || typeof ov !== 'object' || Array.isArray(ov)) {
        throw new Error(`原生 v2 ${label}.scenarioOverrides.${scKey} 必须为对象`);
      }
      assertOnlyAllowedKeys(ov, VALID_PROMO_OVERRIDE_FIELDS, `${label}.scenarioOverrides.${scKey}`);
      if (ov.href !== undefined && (typeof ov.href !== 'string' || !ALLOWED_V2_IPSTEADY_HREFS.has(ov.href))) {
        throw new Error(`原生 v2 ${label}.scenarioOverrides.${scKey}.href 不在白名单中`);
      }
      for (const tk of ['headline', 'body', 'compactBody', 'cta', 'compactCta']) {
        if (ov[tk] !== undefined) {
          assertSafeV2Text(ov[tk], `${label}.scenarioOverrides.${scKey}.${tk}`);
        }
      }
    }
  }
  if (typeof arm.onlyWhenScoreBelow !== 'number' || !Number.isFinite(arm.onlyWhenScoreBelow) || arm.onlyWhenScoreBelow < 0 || arm.onlyWhenScoreBelow > 100) {
    throw new Error(`原生 v2 ${label}.onlyWhenScoreBelow 必须为 0..100 数字`);
  }
}

/**
 * 断言管理端/报表端收到的运行时配置为服务端原生 v2（闭环关口 A P0-1、关口 B B02 与 R5 P1-1）：
 * - 强制要求 sourceSchemaVersion === 'v2'（缺失或非 'v2' 一律拒绝）；
 * - 完整复刻服务端四项实验严格 schema（home_mobile / claude_desktop / ipsteady_promo / home_baseline）；
 * - 强制核验 mode / runId / experimentKey / C1 四条件 / trafficPercent / variantRatio / 日期 / 预注册 TTL 严格对齐。
 */
export function assertNativeV2ConfigForManagement(rawConfig, options = {}) {
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    throw new Error('管理端/报表端必须提供合法对象配置');
  }
  if (rawConfig.sourceSchemaVersion !== 'v2') {
    throw new Error(
      `拒绝使用非原生 v2 配置（sourceSchemaVersion=${String(rawConfig.sourceSchemaVersion ?? 'missing')}），仅允许原生 v2 磁盘就绪后执行管理/裁决`,
    );
  }
  if (!Number.isInteger(rawConfig.version) || rawConfig.version < 1) {
    throw new Error(`原生 v2 配置缺少合法正整数 version：${String(rawConfig.version)}`);
  }
  if (typeof rawConfig.updatedAt !== 'string' || !Number.isFinite(Date.parse(rawConfig.updatedAt))) {
    throw new Error('原生 v2 配置缺少合法 ISO updatedAt');
  }
  if (!rawConfig.experiments || typeof rawConfig.experiments !== 'object' || Array.isArray(rawConfig.experiments)) {
    throw new Error('缺少原生 experiments 对象，拒绝执行写入/统计/裁决');
  }
  const expKeys = Object.keys(rawConfig.experiments).sort();
  const expectedKeys = ['claude_desktop', 'home_baseline', 'home_mobile', 'ipsteady_promo'];
  if (expKeys.length !== expectedKeys.length || expectedKeys.some((k, i) => expKeys[i] !== k)) {
    throw new Error(
      `原生 v2 配置必须包含完整四项实验（${expectedKeys.join(', ')}），当前为 ${expKeys.join(', ')}`,
    );
  }

  // 1) home_mobile 完整 schema 校验
  const hm = rawConfig.experiments.home_mobile;
  assertBaseV2ExperimentFields(hm, 'home_mobile', 60);
  assertOnlyAllowedKeys(hm, VALID_BASE_EXP_KEYS, 'home_mobile');
  for (const armName of ['control', 'variant']) {
    const a = hm[armName];
    assertOnlyAllowedKeys(a, VALID_HOME_MOBILE_ARM_KEYS, `home_mobile.${armName}`);
    if (typeof a.showClaude !== 'boolean') {
      throw new Error(`原生 v2 home_mobile.${armName}.showClaude 必须为布尔`);
    }
    assertSafeV2Text(a.cta, `home_mobile.${armName}.cta`);
    if (a.mobileTopSlot !== undefined && a.mobileTopSlot !== 'network_boost' && a.mobileTopSlot !== 'residential') {
      throw new Error(`原生 v2 home_mobile.${armName}.mobileTopSlot 非法`);
    }
  }

  // 2) claude_desktop 完整 schema 校验
  const cd = rawConfig.experiments.claude_desktop;
  assertBaseV2ExperimentFields(cd, 'claude_desktop', 60);
  assertOnlyAllowedKeys(cd, VALID_BASE_EXP_KEYS, 'claude_desktop');
  for (const armName of ['control', 'variant']) {
    const a = cd[armName];
    assertOnlyAllowedKeys(a, VALID_CLAUDE_DESKTOP_ARM_KEYS, `claude_desktop.${armName}`);
    if (typeof a.explainTerminal !== 'boolean') {
      throw new Error(`原生 v2 claude_desktop.${armName}.explainTerminal 必须为布尔`);
    }
    assertSafeV2Text(a.cta, `claude_desktop.${armName}.cta`);
    assertSafeV2Text(a.note, `claude_desktop.${armName}.note`);
  }

  // 3) ipsteady_promo 完整 schema 校验 + 与服务端 schema.ts 对齐的跨字段约束（闭环 R6 P1-3）
  const promo = rawConfig.experiments.ipsteady_promo;
  assertBaseV2ExperimentFields(promo, 'ipsteady_promo', 60);
  assertOnlyAllowedKeys(promo, VALID_PROMO_EXP_KEYS, 'ipsteady_promo');
  if (typeof promo.enabled !== 'boolean') {
    throw new Error('原生 v2 ipsteady_promo 缺少布尔字段 enabled');
  }
  if (promo.triggerMode !== undefined && !VALID_PROMO_TRIGGER_MODES.has(promo.triggerMode)) {
    throw new Error(`原生 v2 ipsteady_promo.triggerMode 非法：${String(promo.triggerMode)}`);
  }
  assertStrictV2PromoArm(promo.control, 'ipsteady_promo.control');
  assertStrictV2PromoArm(promo.variant, 'ipsteady_promo.variant');
  if (promo.enabled) {
    if (promo.runId === 'r004' && (promo.mode !== 'ab' || promo.triggerMode !== 'all_clean_ab')) {
      throw new Error('原生 v2 ipsteady_promo 启用态保留 runId=r004 必须为 mode=ab 且 triggerMode=all_clean_ab');
    }
    if (promo.triggerMode === 'mobile_clean_ab' && promo.mode !== 'ab') {
      throw new Error('原生 v2 ipsteady_promo 启用态 triggerMode=mobile_clean_ab 必须为 mode=ab');
    }
    if ((promo.triggerMode === 'ai_risk_ab' || promo.runId === 'r006') && (promo.mode !== 'ab' || promo.triggerMode !== 'ai_risk_ab')) {
      throw new Error('原生 v2 ipsteady_promo 启用态保留 C1/r006 必须为 mode=ab 且 triggerMode=ai_risk_ab（禁止 off/all 残留 r006）');
    }
    const requireStrictPriceAnchor =
      promo.mode === 'ab' &&
      (promo.triggerMode === 'all_clean_ab' ||
        promo.triggerMode === 'mobile_clean_ab' ||
        promo.triggerMode === 'ai_risk_ab' ||
        !LEGACY_V2_PROMO_RUN_IDS.has(promo.runId));
    if (requireStrictPriceAnchor) {
      for (const armName of ['control', 'variant']) {
        const pa = promo[armName].priceAnchor;
        if (pa !== undefined && pa.trim() !== '' && !isValidStrictV2PriceAnchor(pa)) {
          throw new Error(`原生 v2 ipsteady_promo.${armName}.priceAnchor 格式非法`);
        }
      }
    }
  }

  // 4) home_baseline 完整 schema 校验
  const hb = rawConfig.experiments.home_baseline;
  assertBaseV2ExperimentFields(hb, 'home_baseline', 60);
  assertOnlyAllowedKeys(hb, VALID_HOME_BASELINE_EXP_KEYS, 'home_baseline');
  assertOnlyAllowedKeys(hb.control, VALID_HOME_BASELINE_ARM_KEYS, 'home_baseline.control');
  assertOnlyAllowedKeys(hb.variant, VALID_HOME_BASELINE_ARM_KEYS, 'home_baseline.variant');
  if (typeof hb.control.autoSaveBaseline !== 'boolean' || typeof hb.variant.autoSaveBaseline !== 'boolean') {
    throw new Error('原生 v2 home_baseline control/variant.autoSaveBaseline 必须为布尔');
  }
  if (promo.mode !== 'off' && hb.mode !== 'off') {
    throw new Error('违反双互斥红线：ipsteady_promo 与 home_baseline 不可同时激活');
  }

  // 当用于批次评估/裁决时，mode='off' 或 paused 不可作为有效运行/冻结裁决配置放行
  if (options.expectedExperimentKey) {
    if (hb.mode !== 'aa' && hb.mode !== 'ab') {
      throw new Error(`运行时配置 home_baseline.mode=${String(hb.mode)} 非活跃/对账批次模式，禁止用于裁决`);
    }
    if (options.expectedRunType === 'aa_validation' && hb.mode !== 'aa') {
      throw new Error(`预注册为 aa_validation，但运行时配置 mode=${String(hb.mode)}（必须为 aa）`);
    }
    if (
      (options.expectedRunType === 'confirmatory' || options.expectedRunType === 'exploratory') &&
      hb.mode !== 'ab'
    ) {
      throw new Error(`预注册为 ${options.expectedRunType}，但运行时配置 mode=${String(hb.mode)}（必须为 ab）`);
    }
    if (options.expectedRunId && hb.runId !== options.expectedRunId) {
      throw new Error(`运行时配置 runId(${String(hb.runId)})与预注册 runId(${options.expectedRunId})不一致`);
    }
    const actualKey = hb.runId ? `home_baseline_${hb.mode}_${hb.runId}` : `home_baseline_${hb.mode}`;
    if (actualKey !== options.expectedExperimentKey) {
      throw new Error(
        `运行时配置实验键(${actualKey})与预注册实验键(${options.expectedExperimentKey})不一致`,
      );
    }
  }

  if (hb.mode !== 'off') {
    if (
      promo.enabled !== true ||
      promo.mode !== 'off' ||
      promo.triggerMode !== 'all' ||
      promo.control.visible !== true ||
      promo.variant.visible !== true
    ) {
      throw new Error('C1 未满足 4 条件收口要求，拒绝放行 L1 管理/裁决');
    }
    if (!['recruiting', 'followup_only', 'reconciling'].includes(hb.phase)) {
      throw new Error(`home_baseline.phase 非法：${String(hb.phase)}`);
    }
    if (!/^r\d+$/.test(String(hb.runId ?? ''))) {
      throw new Error(`home_baseline.runId 必须为 r+数字，当前为 ${String(hb.runId ?? 'missing')}`);
    }
    if (hb.trafficPercent !== 100) {
      throw new Error(`活跃/对账批次 trafficPercent 必须为 100，当前为 ${String(hb.trafficPercent)}`);
    }
    if (hb.variantRatio !== 0.5) {
      throw new Error(`活跃/对账批次 variantRatio 必须锁定为 0.5，当前为 ${String(hb.variantRatio)}`);
    }
    if (hb.control.autoSaveBaseline !== false) {
      throw new Error('home_baseline.control.autoSaveBaseline 必须为 false');
    }
    if (hb.mode === 'aa' && hb.variant.autoSaveBaseline !== false) {
      throw new Error('A/A 批次 home_baseline.variant.autoSaveBaseline 必须为 false');
    }
    if (hb.mode === 'ab' && hb.variant.autoSaveBaseline !== true) {
      throw new Error('A/B 批次 home_baseline.variant.autoSaveBaseline 必须为 true');
    }
    if (!isValidStrictCalendarDayStr(hb.recruitStartDay) || !isValidStrictCalendarDayStr(hb.recruitEndDay)) {
      throw new Error('运行时配置缺少合法的 recruitStartDay / recruitEndDay');
    }
    if (hb.recruitEndDay < hb.recruitStartDay) {
      throw new Error('运行时配置 recruitEndDay 早于 recruitStartDay');
    }
    const recruitDays =
      Math.round(
        (shanghaiMidnightUtcMs(hb.recruitEndDay) - shanghaiMidnightUtcMs(hb.recruitStartDay)) /
          DAY_MS,
      ) + 1;
    if (!Number.isInteger(hb.ttlDays) || hb.ttlDays < recruitDays + 9) {
      throw new Error(`运行时配置 ttlDays(${String(hb.ttlDays)}) 必须 >= recruitDays(${recruitDays}) + 9`);
    }
    if (
      Number.isFinite(options.expectedAssignmentTtlHours) &&
      hb.ttlDays * 24 !== options.expectedAssignmentTtlHours
    ) {
      throw new Error(
        `运行时配置 ttlDays(${hb.ttlDays}d = ${hb.ttlDays * 24}h) 与预注册 assignmentTtlHours(${options.expectedAssignmentTtlHours}h) 不一致`,
      );
    }
    if (options.expectedRecruitStartDay && hb.recruitStartDay !== options.expectedRecruitStartDay) {
      throw new Error(`运行时配置 recruitStartDay(${hb.recruitStartDay}) 与预注册(${options.expectedRecruitStartDay})不一致`);
    }
    if (options.expectedRecruitEndDay && hb.recruitEndDay !== options.expectedRecruitEndDay) {
      throw new Error(`运行时配置 recruitEndDay(${hb.recruitEndDay}) 与预注册(${options.expectedRecruitEndDay})不一致`);
    }
  }
  return rawConfig;
}

/**
 * 独立实时 3h 事故评估（与终点非劣 HARM 严格分离，DATA_INVALID 绝不得阻断安全回退）：
 * - 基于真实 3h 可靠窗口事件计算：
 *   1. scanError（报错率突增 >= +1.5pp 且 p < 0.01）；
 *   2. autoDisable（B 组停用率 > 5% 且单样本显著 p < 0.05）；
 *   3. promoVisibility（首页主位广告可见率骤降 <= -5pp 且 p < 0.01）；
 *   4. adjacentTask（邻近核心任务完成率骤降 <= -5pp 且 p < 0.01）；
 *   5. cls / commercial24h：无真实事件时显式标记 status='unknown'（绝不伪造 0）。
 */
export function evaluateRealtimeSafetyIncident(realtimeMetrics) {
  const reasons = [];
  const metrics = {
    scanError: { status: 'unknown' },
    autoDisable: { status: 'unknown' },
    promoVisibility: { status: 'unknown' },
    adjacentTask: { status: 'unknown' },
    cls: { status: 'unknown' },
    commercial24h: { status: 'unknown' },
  };
  if (!realtimeMetrics || typeof realtimeMetrics !== 'object') {
    return { status: 'UNKNOWN_NO_3H_DATA', triggered: false, reasons, metrics };
  }

  let anyObserved = false;

  const err = realtimeMetrics.scanError;
  if (err && Number.isFinite(err.controlTotal) && Number.isFinite(err.variantTotal) && (err.controlTotal > 0 || err.variantTotal > 0)) {
    anyObserved = true;
    const t = twoProportionTest(err.controlHits ?? 0, err.controlTotal, err.variantHits ?? 0, err.variantTotal, {
      direction: 'lower_is_better',
      nonInferiorityMargin: 0.015,
    });
    const trig = err.controlTotal >= 200 && err.variantTotal >= 200 && t.diff >= 0.015 && t.pValue < 0.01;
    if (trig) {
      reasons.push(`实时报错率突增 +${(t.diff * 100).toFixed(2)}pp (p=${t.pValue.toFixed(4)})`);
    }
    metrics.scanError = {
      status: trig ? 'incident' : err.controlTotal >= 200 && err.variantTotal >= 200 ? 'observed' : 'low_sample',
      label: '3h 成熟入组首次复测失败率 (next_scan_fail)',
      direction: 'lower_is_better',
      margin: 0.015,
      control: t.control,
      variant: t.variant,
      diff: t.diff,
      ci95: t.ci95,
      pValue: t.pValue,
      triggered: trig,
    };
  }

  const disable = realtimeMetrics.autoDisable;
  if (disable && Number.isFinite(disable.variantTotal) && disable.variantTotal > 0) {
    anyObserved = true;
    const hits = disable.variantHits ?? 0;
    const total = disable.variantTotal;
    const rate = hits / total;
    // 单样本单侧正态近似检验 H0: p <= 0.05 vs H1: p > 0.05（要求超过 5% 且显著 p < 0.05）
    const p0 = 0.05;
    const se0 = Math.sqrt((p0 * (1 - p0)) / total);
    const z = se0 > 0 ? (rate - p0) / se0 : 0;
    const oneSidedP = 1 - normalCdf(z);
    const trig = total >= 200 && rate > p0 && oneSidedP < 0.05;
    if (trig) {
      reasons.push(
        `实时 B 组停用自动留档率达 ${(rate * 100).toFixed(2)}% > 5% 且显著 (p=${oneSidedP.toFixed(4)})`,
      );
    }
    metrics.autoDisable = {
      status: trig ? 'incident' : total >= 200 ? 'observed' : 'low_sample',
      variant: { hits, total, rate },
      pValue: oneSidedP,
      triggered: trig,
    };
  }

  const promoVis = realtimeMetrics.promoVisibility;
  if (promoVis && Number.isFinite(promoVis.controlTotal) && Number.isFinite(promoVis.variantTotal) && (promoVis.controlTotal > 0 || promoVis.variantTotal > 0)) {
    anyObserved = true;
    const t = twoProportionTest(
      promoVis.controlHits ?? 0,
      promoVis.controlTotal,
      promoVis.variantHits ?? 0,
      promoVis.variantTotal,
      { direction: 'higher_is_better', nonInferiorityMargin: 0.05 },
    );
    const trig = promoVis.controlTotal >= 200 && promoVis.variantTotal >= 200 && t.diff <= -0.05 && t.pValue < 0.01;
    if (trig) {
      reasons.push(`首页主位广告可见率骤降 ${(t.diff * 100).toFixed(2)}pp (p=${t.pValue.toFixed(4)})`);
    }
    metrics.promoVisibility = {
      status: trig ? 'incident' : promoVis.controlTotal >= 200 && promoVis.variantTotal >= 200 ? 'observed' : 'low_sample',
      label: '3h 首页主位广告可见率 (after_card · 60m promo_view)',
      direction: 'higher_is_better',
      margin: 0.05,
      control: t.control,
      variant: t.variant,
      diff: t.diff,
      ci95: t.ci95,
      pValue: t.pValue,
      triggered: trig,
    };
  }

  const adj = realtimeMetrics.adjacentTask;
  if (adj && Number.isFinite(adj.controlTotal) && Number.isFinite(adj.variantTotal) && (adj.controlTotal > 0 || adj.variantTotal > 0)) {
    anyObserved = true;
    const t = twoProportionTest(
      adj.controlHits ?? 0,
      adj.controlTotal,
      adj.variantHits ?? 0,
      adj.variantTotal,
      { direction: 'higher_is_better', nonInferiorityMargin: 0.05 },
    );
    const trig = adj.controlTotal >= 200 && adj.variantTotal >= 200 && t.diff <= -0.05 && t.pValue < 0.01;
    if (trig) {
      reasons.push(`3h 邻近核心任务完成率骤降 ${(t.diff * 100).toFixed(2)}pp (p=${t.pValue.toFixed(4)})`);
    }
    metrics.adjacentTask = {
      status: trig ? 'incident' : adj.controlTotal >= 200 && adj.variantTotal >= 200 ? 'observed' : 'low_sample',
      label: '3h 邻近核心任务完成率',
      direction: 'higher_is_better',
      margin: 0.05,
      control: t.control,
      variant: t.variant,
      diff: t.diff,
      ci95: t.ci95,
      pValue: t.pValue,
      triggered: trig,
    };
  }

  if (realtimeMetrics.cls && realtimeMetrics.cls.status && realtimeMetrics.cls.status !== 'unknown') {
    anyObserved = true;
    metrics.cls = realtimeMetrics.cls;
  }

  const comm24 = realtimeMetrics.commercial24h;
  if (comm24 && Number.isFinite(comm24.controlTotal) && Number.isFinite(comm24.variantTotal) && (comm24.controlTotal > 0 || comm24.variantTotal > 0)) {
    anyObserved = true;
    const t = twoProportionTest(
      comm24.controlHits ?? 0,
      comm24.controlTotal,
      comm24.variantHits ?? 0,
      comm24.variantTotal,
      { direction: 'higher_is_better', nonInferiorityMargin: 0.01 },
    );
    metrics.commercial24h = {
      status: 'observed',
      label: '24h 商业辅助点击率',
      direction: 'higher_is_better',
      margin: 0.01,
      control: t.control,
      variant: t.variant,
      diff: t.diff,
      ci95: t.ci95,
      pValue: t.pValue,
      triggered: false,
    };
  }

  return {
    status: reasons.length > 0 ? 'INCIDENT_TRIGGERED' : anyObserved ? 'OK' : 'UNKNOWN_NO_3H_DATA',
    triggered: reasons.length > 0,
    reasons,
    metrics,
  };
}

function toShanghaiHourKey(ms) {
  const shifted = new Date(ms + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const h = String(shifted.getUTCHours()).padStart(2, '0');
  return `${y}-${m}-${d}|${h}`;
}

function normalizeCohortHourProp(raw) {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 23) {
    return String(raw).padStart(2, '0');
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^(?:[01]\d|2[0-3])$/.test(trimmed)) return trimmed;
    if (/^\d$/.test(trimmed)) return `0${trimmed}`;
  }
  return null;
}

/**
 * 从真实缓存事件桶按冻结的 (cohort_day, cohort_hour) 完整观察小时桶聚合独立实时事故指标（闭环 B02/B08）：
 * - 60m 护栏类：将截止向下取整到完整小时（H + 2h <= reliableCutoffMs，确保该小时内最后一位入组者亦已满完整 60m + 5m 缓冲），
 *   取连续 3 个互不重叠的完整观察小时桶 [lastHour - 2h, lastHour - 1h, lastHour]，
 *   分子与分母严格按同一冻结 (cohort_day, cohort_hour) 集合匹配，彻底杜绝同日早批/晚批跨窗串账与相邻 3h 窗重复计数！
 * - 24h 商业辅助类：取已满完整 24h 观察窗的 24 个完整小时桶（H + 25h <= reliableCutoffMs）。
 */
export function buildRealtimeSafetyMetricsFromEvents(spec, eventsByName, reliableCutoffMs) {
  if (!Number.isFinite(reliableCutoffMs)) return null;

  // 向下取整到完整小时：小时桶 [H, H+1h) 的最晚入组在 H+1h，其 60m 观察窗结束于 H+2h <= W（W 已扣 5m 缓冲）
  const lastCompleted60mHourStart =
    Math.floor((reliableCutoffMs - 2 * ONE_HOUR_MS) / ONE_HOUR_MS) * ONE_HOUR_MS;
  const targetHourKeys60m = new Set([
    toShanghaiHourKey(lastCompleted60mHourStart - 2 * ONE_HOUR_MS),
    toShanghaiHourKey(lastCompleted60mHourStart - ONE_HOUR_MS),
    toShanghaiHourKey(lastCompleted60mHourStart),
  ]);

  const lastCompleted24hHourStart =
    Math.floor((reliableCutoffMs - (DAY_MS + ONE_HOUR_MS)) / ONE_HOUR_MS) * ONE_HOUR_MS;
  const targetHourKeys24h = new Set();
  for (let i = 0; i < 24; i += 1) {
    targetHourKeys24h.add(toShanghaiHourKey(lastCompleted24hHourStart - i * ONE_HOUR_MS));
  }

  const enrolls = eventsByName?.retention_enroll ?? [];
  const guardrails = eventsByName?.retention_guardrail ?? [];

  let cEnroll60m = 0;
  let vEnroll60m = 0;
  let cEnroll24h = 0;
  let vEnroll24h = 0;

  for (const ev of enrolls) {
    const p = ev?.props ?? {};
    const ts = Number(ev?.ts);
    if (p.experiment !== spec.experimentKey || !Number.isFinite(ts) || ts >= reliableCutoffMs) continue;
    const day = p.cohort_day;
    const hour = normalizeCohortHourProp(p.cohort_hour);
    if (!isValidStrictCalendarDayStr(day) || !hour) continue;
    const hk = `${day}|${hour}`;
    if (targetHourKeys60m.has(hk)) {
      if (p.arm === 'control') cEnroll60m += 1;
      else if (p.arm === 'variant') vEnroll60m += 1;
    }
    if (targetHourKeys24h.has(hk)) {
      if (p.arm === 'control') cEnroll24h += 1;
      else if (p.arm === 'variant') vEnroll24h += 1;
    }
  }

  let cErr3h = 0;
  let vErr3h = 0;
  let vDisable3h = 0;
  let cAdj3h = 0;
  let vAdj3h = 0;
  let cPromoView3h = 0;
  let vPromoView3h = 0;
  let cPromo24h = 0;
  let vPromo24h = 0;

  for (const ev of guardrails) {
    const p = ev?.props ?? {};
    const ts = Number(ev?.ts);
    if (p.experiment !== spec.experimentKey || !Number.isFinite(ts) || ts >= reliableCutoffMs) continue;
    const day = p.cohort_day;
    const hour = normalizeCohortHourProp(p.cohort_hour);
    if (!isValidStrictCalendarDayStr(day) || !hour) continue;
    const hk = `${day}|${hour}`;
    if (p.guardrail_window === '60m' && targetHourKeys60m.has(hk)) {
      if (p.guardrail_kind === 'next_scan_fail') {
        if (p.arm === 'control') cErr3h += 1;
        else if (p.arm === 'variant') vErr3h += 1;
      } else if (p.guardrail_kind === 'auto_disable' && p.arm === 'variant') {
        vDisable3h += 1;
      } else if (p.guardrail_kind === 'adjacent_task') {
        if (p.arm === 'control') cAdj3h += 1;
        else if (p.arm === 'variant') vAdj3h += 1;
      } else if (p.guardrail_kind === 'promo_view') {
        if (p.arm === 'control') cPromoView3h += 1;
        else if (p.arm === 'variant') vPromoView3h += 1;
      }
    }
    if (p.guardrail_kind === 'promo_click' && p.guardrail_window === '24h' && targetHourKeys24h.has(hk)) {
      if (p.arm === 'control') cPromo24h += 1;
      else if (p.arm === 'variant') vPromo24h += 1;
    }
  }

  const valid60m = (cH, vH) =>
    (cEnroll60m > 0 || vEnroll60m > 0) && cH <= cEnroll60m && vH <= vEnroll60m;

  return {
    scanError: valid60m(cErr3h, vErr3h)
      ? { controlHits: cErr3h, controlTotal: cEnroll60m, variantHits: vErr3h, variantTotal: vEnroll60m }
      : null,
    autoDisable:
      vEnroll60m > 0 && vDisable3h <= vEnroll60m
        ? { variantHits: vDisable3h, variantTotal: vEnroll60m }
        : null,
    adjacentTask: valid60m(cAdj3h, vAdj3h)
      ? { controlHits: cAdj3h, controlTotal: cEnroll60m, variantHits: vAdj3h, variantTotal: vEnroll60m }
      : null,
    promoVisibility:
      (cPromoView3h > 0 || vPromoView3h > 0) && valid60m(cPromoView3h, vPromoView3h)
        ? { controlHits: cPromoView3h, controlTotal: cEnroll60m, variantHits: vPromoView3h, variantTotal: vEnroll60m }
        : null,
    cls: { status: 'unknown' },
    commercial24h:
      (cPromo24h > 0 || vPromo24h > 0) &&
      (cEnroll24h > 0 || vEnroll24h > 0) &&
      cPromo24h <= cEnroll24h &&
      vPromo24h <= vEnroll24h
        ? { controlHits: cPromo24h, controlTotal: cEnroll24h, variantHits: vPromo24h, variantTotal: vEnroll24h }
        : null,
  };
}

const SAFE_OTHER_RETENTION_EXP_RE = /^home_baseline_(?:aa|ab)_[a-zA-Z0-9][a-zA-Z0-9_-]{0,23}$/;
const VALID_RETENTION_ARMS = new Set(['control', 'variant']);
const VALID_RETENTION_BROWSER_GROUPS = new Set(['safari_ios', 'safari_mac', 'chromium', 'other']);
const VALID_RETENTION_COHORT_HOURS = new Set(Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0')));
const VALID_RETENTION_DAY_BUCKETS = new Set(['d1', 'd2_3', 'd4_7']);
const VALID_RETENTION_COMPLETE_DELTAS = new Set(['1', '2', '3', '4', '5', '6', '7']);
const VALID_RETENTION_SURFACES = new Set(['home', 'compare']);
const VALID_RETENTION_GUARDRAIL_KINDS = new Set([
  'promo_view',
  'promo_click',
  'next_scan_fail',
  'adjacent_task',
  'adjacent_network_boost',
  'adjacent_residential',
  'adjacent_outbound',
  'auto_disable',
]);
const VALID_RETENTION_GUARDRAIL_WINDOWS = new Set(['60m', '24h']);
const VALID_RETENTION_DIAG_EVENT_TYPES = new Set(['enroll', 'revisit', 'guardrail']);
const VALID_RETENTION_DIAG_OUTCOMES = new Set(['attempted', 'expired_unknown']);

/** 闭环 R7 P1-2：与服务端 payload.ts 严格一致的 (guardrail_kind, guardrail_window) 合法组合校验 */
function isValidRetentionGuardrailKindWindowPair(kind, win) {
  if (typeof kind !== 'string' || typeof win !== 'string') return false;
  if (!VALID_RETENTION_GUARDRAIL_KINDS.has(kind) || !VALID_RETENTION_GUARDRAIL_WINDOWS.has(win)) {
    return false;
  }
  if (win === '24h') return kind === 'promo_click';
  return true;
}

/** 闭环 R7 P1-3：精确 BigInt 整数比率比较，彻底消除 3/200 vs 5/200 等 1pp / 3% 边界的浮点误差 */
function exceedsRatePctBigInt(num, den, maxPctInt) {
  if (!Number.isInteger(num) || !Number.isInteger(den) || den <= 0) return false;
  return BigInt(num) * 100n > BigInt(maxPctInt) * BigInt(den);
}

function exceedsRateDiffPctBigInt(numA, denA, numB, denB, maxDiffPctInt) {
  if (
    !Number.isInteger(numA) ||
    !Number.isInteger(denA) ||
    !Number.isInteger(numB) ||
    !Number.isInteger(denB) ||
    denA <= 0 ||
    denB <= 0
  ) {
    return false;
  }
  const lhs = BigInt(numA) * BigInt(denB);
  const rhs = BigInt(numB) * BigInt(denA);
  const absDiff = lhs >= rhs ? lhs - rhs : rhs - lhs;
  return absDiff * 100n > BigInt(maxDiffPctInt) * BigInt(denA) * BigInt(denB);
}

/**
 * 统一在四桶分流前校验本批全部事件（enroll / revisit / guardrail / diag）的预期外 [redacted] 与必填字段完整性（闭环 R5 P0-1 + R6 P0-2）：
 * - 合法属于其他批次的完整事件严格隔离跳过；
 * - 属于本批（或 experiment 缺失/脱敏/非法无法归属）的事件，逐行校验预期外 [redacted] 与按事件名区分的 5 键/7 键必填字段及闭集枚举；
 * - 即使单行缺失必填列（如 Pivot 缺 arm / guardrail_kind / guardrail_window），亦立即计入并阻止有效性通过！
 */
function validateRetentionBucketsIntegrity(spec, eventsByName) {
  let redactedCount = 0;
  let missingOrMalformedCount = 0;
  const bucketSpecs = [
    ['retention_enroll', eventsByName?.retention_enroll ?? []],
    ['retention_revisit', eventsByName?.retention_revisit ?? []],
    ['retention_guardrail', eventsByName?.retention_guardrail ?? []],
    ['retention_diag', eventsByName?.retention_diag ?? []],
  ];

  for (const [evName, list] of bucketSpecs) {
    for (const ev of list) {
      const p = ev?.props ?? {};
      // 严格隔离其他合法实验批次
      if (
        typeof p.experiment === 'string' &&
        p.experiment !== spec.experimentKey &&
        p.experiment !== '[redacted]' &&
        SAFE_OTHER_RETENTION_EXP_RE.test(p.experiment)
      ) {
        continue;
      }
      if (Object.values(p).some((v) => v === '[redacted]')) {
        redactedCount += 1;
        continue;
      }
      const hasValidBase =
        p.experiment === spec.experimentKey &&
        typeof p.arm === 'string' &&
        VALID_RETENTION_ARMS.has(p.arm) &&
        isValidStrictCalendarDayStr(p.cohort_day);
      if (!hasValidBase) {
        missingOrMalformedCount += 1;
        continue;
      }
      if (evName === 'retention_enroll') {
        if (
          typeof p.cohort_hour !== 'string' ||
          !VALID_RETENTION_COHORT_HOURS.has(p.cohort_hour) ||
          typeof p.browser_group !== 'string' ||
          !VALID_RETENTION_BROWSER_GROUPS.has(p.browser_group)
        ) {
          missingOrMalformedCount += 1;
        }
      } else if (evName === 'retention_revisit') {
        const deltaStr = p.complete_day_delta === undefined || p.complete_day_delta === null ? '' : String(p.complete_day_delta);
        if (
          typeof p.day_bucket !== 'string' ||
          !VALID_RETENTION_DAY_BUCKETS.has(p.day_bucket) ||
          !VALID_RETENTION_COMPLETE_DELTAS.has(deltaStr) ||
          typeof p.revisit_surface !== 'string' ||
          !VALID_RETENTION_SURFACES.has(p.revisit_surface) ||
          typeof p.browser_group !== 'string' ||
          !VALID_RETENTION_BROWSER_GROUPS.has(p.browser_group)
        ) {
          missingOrMalformedCount += 1;
        }
      } else if (evName === 'retention_guardrail') {
        if (
          typeof p.cohort_hour !== 'string' ||
          !VALID_RETENTION_COHORT_HOURS.has(p.cohort_hour) ||
          typeof p.browser_group !== 'string' ||
          !VALID_RETENTION_BROWSER_GROUPS.has(p.browser_group) ||
          !isValidRetentionGuardrailKindWindowPair(p.guardrail_kind, p.guardrail_window)
        ) {
          missingOrMalformedCount += 1;
        }
      } else if (evName === 'retention_diag') {
        if (
          typeof p.event_type !== 'string' ||
          !VALID_RETENTION_DIAG_EVENT_TYPES.has(p.event_type) ||
          typeof p.outcome !== 'string' ||
          !VALID_RETENTION_DIAG_OUTCOMES.has(p.outcome)
        ) {
          missingOrMalformedCount += 1;
        } else if (
          p.event_type === 'guardrail' &&
          !isValidRetentionGuardrailKindWindowPair(p.guardrail_kind, p.guardrail_window)
        ) {
          missingOrMalformedCount += 1;
        }
      }
    }
  }
  return { redactedCount, missingOrMalformedCount };
}

const L1_KIND_WINDOW_TO_REQ_ID = new Map(
  Object.entries(L1_GUARDRAIL_KIND_MAP).map(([reqId, { kind, win }]) => [`${kind}:${win}`, reqId]),
);

/**
 * 从真实 retention_diag 事件桶分事件类型（enroll / revisit / guardrail）及逐项 60m 必需护栏聚合按臂可观测诊断（闭环 R5 P0-2）：
 * - revisit 与 guardrail 诊断严格按同一有效成熟入组日集合（matureCohortDays，招募观察期用招募日）对齐；
 * - guardrail 诊断严格按 (guardrail_kind, guardrail_window) 分桶到 7 项必需 60m 护栏，严禁 promo_view / 24h 点击补足或稀释必需护栏！
 */
export function buildExpiredUnknownDiagnosticsFromEvents(spec, diagEvents = [], options = {}) {
  const matureCohortDays = options.matureCohortDays instanceof Set && options.matureCohortDays.size > 0
    ? options.matureCohortDays
    : null;
  const emptyPair = () => ({
    controlAttempted: 0,
    variantAttempted: 0,
    controlExpiredUnknown: 0,
    variantExpiredUnknown: 0,
  });
  const byType = {
    enroll: emptyPair(),
    revisit: emptyPair(),
    guardrail: emptyPair(),
  };
  const byGuardrailId = Object.fromEntries(
    DEFAULT_L1_REQUIRED_GUARDRAILS.map((id) => [id, emptyPair()]),
  );
  let unscopedGuardrailCount = 0;

  for (const ev of diagEvents ?? []) {
    const p = ev?.props ?? {};
    if (Object.values(p).some((v) => v === '[redacted]')) continue;
    if (p.experiment !== spec.experimentKey) continue;
    const type = p.event_type;
    if (type !== 'enroll' && type !== 'revisit' && type !== 'guardrail') continue;
    const day = p.cohort_day;
    if (!isValidStrictCalendarDayStr(day)) continue;
    if (spec.recruitStartDay && day < spec.recruitStartDay) continue;
    if (spec.recruitEndDay && day > spec.recruitEndDay) continue;
    if ((type === 'revisit' || type === 'guardrail') && matureCohortDays && !matureCohortDays.has(day)) {
      continue;
    }

    const applyTo = (bucket) => {
      if (p.arm === 'control') {
        if (p.outcome === 'attempted') bucket.controlAttempted += 1;
        else if (p.outcome === 'expired_unknown') bucket.controlExpiredUnknown += 1;
      } else if (p.arm === 'variant') {
        if (p.outcome === 'attempted') bucket.variantAttempted += 1;
        else if (p.outcome === 'expired_unknown') bucket.variantExpiredUnknown += 1;
      }
    };

    if (type === 'guardrail') {
      const reqId =
        typeof p.guardrail_kind === 'string' && typeof p.guardrail_window === 'string'
          ? L1_KIND_WINDOW_TO_REQ_ID.get(`${p.guardrail_kind}:${p.guardrail_window}`)
          : null;
      if (reqId) {
        applyTo(byGuardrailId[reqId]);
        applyTo(byType.guardrail);
      } else if (!p.guardrail_kind || !p.guardrail_window) {
        unscopedGuardrailCount += 1;
      }
      // 辅助指标（如 promo_view、promo_click:24h）严禁计入 7 项必需 60m 护栏诊断分母，杜绝补足或稀释！
      continue;
    }

    applyTo(byType[type]);
  }

  if (byType.enroll.controlAttempted <= 0 && byType.enroll.variantAttempted <= 0) {
    return null;
  }
  return {
    source: 'retention_diag_events',
    controlAttempted: byType.enroll.controlAttempted,
    variantAttempted: byType.enroll.variantAttempted,
    controlExpiredUnknown: byType.enroll.controlExpiredUnknown,
    variantExpiredUnknown: byType.enroll.variantExpiredUnknown,
    revisit: byType.revisit,
    guardrail: {
      ...byType.guardrail,
      byGuardrailId,
      unscopedGuardrailCount,
    },
  };
}

/**
 * L1（home_baseline）跨日留存队列聚合、方向性非劣护栏与 5 级优先裁决引擎（闭环 B02 + B07）：
 * - 默认强制原生 v2 配置校验（requireNativeV2Config = true，含 mode/runId/experimentKey/C1/日期/TTL）；
 * - 强制校验完整预注册（validatePreRegistration）与独立规范 7 项必需护栏清单及方向；
 * - 强制要求可观测传输失败分母显式提供（缺失绝不当 0），区分“有证据的零”和“缺失采集遥测”；
 * - 全量首次入组即时计算 SRM（覆盖招募期未成熟队列）；
 * - 按可靠数据截止 W 判定成熟，排他上界 [D0, D9 00:00) 校验接收时间戳（缺 ts 或 === D9 00:00 一律拒收）；
 * - 末批未满 D8 + 24h 冻结或 backfillPending 时绝不提前判胜；A/A 严检样本量、零误报与零分层异常；
 * - realtimeSafetyRollbackTriggered 独立于终点 HARM 且不受 DATA_INVALID 阻断。
 */
export function evaluateCohortRetentionExperiment(input) {
  const {
    spec = null,
    experimentKey,
    runId = spec?.runId ?? null,
    runType = spec?.runType ?? 'confirmatory',
    recruitStartDay = spec?.recruitStartDay,
    recruitEndDay = spec?.recruitEndDay,
    cutoffMs,
    isFrozen = false,
    backfillPending = false,
    minimumBusinessLift = spec?.primary?.minimumBusinessLift ?? 0.015,
    targetSamplePerArm = spec?.targetSamplePerArm ?? 3780,
    aaMinSamplePerArm = spec?.aaMinSamplePerArm ?? 100,
    enrollEvents = [],
    revisitEvents = [],
    guardrails = [],
    requiredGuardrailIds = DEFAULT_L1_REQUIRED_GUARDRAILS,
    guardrailHealthProof = null,
    unexpectedRedactedCount = 0,
    missingRequiredFieldCount = 0,
    expiredUnknownDiagnostics = null,
    srmPThreshold = 0.001,
    rollbackInterrupted = false,
    dataIntegrityOk = true,
    dataIntegrityErrors = [],
    realtimeSafetyMetrics = null,
    runtimeConfig = null,
    runtimeConfigError = null,
    requireNativeV2Config = true,
  } = input;

  const invalidReasons = [];

  // 1. 强制预注册完整校验（若传入 spec）
  let preRegistration = { valid: true, errors: [] };
  if (spec) {
    preRegistration = validatePreRegistration(spec);
    if (!preRegistration.valid) {
      invalidReasons.push(`预注册硬校验未通过：${preRegistration.errors.join('；')}`);
    }
  }

  // 2. 强制原生 v2 配置校验（活跃/对账/关闭态均严格核对完整四项 schema 与预注册 TTL）
  if (requireNativeV2Config) {
    if (runtimeConfigError) {
      invalidReasons.push(`原生 v2 配置读取/解析失败：${runtimeConfigError}`);
    } else {
      try {
        assertNativeV2ConfigForManagement(runtimeConfig, {
          expectedExperimentKey: experimentKey,
          expectedRunId: runId,
          expectedRunType: runType,
          expectedRecruitStartDay: recruitStartDay,
          expectedRecruitEndDay: recruitEndDay,
          expectedAssignmentTtlHours: spec?.assignmentTtlHours,
        });
      } catch (err) {
        invalidReasons.push(`原生 v2 配置门禁未通过：${err?.message ?? 'invalid_v2_config'}`);
      }
    }
  }

  // 3. 裁决边界统一校验结构化采集健康证明（严禁裸布尔值绕过，闭环 R5 P1-2）
  let verifiedHealthProof = { guardrails: {}, revisit: { control: false, variant: false } };
  if (guardrailHealthProof !== null && guardrailHealthProof !== undefined) {
    try {
      verifiedHealthProof = validateGuardrailHealthProof(guardrailHealthProof, {
        expectedExperimentKey: experimentKey,
        expectedRunId: runId,
        t0Ms: spec?.t0Iso ? Date.parse(spec.t0Iso) : undefined,
        reliableCutoffMs: cutoffMs,
      });
    } catch {
      verifiedHealthProof = { guardrails: {}, revisit: { control: false, variant: false } };
    }
  }

  if (!isValidStrictCalendarDayStr(recruitStartDay) || !isValidStrictCalendarDayStr(recruitEndDay)) {
    invalidReasons.push('缺少合法的 recruitStartDay / recruitEndDay');
  }
  if (!Number.isFinite(cutoffMs)) {
    invalidReasons.push('缺少合法的可靠数据截止时间 cutoffMs');
  }
  if (dataIntegrityOk === false) {
    invalidReasons.push(`上游缓存对账失败：${(dataIntegrityErrors ?? []).join('; ') || 'DATA_INTEGRITY_FAIL'}`);
  }

  const rejectedEvents = {
    invalidCalendarDay: 0,
    outOfRecruitWindow: 0,
    wrongExperimentKey: 0,
    mismatchedDayBucket: 0,
    invalidOrMissingCompleteDelta: 0,
    missingTimestamp: 0,
    receivedAfterReconcileCutoff: 0,
    completedAtOrAfterD8: 0,
    immatureCohort: 0,
    redactedProp: 0,
    missingOrMalformedRequiredField: 0,
  };

  if (rollbackInterrupted) {
    invalidReasons.push('批次曾被回滚中断，按规定暂停判胜');
  }

  const cohorts = new Map();
  const ensureCohort = (day) => {
    if (!cohorts.has(day)) {
      cohorts.set(day, {
        cohortDay: day,
        mature: false,
        controlEnroll: 0,
        variantEnroll: 0,
        controlRevisit: 0,
        variantRevisit: 0,
        bySurface: { home: { control: 0, variant: 0 }, compare: { control: 0, variant: 0 } },
        byBrowser: {},
      });
    }
    return cohorts.get(day);
  };

  let allControlEnroll = 0;
  let allVariantEnroll = 0;
  const allEnrollByDay = new Map();
  const allEnrollByBrowser = new Map();

  for (const ev of enrollEvents) {
    const props = ev?.props ?? ev ?? {};
    if (Object.values(props).some((v) => v === '[redacted]')) {
      rejectedEvents.redactedProp += 1;
      continue;
    }
    if (props.experiment !== experimentKey) {
      rejectedEvents.wrongExperimentKey += 1;
      continue;
    }
    const day = props.cohort_day;
    if (!isValidStrictCalendarDayStr(day)) {
      rejectedEvents.invalidCalendarDay += 1;
      continue;
    }
    if ((recruitStartDay && day < recruitStartDay) || (recruitEndDay && day > recruitEndDay)) {
      rejectedEvents.outOfRecruitWindow += 1;
      continue;
    }
    const arm = props.arm;
    if (arm !== 'control' && arm !== 'variant') continue;

    // 全部合格首次入组均纳入实时 SRM 及按日/按浏览器分层核查（闭环 B02）
    if (arm === 'control') allControlEnroll += 1;
    else allVariantEnroll += 1;

    const dayAcc = allEnrollByDay.get(day) ?? { control: 0, variant: 0 };
    if (arm === 'control') dayAcc.control += 1;
    else dayAcc.variant += 1;
    allEnrollByDay.set(day, dayAcc);

    const bgAll = props.browser_group || 'other';
    const bgAcc = allEnrollByBrowser.get(bgAll) ?? { control: 0, variant: 0 };
    if (arm === 'control') bgAcc.control += 1;
    else bgAcc.variant += 1;
    allEnrollByBrowser.set(bgAll, bgAcc);

    const d8Midnight = shanghaiMidnightUtcMs(addDaysShanghai(day, 8));
    const isMature = Number.isFinite(cutoffMs) && cutoffMs >= d8Midnight;
    const bucket = ensureCohort(day);
    bucket.mature = isMature;
    if (!isMature) {
      rejectedEvents.immatureCohort += 1;
      continue;
    }
    if (arm === 'control') bucket.controlEnroll += 1;
    else bucket.variantEnroll += 1;

    const bg = props.browser_group || 'other';
    if (!bucket.byBrowser[bg]) {
      bucket.byBrowser[bg] = { controlEnroll: 0, variantEnroll: 0, controlRevisit: 0, variantRevisit: 0 };
    }
    if (arm === 'control') bucket.byBrowser[bg].controlEnroll += 1;
    else bucket.byBrowser[bg].variantEnroll += 1;
  }

  for (const ev of revisitEvents) {
    const props = ev?.props ?? ev ?? {};
    if (Object.values(props).some((v) => v === '[redacted]')) {
      rejectedEvents.redactedProp += 1;
      continue;
    }
    if (props.experiment !== experimentKey) {
      rejectedEvents.wrongExperimentKey += 1;
      continue;
    }
    const day = props.cohort_day;
    if (!isValidStrictCalendarDayStr(day)) {
      rejectedEvents.invalidCalendarDay += 1;
      continue;
    }
    if ((recruitStartDay && day < recruitStartDay) || (recruitEndDay && day > recruitEndDay)) {
      rejectedEvents.outOfRecruitWindow += 1;
      continue;
    }
    const arm = props.arm;
    if (arm !== 'control' && arm !== 'variant') continue;

    const d8Midnight = shanghaiMidnightUtcMs(addDaysShanghai(day, 8));
    const reconcileEndMs = d8Midnight + DAY_MS; // D9 00:00:00+08:00（排他上界）
    if (!Number.isFinite(cutoffMs) || cutoffMs < d8Midnight) {
      rejectedEvents.immatureCohort += 1;
      continue;
    }

    // 闭环 B07：统一校验粗粒度完成日证明 complete_day_delta ∈ [1..7] 与 day_bucket 跨午夜一致性
    const rawDelta = props.complete_day_delta;
    const completeDelta =
      typeof rawDelta === 'number'
        ? rawDelta
        : typeof rawDelta === 'string' && /^[1-7]$/.test(rawDelta.trim())
          ? Number(rawDelta.trim())
          : NaN;
    if (!Number.isInteger(completeDelta) || completeDelta < 1 || completeDelta > 7) {
      rejectedEvents.invalidOrMissingCompleteDelta += 1;
      continue;
    }
    if (!isConsistentStartBucketAndCompleteDelta(props.day_bucket, completeDelta)) {
      rejectedEvents.mismatchedDayBucket += 1;
      continue;
    }

    // 若同时存在精确完成时间（离线测试场景），二次校验其严格早于 D8 00:00
    if (Number.isFinite(ev?.completedAtMs) && ev.completedAtMs >= d8Midnight) {
      rejectedEvents.completedAtOrAfterD8 += 1;
      continue;
    }

    // 闭环 B07：必须存在有限接收时间 ev.ts / receivedAtMs，且采用排他上界 receivedAtMs >= D9 00:00:00 拒收！
    const receivedAtMs = Number.isFinite(ev?.receivedAtMs)
      ? ev.receivedAtMs
      : Number.isFinite(ev?.ts)
        ? ev.ts
        : NaN;
    if (!Number.isFinite(receivedAtMs)) {
      rejectedEvents.missingTimestamp += 1;
      continue;
    }
    if (receivedAtMs >= reconcileEndMs) {
      rejectedEvents.receivedAfterReconcileCutoff += 1;
      continue;
    }

    const bucket = ensureCohort(day);
    bucket.mature = true;
    if (arm === 'control') bucket.controlRevisit += 1;
    else bucket.variantRevisit += 1;

    const surface = props.revisit_surface === 'compare' ? 'compare' : 'home';
    bucket.bySurface[surface][arm] += 1;

    const bg = props.browser_group || 'other';
    if (!bucket.byBrowser[bg]) {
      bucket.byBrowser[bg] = { controlEnroll: 0, variantEnroll: 0, controlRevisit: 0, variantRevisit: 0 };
    }
    if (arm === 'control') bucket.byBrowser[bg].controlRevisit += 1;
    else bucket.byBrowser[bg].variantRevisit += 1;
  }

  let controlEnroll = 0;
  let variantEnroll = 0;
  let controlRevisit = 0;
  let variantRevisit = 0;
  const browserTotals = new Map();

  for (const c of cohorts.values()) {
    if (!c.mature) continue;
    if (c.controlRevisit > c.controlEnroll || c.variantRevisit > c.variantEnroll) {
      invalidReasons.push(
        `队列 ${c.cohortDay} 分子超过分母（control ${c.controlRevisit}/${c.controlEnroll}, variant ${c.variantRevisit}/${c.variantEnroll}）`,
      );
    }
    controlEnroll += c.controlEnroll;
    variantEnroll += c.variantEnroll;
    controlRevisit += c.controlRevisit;
    variantRevisit += c.variantRevisit;
    for (const [bg, st] of Object.entries(c.byBrowser)) {
      const acc = browserTotals.get(bg) ?? { controlEnroll: 0, variantEnroll: 0, controlRevisit: 0, variantRevisit: 0 };
      acc.controlEnroll += st.controlEnroll;
      acc.variantEnroll += st.variantEnroll;
      acc.controlRevisit += st.controlRevisit;
      acc.variantRevisit += st.variantRevisit;
      browserTotals.set(bg, acc);
    }
  }

  // 闭环 R5 P0-1 + R6 P0-2：汇总全桶（含护栏/诊断桶）预期外 [redacted] 与必填字段缺失/非法行，任意 >0 无条件 DATA_INVALID，绝不由健康证明豁免！
  const totalUnexpectedRedacted = Math.max(
    rejectedEvents.redactedProp,
    Number.isFinite(unexpectedRedactedCount) && unexpectedRedactedCount > 0 ? unexpectedRedactedCount : 0,
  );
  rejectedEvents.redactedProp = totalUnexpectedRedacted;
  if (totalUnexpectedRedacted > 0) {
    invalidReasons.push(`检测到 ${totalUnexpectedRedacted} 条含预期外 [redacted] 属性事件（覆盖 enroll/revisit/guardrail/diag 全桶）`);
  }
  const totalMissingRequiredFields =
    Number.isFinite(missingRequiredFieldCount) && missingRequiredFieldCount > 0 ? missingRequiredFieldCount : 0;
  rejectedEvents.missingOrMalformedRequiredField = totalMissingRequiredFields;
  if (totalMissingRequiredFields > 0) {
    invalidReasons.push(`检测到 ${totalMissingRequiredFields} 条缺少必填字段或枚举非法的留存事件行（严禁静默丢弃）`);
  }

  // 末批 D8 + 24h 冻结门禁（提前计算以便诊断、回访健康与护栏统一区分“未成熟观察期”与“成熟/冻结裁决期”）
  const finalBatchFreezeMs = isValidStrictCalendarDayStr(recruitEndDay)
    ? shanghaiMidnightUtcMs(addDaysShanghai(recruitEndDay, 9)) // D8 00:00 + 24h = D9 00:00
    : Infinity;
  const reachedFinalFreeze =
    Number.isFinite(cutoffMs) &&
    Number.isFinite(finalBatchFreezeMs) &&
    cutoffMs >= finalBatchFreezeMs &&
    isFrozen === true &&
    backfillPending !== true;

  const hasMatureCohorts = controlEnroll > 0 && variantEnroll > 0;
  const isImmatureObservationOnly = !hasMatureCohorts && !reachedFinalFreeze && isFrozen !== true;

  // 全量首次入组实时 SRM（覆盖招募期）+ 成熟分母 SRM
  const allEnrollSrm = srmTest(allControlEnroll, allVariantEnroll, 0.5);
  const matureSrm = srmTest(controlEnroll, variantEnroll, 0.5);
  if (allControlEnroll + allVariantEnroll > 0 && allEnrollSrm.pValue < srmPThreshold) {
    invalidReasons.push(`全量 retention_enroll SRM 触发熔断（p=${allEnrollSrm.pValue.toExponential(2)} < ${srmPThreshold}）`);
  } else if (controlEnroll + variantEnroll > 0 && matureSrm.pValue < srmPThreshold) {
    invalidReasons.push(`成熟 retention_enroll SRM 触发熔断（p=${matureSrm.pValue.toExponential(2)} < ${srmPThreshold}）`);
  }

  // 闭环 B02/B06/R5 P0-2：按 enroll / revisit（含双臂独立健康门禁） / 逐项 60m guardrail 独立核验越界、覆盖率、失败率与臂差
  let diagnosticsSummary = {
    available: false,
    source: 'none',
    controlAttempted: 0,
    variantAttempted: 0,
    controlExpiredUnknown: 0,
    variantExpiredUnknown: 0,
    controlExpiredRate: null,
    variantExpiredRate: null,
    enroll: { status: 'MISSING', controlAttempted: 0, variantAttempted: 0, controlExpiredUnknown: 0, variantExpiredUnknown: 0, controlExpiredRate: null, variantExpiredRate: null },
    revisit: { status: 'MISSING', controlAttempted: 0, variantAttempted: 0, controlExpiredUnknown: 0, variantExpiredUnknown: 0, controlExpiredRate: null, variantExpiredRate: null },
    guardrail: { status: 'MISSING', controlAttempted: 0, variantAttempted: 0, controlExpiredUnknown: 0, variantExpiredUnknown: 0, controlExpiredRate: null, variantExpiredRate: null },
  };

  const canonicalIds =
    Array.isArray(requiredGuardrailIds) && requiredGuardrailIds.length >= DEFAULT_L1_REQUIRED_GUARDRAILS.length
      ? requiredGuardrailIds
      : DEFAULT_L1_REQUIRED_GUARDRAILS;
  const effectiveRequiredIds = Array.from(new Set([...DEFAULT_L1_REQUIRED_GUARDRAILS, ...canonicalIds]));
  const providedById = new Map((guardrails ?? []).map((g) => [g?.id, g]));

  const evaluateChannelDiag = (label, sub, expectedC, expectedV, opts = {}) => {
    const cA = Number(sub?.controlAttempted ?? 0);
    const vA = Number(sub?.variantAttempted ?? 0);
    const cE = Number(sub?.controlExpiredUnknown ?? 0);
    const vE = Number(sub?.variantExpiredUnknown ?? 0);

    // 第一步：优先校验负值或 expired > attempted（含 0 尝试却有 500 过期！绝不可因 cA===0&&vA===0 提前放行）
    if (
      !Number.isFinite(cA) ||
      !Number.isFinite(vA) ||
      !Number.isFinite(cE) ||
      !Number.isFinite(vE) ||
      cA < 0 ||
      vA < 0 ||
      cE < 0 ||
      vE < 0 ||
      cE > cA ||
      vE > vA
    ) {
      invalidReasons.push(`可观测 ${label} 诊断计数越界（attempted=${cA}/${vA}, expired=${cE}/${vE}）`);
      return { status: 'OUT_OF_BOUNDS', controlAttempted: cA, variantAttempted: vA, controlExpiredUnknown: cE, variantExpiredUnknown: vE, controlExpiredRate: null, variantExpiredRate: null };
    }

    const hasBusiness = expectedC > 0 || expectedV > 0;
    if (cA === 0 && vA === 0) {
      if (opts.requireWhenZeroBusiness || hasBusiness) {
        invalidReasons.push(`缺少可观测 ${label} 传输尝试诊断分母（已有业务事件 ${expectedC}/${expectedV}，缺数据不得当零）`);
        return { status: 'MISSING', controlAttempted: 0, variantAttempted: 0, controlExpiredUnknown: 0, variantExpiredUnknown: 0, controlExpiredRate: null, variantExpiredRate: null };
      }
      if (opts.notYetMature) {
        return { status: 'NOT_YET_MATURE', controlAttempted: 0, variantAttempted: 0, controlExpiredUnknown: 0, variantExpiredUnknown: 0, controlExpiredRate: null, variantExpiredRate: null };
      }
      if (opts.requirePerArmHealthWhenZero) {
        const cOk = opts.skipControlHealth === true || opts.armHealthProof?.control === true;
        const vOk = opts.armHealthProof?.variant === true;
        if (!cOk || !vOk) {
          invalidReasons.push(`成熟队列 ${label} 双臂均为 0 且缺少结构化采集健康证明（禁止把通道静默当作零）`);
          return { status: 'MISSING_TELEMETRY', controlAttempted: 0, variantAttempted: 0, controlExpiredUnknown: 0, variantExpiredUnknown: 0, controlExpiredRate: null, variantExpiredRate: null };
        }
        return { status: 'VERIFIED_ZERO', controlAttempted: 0, variantAttempted: 0, controlExpiredUnknown: 0, variantExpiredUnknown: 0, controlExpiredRate: 0, variantExpiredRate: 0 };
      }
      return { status: 'NO_EVENTS', controlAttempted: 0, variantAttempted: 0, controlExpiredUnknown: 0, variantExpiredUnknown: 0, controlExpiredRate: null, variantExpiredRate: null };
    }

    // 第二步：按臂独立校验成熟零回访（闭环 R6 P0-1：即使 attempted>0 也绝不能替代成熟零回访的健康证明！）
    if (opts.requirePerArmHealthWhenZero && !opts.notYetMature) {
      const cSilent = !opts.skipControlHealth && expectedC === 0 && opts.armHealthProof?.control !== true;
      const vSilent = expectedV === 0 && opts.armHealthProof?.variant !== true;
      if (cSilent || vSilent) {
        invalidReasons.push(
          `成熟队列 ${label} 存在单臂零入账（business=${expectedC}/${expectedV}, attempted=${cA}/${vA}）且缺少该臂结构化采集健康证明`,
        );
        return {
          status: 'MISSING_TELEMETRY',
          controlAttempted: cA,
          variantAttempted: vA,
          controlExpiredUnknown: cE,
          variantExpiredUnknown: vE,
          controlExpiredRate: cA > 0 ? cE / cA : null,
          variantExpiredRate: vA > 0 ? vE / vA : null,
          controlUnexplainedDrop: Math.max(0, cA - expectedC - cE),
          variantUnexplainedDrop: Math.max(0, vA - expectedV - vE),
        };
      }
    }

    // 第三步：正向覆盖度校验（有业务事件但诊断分母严重不足，如 7560 入组却只有 2 条尝试诊断，必判失效）
    if ((expectedC > 0 && cA < Math.ceil(expectedC * 0.9)) || (expectedV > 0 && vA < Math.ceil(expectedV * 0.9))) {
      invalidReasons.push(
        `可观测 ${label} 诊断覆盖严重不足（attempted=${cA}/${vA} 远低于业务事件量 ${expectedC}/${expectedV}）`,
      );
      return {
        status: 'INCOMPLETE_COVERAGE',
        controlAttempted: cA,
        variantAttempted: vA,
        controlExpiredUnknown: cE,
        variantExpiredUnknown: vE,
        controlExpiredRate: cA > 0 ? cE / cA : null,
        variantExpiredRate: vA > 0 ? vE / vA : null,
        controlUnexplainedDrop: Math.max(0, cA - expectedC - cE),
        variantUnexplainedDrop: Math.max(0, vA - expectedV - vE),
      };
    }

    // 第四步：反向对账下界校验（闭环 R6 P0-1 + R7 P1-3：采用精确 BigInt 整数比率比较，彻底消除 3/200 vs 5/200 浮点误判！）
    const unexplainedC = Math.max(0, cA - expectedC - cE);
    const unexplainedV = Math.max(0, vA - expectedV - vE);
    const lossC = cE + unexplainedC;
    const lossV = vE + unexplainedV;
    const cR = cA > 0 ? cE / cA : 0;
    const vR = vA > 0 ? vE / vA : 0;
    const effectiveLossC = cA > 0 ? lossC / cA : 0;
    const effectiveLossV = vA > 0 ? lossV / vA : 0;

    const lossRateExceeded =
      exceedsRatePctBigInt(lossC, cA, 3) ||
      exceedsRatePctBigInt(lossV, vA, 3) ||
      exceedsRateDiffPctBigInt(lossC, cA, lossV, vA, 1);

    if (!opts.skipReverseReconciliation && (unexplainedC > 0 || unexplainedV > 0) && lossRateExceeded) {
      invalidReasons.push(
        `可观测 ${label} 反向对账发现无法解释的业务丢失下界（control 缺口 ${unexplainedC}/${cA}，variant 缺口 ${unexplainedV}/${vA}，合并损失率 ${(effectiveLossC * 100).toFixed(2)}%/${(effectiveLossV * 100).toFixed(2)}% 超红线）`,
      );
      return {
        status: 'UNEXPLAINED_DROP',
        controlAttempted: cA,
        variantAttempted: vA,
        controlExpiredUnknown: cE,
        variantExpiredUnknown: vE,
        controlExpiredRate: cA > 0 ? cR : null,
        variantExpiredRate: vA > 0 ? vR : null,
        controlUnexplainedDrop: unexplainedC,
        variantUnexplainedDrop: unexplainedV,
        controlUnexplainedRate: cA > 0 ? unexplainedC / cA : null,
        variantUnexplainedRate: vA > 0 ? unexplainedV / vA : null,
      };
    }

    const expiredRateExceeded =
      exceedsRatePctBigInt(cE, cA, 3) ||
      exceedsRatePctBigInt(vE, vA, 3) ||
      exceedsRateDiffPctBigInt(cE, cA, vE, vA, 1);

    if (expiredRateExceeded) {
      invalidReasons.push(
        `可观测 ${label} expired_unknown 率超红线（control=${(cR * 100).toFixed(2)}%, variant=${(vR * 100).toFixed(2)}%）`,
      );
      return {
        status: 'EXCEEDED',
        controlAttempted: cA,
        variantAttempted: vA,
        controlExpiredUnknown: cE,
        variantExpiredUnknown: vE,
        controlExpiredRate: cA > 0 ? cR : null,
        variantExpiredRate: vA > 0 ? vR : null,
        controlUnexplainedDrop: unexplainedC,
        variantUnexplainedDrop: unexplainedV,
        controlUnexplainedRate: cA > 0 ? unexplainedC / cA : null,
        variantUnexplainedRate: vA > 0 ? unexplainedV / vA : null,
      };
    }

    return {
      status: 'OK',
      controlAttempted: cA,
      variantAttempted: vA,
      controlExpiredUnknown: cE,
      variantExpiredUnknown: vE,
      controlExpiredRate: cA > 0 ? cR : null,
      variantExpiredRate: vA > 0 ? vR : null,
      controlUnexplainedDrop: unexplainedC,
      variantUnexplainedDrop: unexplainedV,
      controlUnexplainedRate: cA > 0 ? unexplainedC / cA : null,
      variantUnexplainedRate: vA > 0 ? unexplainedV / vA : null,
    };
  };

  if (!expiredUnknownDiagnostics || typeof expiredUnknownDiagnostics !== 'object') {
    invalidReasons.push('缺少可观测传输尝试与 expired_unknown 分母诊断（缺数据不得当零）');
  } else {
    const enrollDiag = evaluateChannelDiag(
      'enroll',
      expiredUnknownDiagnostics,
      allControlEnroll,
      allVariantEnroll,
      {
        requireWhenZeroBusiness: true,
        // 观察期排除未满重试截止的在途项；成熟/冻结队列零在途项严格反向对账
        skipReverseReconciliation: isImmatureObservationOnly,
      },
    );
    const revisitDiag = evaluateChannelDiag(
      'revisit',
      expiredUnknownDiagnostics.revisit,
      controlRevisit,
      variantRevisit,
      {
        notYetMature: isImmatureObservationOnly,
        requirePerArmHealthWhenZero: hasMatureCohorts && !isImmatureObservationOnly,
        armHealthProof: verifiedHealthProof.revisit,
        skipReverseReconciliation: isImmatureObservationOnly,
      },
    );

    // 闭环 R5 P0-2 + R6 P0-1：当存在按指标分桶的护栏诊断时，逐项对 7 个必需 60m 护栏独立核验覆盖率、反向对账下界与失败率
    const rawGuardrailDiag = expiredUnknownDiagnostics.guardrail;
    const perIdDiags = rawGuardrailDiag?.byGuardrailId;
    let guardrailDiag;
    if (perIdDiags && typeof perIdDiags === 'object') {
      const perGuardrailSummaries = {};
      let sumCA = 0;
      let sumVA = 0;
      let sumCE = 0;
      let sumVE = 0;
      let sumCU = 0;
      let sumVU = 0;
      let hasComputedCU = false;
      let hasComputedVU = false;
      let worstStatus = isImmatureObservationOnly ? 'NOT_YET_MATURE' : 'OK';
      const severity = {
        OUT_OF_BOUNDS: 6,
        UNEXPLAINED_DROP: 6,
        MISSING: 5,
        MISSING_TELEMETRY: 5,
        INCOMPLETE_COVERAGE: 4,
        EXCEEDED: 3,
        NOT_YET_MATURE: 2,
        VERIFIED_ZERO: 1,
        NO_EVENTS: 1,
        OK: 0,
      };
      for (const reqId of effectiveRequiredIds) {
        if (runType === 'aa_validation' && reqId === 'l1_auto_disable_60m') continue;
        const g = providedById.get(reqId);
        const expC = Number.isFinite(g?.controlHits) && g.controlHits > 0 ? g.controlHits : 0;
        const expV = Number.isFinite(g?.variantHits) && g.variantHits > 0 ? g.variantHits : 0;
        const sub = perIdDiags[reqId];
        const res = evaluateChannelDiag(`guardrail:${reqId}`, sub, expC, expV, {
          notYetMature: isImmatureObservationOnly,
          skipReverseReconciliation: isImmatureObservationOnly,
        });
        perGuardrailSummaries[reqId] = res;
        sumCA += res.controlAttempted;
        sumVA += res.variantAttempted;
        sumCE += res.controlExpiredUnknown;
        sumVE += res.variantExpiredUnknown;
        if (Number.isFinite(res.controlUnexplainedDrop)) {
          sumCU += res.controlUnexplainedDrop;
          hasComputedCU = true;
        }
        if (Number.isFinite(res.variantUnexplainedDrop)) {
          sumVU += res.variantUnexplainedDrop;
          hasComputedVU = true;
        }
        if ((severity[res.status] ?? 0) > (severity[worstStatus] ?? 0)) {
          worstStatus = res.status;
        }
      }
      if (Number(rawGuardrailDiag.unscopedGuardrailCount ?? 0) > 0 && hasMatureCohorts) {
        invalidReasons.push(
          `检测到 ${rawGuardrailDiag.unscopedGuardrailCount} 条缺少 guardrail_kind/guardrail_window 的未归属护栏诊断`,
        );
        worstStatus = 'INCOMPLETE_COVERAGE';
      }
      guardrailDiag = {
        status: worstStatus,
        controlAttempted: sumCA,
        variantAttempted: sumVA,
        controlExpiredUnknown: sumCE,
        variantExpiredUnknown: sumVE,
        controlExpiredRate: sumCA > 0 ? sumCE / sumCA : null,
        variantExpiredRate: sumVA > 0 ? sumVE / sumVA : null,
        controlUnexplainedDrop: hasComputedCU ? sumCU : null,
        variantUnexplainedDrop: hasComputedVU ? sumVU : null,
        controlUnexplainedRate: hasComputedCU && sumCA > 0 ? sumCU / sumCA : null,
        variantUnexplainedRate: hasComputedVU && sumVA > 0 ? sumVU / sumVA : null,
        byGuardrailId: perGuardrailSummaries,
      };
    } else {
      const totalObservedGuardrailControlHits = (guardrails ?? []).reduce(
        (s, g) => s + (Number.isFinite(g?.controlHits) && g.controlHits > 0 ? g.controlHits : 0),
        0,
      );
      const totalObservedGuardrailVariantHits = (guardrails ?? []).reduce(
        (s, g) => s + (Number.isFinite(g?.variantHits) && g.variantHits > 0 ? g.variantHits : 0),
        0,
      );
      guardrailDiag = evaluateChannelDiag(
        'guardrail',
        rawGuardrailDiag,
        totalObservedGuardrailControlHits,
        totalObservedGuardrailVariantHits,
        { notYetMature: isImmatureObservationOnly },
      );
    }

    diagnosticsSummary = {
      available: enrollDiag.status !== 'MISSING',
      source: expiredUnknownDiagnostics.source ?? 'injected',
      controlAttempted: enrollDiag.controlAttempted,
      variantAttempted: enrollDiag.variantAttempted,
      controlExpiredUnknown: enrollDiag.controlExpiredUnknown,
      variantExpiredUnknown: enrollDiag.variantExpiredUnknown,
      controlExpiredRate: enrollDiag.controlExpiredRate,
      variantExpiredRate: enrollDiag.variantExpiredRate,
      enroll: enrollDiag,
      revisit: revisitDiag,
      guardrail: guardrailDiag,
    };
  }

  // 闭环 B02 + R5 P1-2：逐项、逐臂独立验证必需硬护栏可测证据（仅认观测命中或裁决边界校验通过的结构化证明，绝不接受裸布尔值！）
  const healthyById = verifiedHealthProof.guardrails ?? {};

  const guardrailResults = [];
  let anyGuardrailUnmeasurable = false;
  let anyGuardrailMissingTelemetry = false;
  let anyGuardrailHarm = false;
  let allGuardrailsPass = true;

  for (const reqId of effectiveRequiredIds) {
    const g = providedById.get(reqId);
    const expectedDir = CANONICAL_L1_GUARDRAIL_DIRECTIONS[reqId];

    // 结构性不适用：A/A 两臂均无自动留档与停用入口，auto_disable 标为 NOT_APPLICABLE
    if (runType === 'aa_validation' && reqId === 'l1_auto_disable_60m') {
      guardrailResults.push({
        id: reqId,
        label: L1_GUARDRAIL_LABELS[reqId] ?? reqId,
        direction: expectedDir ?? 'lower_is_better',
        margin: g?.margin ?? 0.01,
        measurable: false,
        status: 'NOT_APPLICABLE',
        nonInferiorityStatus: 'NOT_APPLICABLE',
      });
      continue;
    }

    // 招募期尚未有任何队列满 D8 成熟：记为 NOT_YET_MATURE 继续 OBSERVING，不误判 DATA_INVALID
    if (isImmatureObservationOnly) {
      allGuardrailsPass = false;
      guardrailResults.push({
        id: reqId,
        label: L1_GUARDRAIL_LABELS[reqId] ?? reqId,
        direction: g?.direction ?? expectedDir ?? 'higher_is_better',
        margin: g?.margin ?? 0,
        measurable: false,
        status: 'NOT_YET_MATURE',
        nonInferiorityStatus: 'NOT_YET_MATURE',
      });
      continue;
    }

    const invalidBounds =
      !g ||
      g.measurable === false ||
      (g.direction !== 'higher_is_better' && g.direction !== 'lower_is_better') ||
      (expectedDir && g.direction !== expectedDir) ||
      !Number.isFinite(g.margin) ||
      g.margin <= 0 ||
      !Number.isFinite(g.controlTotal) ||
      !Number.isFinite(g.variantTotal) ||
      !Number.isFinite(g.controlHits) ||
      !Number.isFinite(g.variantHits) ||
      g.controlTotal <= 0 ||
      g.variantTotal <= 0 ||
      g.controlHits < 0 ||
      g.variantHits < 0 ||
      g.controlHits > g.controlTotal ||
      g.variantHits > g.variantTotal;

    if (invalidBounds) {
      anyGuardrailUnmeasurable = true;
      allGuardrailsPass = false;
      guardrailResults.push({
        id: reqId,
        label: L1_GUARDRAIL_LABELS[reqId] ?? reqId,
        direction: g?.direction ?? expectedDir ?? 'higher_is_better',
        margin: g?.margin ?? 0,
        measurable: false,
        status: 'UNMEASURABLE',
        nonInferiorityStatus: 'UNMEASURABLE',
      });
      continue;
    }

    // 闭环 B02/R5 P1-2：仅认逐项、逐臂观测命中或经裁决边界 validateGuardrailHealthProof 校验通过的结构化证明，彻底拒绝裸布尔值！
    const proof = healthyById[reqId] ?? null;
    const isVariantOnlyStructural = reqId === 'l1_auto_disable_60m';
    const controlEvidenced = isVariantOnlyStructural
      ? true
      : g.controlHits > 0 || proof?.control === true;
    const variantEvidenced = g.variantHits > 0 || proof?.variant === true;
    const hasPerGuardrailEvidence = controlEvidenced && variantEvidenced;

    if (!hasPerGuardrailEvidence) {
      anyGuardrailMissingTelemetry = true;
      allGuardrailsPass = false;
      guardrailResults.push({
        id: g.id,
        label: L1_GUARDRAIL_LABELS[g.id] ?? g.id,
        direction: g.direction,
        decisionRole: 'required_guardrail',
        nonInferiorityMargin: g.margin,
        margin: g.margin,
        measurable: false,
        status: 'MISSING_TELEMETRY',
        nonInferiorityStatus: 'MISSING_TELEMETRY',
        control: { hits: g.controlHits, total: g.controlTotal, rate: g.controlHits / g.controlTotal },
        variant: { hits: g.variantHits, total: g.variantTotal, rate: g.variantHits / g.variantTotal },
      });
      continue;
    }

    const test = twoProportionTest(g.controlHits, g.controlTotal, g.variantHits, g.variantTotal, {
      direction: g.direction,
      nonInferiorityMargin: g.margin,
    });
    if (test.nonInferiorityStatus === 'HARM') {
      anyGuardrailHarm = true;
      allGuardrailsPass = false;
    } else if (test.nonInferiorityStatus !== 'PASS') {
      allGuardrailsPass = false;
    }
    guardrailResults.push({
      id: g.id,
      label: L1_GUARDRAIL_LABELS[g.id] ?? g.id,
      direction: g.direction,
      decisionRole: 'required_guardrail',
      nonInferiorityMargin: g.margin,
      margin: g.margin,
      measurable: true,
      status: test.nonInferiorityStatus,
      nonInferiorityStatus: test.nonInferiorityStatus,
      control: test.control,
      variant: test.variant,
      diff: test.diff,
      ci95: test.ci95,
      oneSided95Lower: test.oneSided95Lower,
      oneSided95Upper: test.oneSided95Upper,
      pValue: test.pValue,
    });
  }

  const guardrailTelemetryStatus = isImmatureObservationOnly
    ? 'NOT_YET_MATURE'
    : anyGuardrailUnmeasurable
      ? 'UNMEASURABLE'
      : anyGuardrailMissingTelemetry
        ? 'MISSING_PER_GUARDRAIL_TELEMETRY'
        : 'HEALTHY';

  if (!isImmatureObservationOnly) {
    if (anyGuardrailUnmeasurable) {
      invalidReasons.push('存在缺失、方向错配、越界或不可测量的必需硬护栏（缺失/无法测量绝不得默认通过）');
    }
    if (anyGuardrailMissingTelemetry) {
      invalidReasons.push('存在缺少逐项/逐臂采集证据的必需硬护栏（单条其他护栏事件不可替代缺失项通过）');
    }
  }

  const primaryTest =
    controlEnroll > 0 && variantEnroll > 0
      ? twoProportionTest(controlRevisit, controlEnroll, variantRevisit, variantEnroll, {
          direction: 'higher_is_better',
          nonInferiorityMargin: 0,
        })
      : null;

  const sampleSufficient =
    controlEnroll >= targetSamplePerArm && variantEnroll >= targetSamplePerArm;

  // 实时事故安全回退完全独立于终点非劣 HARM，且不受 DATA_INVALID 阻断
  const realtimeIncident = evaluateRealtimeSafetyIncident(realtimeSafetyMetrics);
  const realtimeSafetyRollbackTriggered = realtimeIncident.triggered;

  // A/A 分层异常核查（闭环 P1-2：同时检验按招募自然日分层与按浏览器分层，防 D0 400:0 / D1 0:400 相互抵消！）
  let aaStratumAnomaly = false;
  const stratumByDay = [];
  for (const [day, st] of [...allEnrollByDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const total = st.control + st.variant;
    if (total < 20) {
      stratumByDay.push({ day, control: st.control, variant: st.variant, status: 'UNKNOWN_LOW_SAMPLE', pValue: null });
    } else {
      const dsrm = srmTest(st.control, st.variant, 0.5);
      const anomaly = dsrm.pValue < 0.01;
      if (anomaly) aaStratumAnomaly = true;
      stratumByDay.push({ day, control: st.control, variant: st.variant, status: anomaly ? 'FAIL' : 'PASS', pValue: dsrm.pValue });
    }
  }
  const stratumByBrowser = [];
  for (const [bg, st] of [...allEnrollByBrowser.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const total = st.control + st.variant;
    if (total < 20) {
      stratumByBrowser.push({ browserGroup: bg, control: st.control, variant: st.variant, status: 'UNKNOWN_LOW_SAMPLE', pValue: null });
    } else {
      const bsrm = srmTest(st.control, st.variant, 0.5);
      const anomaly = bsrm.pValue < 0.01;
      if (anomaly) aaStratumAnomaly = true;
      stratumByBrowser.push({ browserGroup: bg, control: st.control, variant: st.variant, status: anomaly ? 'FAIL' : 'PASS', pValue: bsrm.pValue });
    }
  }
  const aaIntegrityViolations =
    rejectedEvents.mismatchedDayBucket +
    rejectedEvents.invalidOrMissingCompleteDelta +
    rejectedEvents.missingTimestamp +
    rejectedEvents.completedAtOrAfterD8 +
    rejectedEvents.invalidCalendarDay +
    rejectedEvents.outOfRecruitWindow +
    rejectedEvents.redactedProp;

  let verdict = 'OBSERVING';
  if (invalidReasons.length > 0) {
    verdict = 'DATA_INVALID';
  } else if (realtimeSafetyRollbackTriggered) {
    verdict = 'KILL_INCIDENT';
  } else if (backfillPending === true) {
    verdict = runType === 'aa_validation' ? 'AA_OBSERVING' : 'OBSERVING';
  } else if (!reachedFinalFreeze) {
    verdict = runType === 'aa_validation' ? 'AA_OBSERVING' : 'OBSERVING';
  } else if (runType === 'aa_validation') {
    const aaSampleOk =
      controlEnroll >= aaMinSamplePerArm && variantEnroll >= aaMinSamplePerArm;
    // 闭环 R5 P0-2：A/A 必须两臂均存在真实可观测回访基线，零回访无基线不得 AA_PASS！
    const aaHasObservableBaseline = controlRevisit > 0 && variantRevisit > 0;
    const aaOk =
      aaSampleOk &&
      aaHasObservableBaseline &&
      aaIntegrityViolations === 0 &&
      !aaStratumAnomaly &&
      !anyGuardrailHarm &&
      !anyGuardrailUnmeasurable &&
      !anyGuardrailMissingTelemetry &&
      primaryTest !== null &&
      Math.abs(primaryTest.diff) <= 0.01 &&
      primaryTest.ci95[0] <= 0 &&
      primaryTest.ci95[1] >= 0 &&
      primaryTest.pValue >= 0.05 &&
      allEnrollSrm.pValue >= 0.05;
    verdict = aaOk ? 'AA_PASS' : 'AA_FAIL';
  } else if (anyGuardrailHarm) {
    verdict = 'HARM';
  } else if (
    sampleSufficient &&
    allGuardrailsPass &&
    primaryTest &&
    primaryTest.ci95[0] > 0 &&
    primaryTest.pValue < 0.05 &&
    primaryTest.diff >= minimumBusinessLift
  ) {
    verdict = runType === 'exploratory' ? 'EXPLORATORY_POSITIVE' : 'WIN';
  } else if (
    sampleSufficient &&
    allGuardrailsPass &&
    primaryTest &&
    (primaryTest.diff <= 0 || primaryTest.ci95[1] < minimumBusinessLift)
  ) {
    verdict = 'NO_LIFT';
  } else {
    verdict = 'INCONCLUSIVE';
  }

  return {
    experimentKey,
    runType,
    preRegistration,
    verdict,
    allowAutoAdvance: false,
    reachedFinalFreeze,
    finalBatchFreezeMs,
    realtimeSafety: realtimeIncident,
    realtimeSafetyRollbackTriggered,
    realtimeSafetyReasons: realtimeIncident.reasons,
    invalidReasons,
    sampleSufficient,
    srm: allEnrollSrm,
    matureSrm,
    stratumChecks: {
      byDay: stratumByDay,
      byBrowser: stratumByBrowser,
      anyAnomaly: aaStratumAnomaly,
    },
    diagnosticsSummary,
    guardrailTelemetryStatus,
    primary: primaryTest,
    guardrails: guardrailResults,
    rejectedEvents,
    allEnrollTotals: { controlEnroll: allControlEnroll, variantEnroll: allVariantEnroll },
    matureTotals: { controlEnroll, variantEnroll, controlRevisit, variantRevisit },
    cohorts: [...cohorts.values()].sort((a, b) => a.cohortDay.localeCompare(b.cohortDay)),
  };
}

/**
 * 供 scripts/ab-report.mjs 增量与冻结 CLI 直接调用的 L1 跨日留存报表适配器（闭环 B01 + B02）：
 * - 使用可靠数据截止 W（reliableCutoffMs）而非 scheduledRunMs 判定成熟；
 * - 独立从真实 3h 缓存事件桶聚合 realtimeSafety（不受主指标 DATA_INVALID 阻断）；
 * - 强制调用 validatePreRegistration 与 7 项独立必需护栏，按同一有效成熟入组日集合计算护栏；
 * - 绝不读取 spec.expiredUnknownDiagnostics 冒充实时诊断，仅取真实 retention_diag 事件桶或显式测试注入；
 * - WIN 保留人工放行（READY_FOR_MANUAL_REVIEW），绝不映射为可执行的 SHIP_VARIANT。
 */
export function evaluateCohortRetentionForReport(spec, eventsByName, options = {}) {
  const reliableCutoffMs = Number.isFinite(options.reliableCutoffMs)
    ? options.reliableCutoffMs
    : Number.isFinite(options.scheduledRunMs)
      ? options.scheduledRunMs - 5 * 60_000
      : Date.now() - 5 * 60_000;

  const enrollEvents = eventsByName?.retention_enroll ?? [];
  const revisitEvents = eventsByName?.retention_revisit ?? [];
  const guardrailEvents = eventsByName?.retention_guardrail ?? [];
  const diagEvents = eventsByName?.retention_diag ?? [];

  const hbSpec = options.runtimeConfig?.experiments?.home_baseline;
  const isFrozen =
    options.backfillPending !== true &&
    (options.isFinalEndpoint === true ||
      ((hbSpec?.mode === 'aa' || hbSpec?.mode === 'ab') &&
        hbSpec?.phase === 'reconciling' &&
        isValidStrictCalendarDayStr(spec.recruitEndDay) &&
        reliableCutoffMs >= shanghaiMidnightUtcMs(addDaysShanghai(spec.recruitEndDay, 9))));

  // 按与主指标完全相同的有效成熟入组日集合统计分母与护栏命中（闭环 B02）
  const matureCohortDays = new Set();
  let matureControlDenom = 0;
  let matureVariantDenom = 0;

  for (const ev of enrollEvents) {
    const p = ev?.props ?? {};
    if (Object.values(p).some((v) => v === '[redacted]')) continue;
    if (p.experiment !== spec.experimentKey) continue;
    const day = p.cohort_day;
    if (!isValidStrictCalendarDayStr(day)) continue;
    if (spec.recruitStartDay && day < spec.recruitStartDay) continue;
    if (spec.recruitEndDay && day > spec.recruitEndDay) continue;
    const d8Midnight = shanghaiMidnightUtcMs(addDaysShanghai(day, 8));
    if (reliableCutoffMs < d8Midnight) continue;
    matureCohortDays.add(day);
    if (p.arm === 'control') matureControlDenom += 1;
    else if (p.arm === 'variant') matureVariantDenom += 1;
  }

  const declaredGuardrailById = new Map((spec.guardrails ?? []).map((g) => [g?.id, g]));
  let totalValidGuardrailEvents = 0;

  const guardrailsInput = DEFAULT_L1_REQUIRED_GUARDRAILS.map((reqId) => {
    const declared = declaredGuardrailById.get(reqId);
    const target = L1_GUARDRAIL_KIND_MAP[reqId];
    if (!declared || !target) {
      return {
        id: reqId,
        direction: declared?.direction ?? CANONICAL_L1_GUARDRAIL_DIRECTIONS[reqId],
        margin: declared?.nonInferiorityMargin ?? 0,
        measurable: false,
      };
    }
    let cHits = 0;
    let vHits = 0;
    for (const ev of guardrailEvents) {
      const p = ev?.props ?? {};
      if (Object.values(p).some((v) => v === '[redacted]')) continue;
      if (
        p.experiment === spec.experimentKey &&
        p.guardrail_kind === target.kind &&
        p.guardrail_window === target.win &&
        matureCohortDays.has(p.cohort_day)
      ) {
        totalValidGuardrailEvents += 1;
        if (p.arm === 'control') cHits += 1;
        else if (p.arm === 'variant') vHits += 1;
      }
    }
    return {
      id: reqId,
      direction: declared.direction,
      margin: declared.nonInferiorityMargin,
      controlHits: cHits,
      controlTotal: matureControlDenom,
      variantHits: vHits,
      variantTotal: matureVariantDenom,
      measurable:
        matureControlDenom > 0 &&
        matureVariantDenom > 0 &&
        cHits <= matureControlDenom &&
        vHits <= matureVariantDenom,
    };
  });

  // 闭环 R5 P0-1 + R6 P0-2：分流前先对本批全部 4 桶（enroll/revisit/guardrail/diag）统一做预期外 [redacted] 与必填字段完整性核验
  const bucketIntegrity = validateRetentionBucketsIntegrity(spec, eventsByName);

  // 独立实时 3h 事故输入：优先使用调用方显式传入的真实实时度量，否则从真实缓存桶按 W-3h..W 聚合
  const realtimeSafetyMetrics =
    options.realtimeSafetyMetrics ??
    buildRealtimeSafetyMetricsFromEvents(spec, eventsByName, reliableCutoffMs);

  // 匿名投递诊断：禁止从静态 spec 读取！严格按同一成熟入组日集合与逐项 60m 护栏归因（闭环 R5 P0-2）
  const expiredUnknownDiagnostics =
    options.expiredUnknownDiagnostics ??
    buildExpiredUnknownDiagnosticsFromEvents(spec, diagEvents, { matureCohortDays });

  const evalRes = evaluateCohortRetentionExperiment({
    spec,
    experimentKey: spec.experimentKey,
    runId: spec.runId,
    runType: spec.runType ?? 'confirmatory',
    recruitStartDay: spec.recruitStartDay,
    recruitEndDay: spec.recruitEndDay,
    cutoffMs: reliableCutoffMs,
    isFrozen,
    backfillPending: options.backfillPending === true,
    minimumBusinessLift: spec.primary?.minimumBusinessLift ?? 0.015,
    targetSamplePerArm: spec.targetSamplePerArm ?? 3780,
    enrollEvents,
    revisitEvents,
    guardrails: guardrailsInput,
    requiredGuardrailIds: DEFAULT_L1_REQUIRED_GUARDRAILS,
    guardrailHealthProof: options.guardrailHealthProof ?? null,
    unexpectedRedactedCount: bucketIntegrity.redactedCount,
    missingRequiredFieldCount: bucketIntegrity.missingOrMalformedCount,
    expiredUnknownDiagnostics,
    rollbackInterrupted: Boolean(options.rollbackInterrupted),
    dataIntegrityOk: options.dataIntegrityOk !== false,
    dataIntegrityErrors: options.dataIntegrityErrors ?? [],
    realtimeSafetyMetrics,
    runtimeConfig: options.runtimeConfig ?? null,
    runtimeConfigError: options.runtimeConfigError ?? null,
    requireNativeV2Config: true,
  });

  const decisionStateMap = {
    DATA_INVALID: 'GATE_FAIL',
    KILL_INCIDENT: 'KILL_INCIDENT',
    HARM: 'CLOSED_KEEP_CONTROL',
    WIN: 'READY_FOR_MANUAL_REVIEW',
    NO_LIFT: 'CLOSED_KEEP_CONTROL',
    INCONCLUSIVE: 'INCONCLUSIVE',
    OBSERVING: 'OBSERVING',
    AA_OBSERVING: 'OBSERVING',
    AA_PASS: 'AA_PASS',
    AA_FAIL: 'GATE_FAIL',
    EXPLORATORY_POSITIVE: 'EXPLORATORY_OBSERVATION',
  };

  const gate0Status =
    evalRes.invalidReasons.length > 0
      ? 'GATE_FAIL'
      : options.backfillPending === true
        ? 'GATE_PENDING'
        : 'GATE_PASS';

  const decisionState = evalRes.realtimeSafetyRollbackTriggered
    ? 'KILL_INCIDENT'
    : options.backfillPending === true && evalRes.invalidReasons.length === 0
      ? 'GATE_PENDING'
      : decisionStateMap[evalRes.verdict] ?? 'OBSERVING';

  const primaryRaw = evalRes.primary
    ? {
        id: 'd1_d7_cohort_retention',
        label: 'D1–D7 跨日实时完检率',
        decisionRole: 'primary',
        direction: 'higher_is_better',
        nonInferiorityMargin: null,
        minimumBusinessLift: spec.primary?.minimumBusinessLift ?? 0.015,
        rejectedBatchMismatch: evalRes.rejectedEvents.wrongExperimentKey,
        control: evalRes.primary.control,
        variant: evalRes.primary.variant,
        diff: evalRes.primary.diff,
        relLift: evalRes.primary.relLift ?? null,
        ci95: evalRes.primary.ci95,
        oneSided95Lower: evalRes.primary.oneSided95Lower ?? null,
        oneSided95Upper: evalRes.primary.oneSided95Upper ?? null,
        pValue: evalRes.primary.pValue,
        harmPValue: null,
        nonInferiorityStatus: null,
      }
    : null;

  const primarySanitized = primaryRaw
    ? redactMetricForPublicReport(primaryRaw, SMALL_CELL_THRESHOLD)
    : null;

  return {
    id: spec.id,
    name: spec.name ?? 'L1 自动留作对照',
    experimentKey: spec.experimentKey,
    runId: spec.runId,
    runType: spec.runType ?? 'confirmatory',
    cohortScope: spec.cohortScope ?? null,
    metricMode: 'cohort_day_retention',
    preRegistration: evalRes.preRegistration,
    canShip: false,
    allowAutoAdvance: false,
    decisionState,
    decisionReason:
      evalRes.invalidReasons.length > 0
        ? evalRes.invalidReasons.join('；')
        : evalRes.realtimeSafetyRollbackTriggered
          ? `实时事故回退：${evalRes.realtimeSafetyReasons.join('；')}`
          : options.backfillPending === true
            ? '缓存仍在回填中（GATE_PENDING），暂不判胜负'
            : `跨日留存裁决=${evalRes.verdict}`,
    publicDecisionReason: decisionState,
    gate0: {
      status: gate0Status,
      reasons: evalRes.invalidReasons,
      srm: evalRes.srm,
      attachmentByEvent: [],
      runtimeConfigVerificationStatus:
        evalRes.invalidReasons.some((r) => r.includes('原生 v2')) ? 'FAILED' : 'VERIFIED',
    },
    realtimeSafety: evalRes.realtimeSafety,
    sample: {
      cumulativeEnrolled: {
        control: evalRes.allEnrollTotals.controlEnroll,
        variant: evalRes.allEnrollTotals.variantEnroll,
      },
      cumulativeMatured: {
        control: evalRes.matureTotals.controlEnroll,
        variant: evalRes.matureTotals.variantEnroll,
        targetPerArm: spec.targetSamplePerArm ?? 3780,
      },
    },
    primary: primaryRaw,
    guardrails: evalRes.guardrails,
    metrics: primarySanitized ? [primarySanitized] : [],
    manualGates: [
      '确认 C1 已独立收口且原生 v2 配置核对无误',
      '确认末批满 D8 00:00 + 24h 对账冻结后再人工复核裁决（严禁自动放量）',
    ],
    cohortRetention: evalRes,
  };
}
