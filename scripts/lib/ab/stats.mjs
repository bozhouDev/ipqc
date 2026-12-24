/**
 * IPQC AB 实验统计引擎与互斥终局状态机（严格实现 v5 方案第三、四、七节，
 * 修复 P0-R2-05/06/07/08/09/11：
 * - 稀疏非劣恶化检验采用分支定界随机占优保守上界（Chan & Zhang Z_FM 排序），数学上保证 >= 真实上确界；
 * - 确认期必检全部决策指标的缺失/旧批/冲突批次附着完整性，支持核对运行时配置一致性；
 * - 公开报告严格白名单脱敏，完整拦截 <5 正向与互补小样本及一切含精确小样本数字的诊断文本）。
 * 纯 ESM、零外部依赖。
 */

import {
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
    fetchStats: report.fetchStats ?? null,
    experiments: (report.experiments ?? []).map((exp) => {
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

  if (report.siteStats) {
    lines.push(`## 一、站内基础流量快照（本 ${windowHours}h 窗，不乘换算预测月访问）`);
    lines.push('');
    lines.push(
      `- Umami \`stats\`（含 pageview 口径）：访问 **${report.siteStats.visits}** · 匿名访客 **${report.siteStats.visitors}** · PV **${report.siteStats.pageviews}**（与自定义事件去重会话分开解释）`,
    );
    lines.push('');
  }

  lines.push('## 二、实验体检与描述性对照');
  lines.push('');

  for (const exp of report.experiments) {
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
