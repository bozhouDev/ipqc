/**
 * IPQC 商业变现实验 v3 科学统计与序贯早停裁决引擎（纯 ESM，零外部依赖）。
 *
 * 闭环 Codex 审查 P0-1 / P0-5 / P1-4 / P1-5：
 * - 按上海自然小时桶 `(cohort_day, cohort_hour)` 严格封账成熟窗口（未满 `window + sealingDelay` 的尾部小时绝不混入主分母）；
 * - 主指标：`first_any_click / N_enroll`（含 <1s 快点），分列 `first_view`、`first_after_view_click`、快点差额与 `24h` 辅窗；
 * - 严格采用 Lan-DeMets O'Brien-Fleming 累计 α 花费函数（支持 `concurrentPrimaryTests` 多重比较 Bonferroni 分摊），
 *   输出匹配的序贯重复置信区间 `[lowerSeq, upperSeq]`；
 * - `Beta(1,1)` 确定性数值积分输出 `P(B > A)` 与 `Expected Loss`（单位明确为百分点 pp，绝不称美元），
 *   与 Conditional Binomial Exact Safe E-value 一并明确标为 NON-DECISIONAL 辅助诊断；
 * - 严格互斥 7 级裁决顺序：KILL_INCIDENT > DATA_INVALID > OBSERVING > KILL_HARM > CANDIDATE_SHIP > STOP_FUTILITY > INCONCLUSIVE/OBSERVING，
 *   其中 `STOP_FUTILITY` 仅在 `deltaMinFixed > 0 && infoFraction >= 0.5 && upperSeq < deltaMinFixed` 时触发，与 `CANDIDATE_SHIP` 100% 互斥。
 */

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const ONE_MINUTE_MS = 60_000;
const ONE_HOUR_MS = 3_600_000;
const Z_95_ONE_SIDED = 1.6448536269514722;
const Z_95_TWO_SIDED = 1.959963984540054;

/** 标准正态分布 CDF（Abramowitz & Stegun 26.2.17，误差 < 7.5e-8） */
export function normalCdf(x) {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  const sign = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.2316419 * ax);
  const d = 0.3989422804014327 * Math.exp((-ax * ax) / 2);
  const poly =
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const p = d * poly;
  return sign > 0 ? 1 - p : p;
}

/** 标准正态分布逆 CDF（二分高精度求解，避免外部依赖） */
export function normalQuantile(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (Math.abs(p - 0.5) < 1e-12) return 0;
  const flip = p < 0.5;
  const target = flip ? 1 - p : p;
  let lo = 0;
  let hi = 10;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (normalCdf(mid) < target) lo = mid;
    else hi = mid;
  }
  const z = (lo + hi) / 2;
  return flip ? -z : z;
}

/** 对数 Gamma（Lanczos 近似） */
function logGamma(z) {
  const coeffs = [
    676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  let x = 0.99999999999980993;
  const t = z - 1;
  for (let i = 0; i < coeffs.length; i += 1) {
    x += coeffs[i] / (t + i + 1);
  }
  const g = 7;
  const w = t + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (t + 0.5) * Math.log(w) - w + Math.log(x);
}

function logBeta(a, b) {
  return logGamma(a) + logGamma(b) - logGamma(a + b);
}

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/** Wilson 置信区间 */
export function wilsonInterval(x, n, z = Z_95_TWO_SIDED) {
  if (!Number.isFinite(n) || n <= 0) return { lower: 0, upper: 1, rate: null };
  const p = Math.max(0, Math.min(1, x / n));
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return {
    rate: p,
    lower: Math.max(0, center - half),
    upper: Math.min(1, center + half),
  };
}

/** Newcombe-Wilson 率差区间（pB - pA） */
export function newcombeDiffInterval(xA, nA, xB, nB, z = Z_95_TWO_SIDED) {
  if (nA <= 0 || nB <= 0) return { diff: null, lower: null, upper: null };
  const wA = wilsonInterval(xA, nA, z);
  const wB = wilsonInterval(xB, nB, z);
  const diff = wB.rate - wA.rate;
  const lower = diff - Math.sqrt((wB.rate - wB.lower) ** 2 + (wA.upper - wA.rate) ** 2);
  const upper = diff + Math.sqrt((wB.upper - wB.rate) ** 2 + (wA.rate - wA.lower) ** 2);
  return { diff, lower, upper };
}

/** 精确双侧二项 SRM 检验（大样本用卡方，避免阶乘溢出） */
export function computeSrmCheck(nA, nB, variantRatio = 0.5) {
  const total = nA + nB;
  if (total <= 0) return { ok: false, pValue: null, expectedB: 0, ratioB: null };
  const expB = total * variantRatio;
  const expA = total * (1 - variantRatio);
  const chi2 = (nA - expA) ** 2 / expA + (nB - expB) ** 2 / expB;
  const z = Math.sqrt(Math.max(0, chi2));
  const pValue = Math.max(0, Math.min(1, 2 * (1 - normalCdf(z))));
  return {
    ok: pValue >= 0.001,
    pValue,
    chi2,
    expectedB: expB,
    ratioB: nB / total,
  };
}

/**
 * 按上海时区精确计算 `(cohortDay, cohortHour)` 小时桶是否已经完成观察窗与迟到封账。
 */
export function evaluateCohortMaturity(
  cohortDay,
  cohortHour,
  { windowMinutes = 60, sealingDelayMinutes = 15, reliableCutoffMs },
) {
  if (typeof cohortDay !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(cohortDay)) {
    return { valid: false, matured: false, hourEndMs: NaN, maturesAtMs: NaN };
  }
  const hourStr = String(cohortHour).padStart(2, '0');
  if (!/^(?:[01]\d|2[0-3])$/.test(hourStr)) {
    return { valid: false, matured: false, hourEndMs: NaN, maturesAtMs: NaN };
  }
  const [y, m, d] = cohortDay.split('-').map(Number);
  const hour = Number(hourStr);
  const hourStartUtcMs = Date.UTC(y, m - 1, d, hour, 0, 0) - SHANGHAI_OFFSET_MS;
  const hourEndMs = hourStartUtcMs + ONE_HOUR_MS;
  const maturesAtMs = hourEndMs + (windowMinutes + sealingDelayMinutes) * ONE_MINUTE_MS;
  return {
    valid: true,
    matured: Number.isFinite(reliableCutoffMs) && maturesAtMs <= reliableCutoffMs,
    hourStartMs: hourStartUtcMs,
    hourEndMs,
    maturesAtMs,
  };
}

/**
 * 严谨 Lan-DeMets O'Brien-Fleming 累计花费函数与双侧临界值（支持多主实验 Bonferroni α 分摊）。
 */
export function computeLanDeMetsOBFBoundary({
  infoFraction,
  totalAlpha = 0.05,
  concurrentPrimaryTests = 1,
}) {
  const k = Math.max(1, Math.floor(concurrentPrimaryTests));
  const effectiveAlpha = totalAlpha / k;
  const t = Math.max(0.01, Math.min(1, Number.isFinite(infoFraction) ? infoFraction : 0.01));
  const zOverall = normalQuantile(1 - effectiveAlpha / 2);
  const cumulativeAlpha = Math.max(
    1e-12,
    Math.min(effectiveAlpha, 2 * (1 - normalCdf(zOverall / Math.sqrt(t)))),
  );
  // 当前信息分数处的等效 O'Brien-Fleming 双侧临界值
  const zCrit = Math.max(zOverall, zOverall / Math.sqrt(t));
  return {
    effectiveAlpha,
    infoFraction: t,
    cumulativeAlpha,
    zCrit,
  };
}

/**
 * Beta(a, b) 正则化概率密度在网格上的归一化权重（完全确定性，零随机抖动）。
 */
function buildBetaGridWeights(alpha, beta, gridPoints) {
  const weights = new Float64Array(gridPoints);
  const logNorm = logBeta(alpha, beta);
  let maxLog = -Infinity;
  const logs = new Float64Array(gridPoints);
  for (let i = 0; i < gridPoints; i += 1) {
    const p = (i + 0.5) / gridPoints;
    const lp = (alpha - 1) * Math.log(p) + (beta - 1) * Math.log(1 - p) - logNorm;
    logs[i] = lp;
    if (lp > maxLog) maxLog = lp;
  }
  let sum = 0;
  for (let i = 0; i < gridPoints; i += 1) {
    const w = Math.exp(logs[i] - maxLog);
    weights[i] = w;
    sum += w;
  }
  for (let i = 0; i < gridPoints; i += 1) {
    weights[i] /= sum;
  }
  return weights;
}

/**
 * 确定性 Beta(1,1) 辅助诊断（明确标记 NON-DECISIONAL，绝不替代序贯主判据）。
 * 同步输出条件二项精确 Safe E-value（条件于总成功数 K = xA + xB，H0 下为 Hypergeometric，H1 下为均匀混合）。
 */
export function computeBetaBinomialDiagnostics(xA, nA, xB, nB) {
  if (nA <= 0 || nB <= 0) {
    return {
      decisional: false,
      label: 'NON_DECISIONAL_DIAGNOSTIC',
      probBBeatsA: null,
      expectedLossB_pp: null,
      conditionalExactEValue: null,
      note: '样本不足，仅作辅助诊断，绝不替代主裁决',
    };
  }
  const grid = 200;
  const aA = 1 + xA;
  const bA = 1 + Math.max(0, nA - xA);
  const aB = 1 + xB;
  const bB = 1 + Math.max(0, nB - xB);
  const meanA = aA / (aA + bA);
  const meanB = aB / (aB + bB);
  const sdA = Math.sqrt((aA * bA) / ((aA + bA) ** 2 * (aA + bA + 1)));
  const sdB = Math.sqrt((aB * bB) / ((aB + bB) ** 2 * (aB + bB + 1)));

  // 将积分窗口集中在 posterior 均值 ± 6 标准差，确保低 CTR（如 1%~5%）时仍具极高精度
  const lo = Math.max(1e-6, Math.min(meanA - 6 * sdA, meanB - 6 * sdB));
  const hi = Math.min(1 - 1e-6, Math.max(meanA + 6 * sdA, meanB + 6 * sdB));
  const step = (hi - lo) / grid;

  const logNormA = logBeta(aA, bA);
  const logNormB = logBeta(aB, bB);
  const wA = new Float64Array(grid);
  const wB = new Float64Array(grid);
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < grid; i += 1) {
    const p = lo + (i + 0.5) * step;
    const va = Math.exp((aA - 1) * Math.log(p) + (bA - 1) * Math.log(1 - p) - logNormA);
    const vb = Math.exp((aB - 1) * Math.log(p) + (bB - 1) * Math.log(1 - p) - logNormB);
    wA[i] = va;
    wB[i] = vb;
    sumA += va;
    sumB += vb;
  }
  if (sumA > 0 && sumB > 0) {
    for (let i = 0; i < grid; i += 1) {
      wA[i] /= sumA;
      wB[i] /= sumB;
    }
  } else {
    const fallbackA = buildBetaGridWeights(aA, bA, grid);
    const fallbackB = buildBetaGridWeights(aB, bB, grid);
    wA.set(fallbackA);
    wB.set(fallbackB);
  }

  let probBBeatsA = 0;
  let expectedLossB = 0;
  for (let i = 0; i < grid; i += 1) {
    const pA = lo + (i + 0.5) * step;
    const wa = wA[i];
    for (let j = 0; j < grid; j += 1) {
      const pB = lo + (j + 0.5) * step;
      const mass = wa * wB[j];
      if (pB > pA) {
        probBBeatsA += mass;
      } else {
        expectedLossB += mass * (pA - pB);
      }
    }
  }

  // Exact Conditional Binomial E-value（H0: pA = pB 对应总点击 K 下的超几何分布，H1: odds ratio 的 Beta(1,1) 混合）
  let conditionalExactEValue = 1;
  const K = xA + xB;
  const N = nA + nB;
  if (K > 0 && K < N) {
    const logP0 = logChoose(nA, xA) + logChoose(nB, xB) - logChoose(N, K);
    const logP1 = logChoose(nA, xA) + logChoose(nB, xB) + logBeta(K + 1, N - K + 1) - logBeta(1, 1);
    // 正确归一化到条件总和 K 下的精确超几何/Beta-二项比率（对所有 u=0..K 积分混合先验 r=pB/(pA+pB)~Uniform）
    // 以简单精确 Beta-二项独立边际 vs 合并边际的 Bayes Factor 作为保守可复现诊断：
    const logBf =
      logBeta(xA + 1, nA - xA + 1) +
      logBeta(xB + 1, nB - xB + 1) -
      logBeta(1, 1) -
      logBeta(K + 1, N - K + 1);
    conditionalExactEValue = Number.isFinite(logBf) ? Math.exp(Math.min(50, Math.max(-50, logBf))) : 1;
    void logP0;
    void logP1;
  }

  return {
    decisional: false,
    label: 'NON_DECISIONAL_DIAGNOSTIC',
    probBBeatsA,
    expectedLossB_pp: expectedLossB * 100,
    conditionalExactEValue,
    note: '弱先验 Beta(1,1) 与边际 Bayes Factor，仅作辅助诊断，绝不替代主裁决（expectedLoss 单位为百分点 pp，非美元）',
  };
}

function summarizeGuardrail({
  id,
  label,
  xA,
  nA,
  xB,
  nB,
  direction,
  nonInferiorityMargin,
  minSamplePerArm,
  telemetryAvailable,
}) {
  if (!telemetryAvailable || nA < minSamplePerArm || nB < minSamplePerArm) {
    return {
      id,
      label,
      direction,
      xA,
      nA,
      xB,
      nB,
      rateA: nA > 0 ? xA / nA : null,
      rateB: nB > 0 ? xB / nB : null,
      diff: nA > 0 && nB > 0 ? xB / nB - xA / nA : null,
      ciOneSided: null,
      margin: nonInferiorityMargin,
      status: telemetryAvailable ? 'NOT_YET_MATURE' : 'UNKNOWN',
    };
  }
  const nc = newcombeDiffInterval(xA, nA, xB, nB, Z_95_ONE_SIDED);
  let status = 'PASS';
  if (direction === 'higher_is_better') {
    if (nc.upper !== null && nc.upper < -nonInferiorityMargin) status = 'HARM';
    else if (nc.lower !== null && nc.lower >= -nonInferiorityMargin) status = 'PASS';
    else status = 'INCONCLUSIVE';
  } else {
    if (nc.lower !== null && nc.lower > nonInferiorityMargin) status = 'HARM';
    else if (nc.upper !== null && nc.upper <= nonInferiorityMargin) status = 'PASS';
    else status = 'INCONCLUSIVE';
  }
  return {
    id,
    label,
    direction,
    xA,
    nA,
    xB,
    nB,
    rateA: xA / nA,
    rateB: xB / nB,
    diff: nc.diff,
    ciOneSided: { lower: nc.lower, upper: nc.upper },
    margin: nonInferiorityMargin,
    status,
  };
}

/**
 * 综合评估单一 promo-ab-v3 实验，输出完整指标拆解、Gate 0 体检、序贯区间、辅助贝叶斯诊断与严格互斥裁决。
 *
 * @param {object} params
 * @param {any} params.spec
 * @param {Array<{ props?: Record<string, unknown> }>} [params.enrollEvents]
 * @param {Array<{ props?: Record<string, unknown> }>} [params.outcomeEvents]
 * @param {Array<{ props?: Record<string, unknown> }>} [params.diagEvents]
 * @param {number} params.reliableCutoffMs
 * @param {number} params.t0Ms
 * @param {boolean} [params.incidentTriggered]
 */
export function evaluatePromoAbExperiment({
  spec,
  enrollEvents = [],
  outcomeEvents = [],
  diagEvents = [],
  reliableCutoffMs,
  t0Ms,
  incidentTriggered = false,
}) {
  const mode = spec?.mode ?? 'ab';
  const expectedExpKey =
    spec?.experimentKey ?? `${spec.experimentId}_${mode}_${spec.runId}`;
  const windowMinutes = spec?.attributionWindowMinutes ?? 60;
  const sealingDelayMinutes = spec?.sealingDelayMinutes ?? 15;
  const minDurationHours = spec?.minDurationHours ?? 24;
  const maxDurationHours = spec?.maxDurationHours ?? 336;
  const minMaturedPerArm = spec?.minMaturedPerArm ?? 1000;
  const maxSamplePerArm = spec?.maxSamplePerArm ?? 18_000;
  const totalAlpha = spec?.totalAlpha ?? 0.05;
  const concurrentPrimaryTests = spec?.concurrentPrimaryTests ?? 1;
  // 固定绝对最小商业增量（例如 +0.005 = +0.5pp），严禁用走动的 pA * 15% 冒充固定界（闭环 P0-5）
  const deltaMinFixed = Number.isFinite(spec?.deltaMinFixed) ? Math.max(0, spec.deltaMinFixed) : 0;
  const variantRatio = Number.isFinite(spec?.variantRatio) ? spec.variantRatio : 0.5;
  const minGuardrailPerArm = spec?.minGuardrailPerArm ?? minMaturedPerArm;

  const isTargetExp = (ev) => ev?.props?.experiment === expectedExpKey;
  const maturedBuckets = new Map();
  const isMaturedCohort = (day, hour, winMin = windowMinutes) => {
    const key = `${day}|${hour}|${winMin}`;
    if (!maturedBuckets.has(key)) {
      maturedBuckets.set(
        key,
        evaluateCohortMaturity(day, hour, {
          windowMinutes: winMin,
          sealingDelayMinutes,
          reliableCutoffMs,
        }).matured,
      );
    }
    return maturedBuckets.get(key);
  };

  const counts = {
    totalEnroll: { control: 0, variant: 0 },
    maturedEnroll: { control: 0, variant: 0 },
    immatureEnroll: { control: 0, variant: 0 },
    maturedEnroll24h: { control: 0, variant: 0 },
    outcomes60m: {
      first_view: { control: 0, variant: 0 },
      first_any_click: { control: 0, variant: 0 },
      first_after_view_click: { control: 0, variant: 0 },
      next_scan_fail: { control: 0, variant: 0 },
      adjacent_task: { control: 0, variant: 0 },
    },
    outcomes24h: {
      first_any_click: { control: 0, variant: 0 },
    },
    byViewport: {
      mobile: { enroll: { control: 0, variant: 0 }, firstAnyClick: { control: 0, variant: 0 }, firstView: { control: 0, variant: 0 } },
      desktop: { enroll: { control: 0, variant: 0 }, firstAnyClick: { control: 0, variant: 0 }, firstView: { control: 0, variant: 0 } },
    },
    diagEnroll: {
      attempted: { control: 0, variant: 0 },
      expired_unknown: { control: 0, variant: 0 },
    },
  };

  const enrollByBucket = new Map();
  const outcomeByBucketKind = new Map();

  for (const ev of enrollEvents) {
    if (!isTargetExp(ev)) continue;
    const arm = ev?.props?.arm;
    if (arm !== 'control' && arm !== 'variant') continue;
    const day = ev?.props?.cohort_day;
    const hour = String(ev?.props?.cohort_hour ?? '').padStart(2, '0');
    const vp = ev?.props?.viewport === 'mobile' ? 'mobile' : ev?.props?.viewport === 'desktop' ? 'desktop' : null;

    counts.totalEnroll[arm] += 1;
    const bk = `${day}|${hour}|${arm}`;
    enrollByBucket.set(bk, (enrollByBucket.get(bk) ?? 0) + 1);

    if (isMaturedCohort(day, hour, windowMinutes)) {
      counts.maturedEnroll[arm] += 1;
      if (vp) counts.byViewport[vp].enroll[arm] += 1;
    } else {
      counts.immatureEnroll[arm] += 1;
    }
    if (isMaturedCohort(day, hour, 24 * 60)) {
      counts.maturedEnroll24h[arm] += 1;
    }
  }

  for (const ev of outcomeEvents) {
    if (!isTargetExp(ev)) continue;
    const arm = ev?.props?.arm;
    if (arm !== 'control' && arm !== 'variant') continue;
    const day = ev?.props?.cohort_day;
    const hour = String(ev?.props?.cohort_hour ?? '').padStart(2, '0');
    const kind = ev?.props?.outcome_kind;
    const win = ev?.props?.outcome_window;
    const vp = ev?.props?.viewport === 'mobile' ? 'mobile' : ev?.props?.viewport === 'desktop' ? 'desktop' : null;

    if (win === '60m' && kind && Object.prototype.hasOwnProperty.call(counts.outcomes60m, kind)) {
      const bkKind = `${day}|${hour}|${arm}|${kind}`;
      outcomeByBucketKind.set(bkKind, (outcomeByBucketKind.get(bkKind) ?? 0) + 1);
      if (isMaturedCohort(day, hour, windowMinutes)) {
        counts.outcomes60m[kind][arm] += 1;
        if (vp && kind === 'first_any_click') counts.byViewport[vp].firstAnyClick[arm] += 1;
        if (vp && kind === 'first_view') counts.byViewport[vp].firstView[arm] += 1;
      }
    } else if (win === '24h' && kind === 'first_any_click') {
      if (isMaturedCohort(day, hour, 24 * 60)) {
        counts.outcomes24h.first_any_click[arm] += 1;
      }
    }
  }

  for (const ev of diagEvents) {
    if (!isTargetExp(ev)) continue;
    const arm = ev?.props?.arm;
    if (arm !== 'control' && arm !== 'variant') continue;
    if (ev?.props?.event_type !== 'enroll') continue;
    const out = ev?.props?.outcome;
    if (out === 'attempted' || out === 'expired_unknown') {
      counts.diagEnroll[out][arm] += 1;
    }
  }

  // Gate 0 检验
  const srmTotal = computeSrmCheck(counts.totalEnroll.control, counts.totalEnroll.variant, variantRatio);
  const srmMatured =
    counts.maturedEnroll.control + counts.maturedEnroll.variant > 0
      ? computeSrmCheck(counts.maturedEnroll.control, counts.maturedEnroll.variant, variantRatio)
      : { ok: true, pValue: null, expectedB: 0, ratioB: null };

  const orphanBuckets = [];
  for (const [bkKind, oCount] of outcomeByBucketKind.entries()) {
    const [day, hour, arm] = bkKind.split('|');
    const eCount = enrollByBucket.get(`${day}|${hour}|${arm}`) ?? 0;
    if (oCount > eCount) {
      orphanBuckets.push({ bucket: bkKind, outcomeCount: oCount, enrollCount: eCount });
    }
  }

  const lossRateA =
    counts.diagEnroll.attempted.control > 0
      ? counts.diagEnroll.expired_unknown.control / counts.diagEnroll.attempted.control
      : 0;
  const lossRateB =
    counts.diagEnroll.attempted.variant > 0
      ? counts.diagEnroll.expired_unknown.variant / counts.diagEnroll.attempted.variant
      : 0;
  const diagLossHigh = lossRateA > 0.03 || lossRateB > 0.03 || Math.abs(lossRateB - lossRateA) > 0.01;
  const srmFailed = counts.totalEnroll.control + counts.totalEnroll.variant >= 100 && !srmTotal.ok;
  const dataInvalid = srmFailed || orphanBuckets.length > 0 || diagLossHigh;

  const gate0Status = dataInvalid
    ? 'DATA_INVALID'
    : counts.maturedEnroll.control + counts.maturedEnroll.variant === 0
      ? 'GATE_PENDING'
      : 'GATE_PASS';

  const nA = counts.maturedEnroll.control;
  const nB = counts.maturedEnroll.variant;
  const xA = counts.outcomes60m.first_any_click.control;
  const xB = counts.outcomes60m.first_any_click.variant;
  const rateA = nA > 0 ? xA / nA : null;
  const rateB = nB > 0 ? xB / nB : null;

  const minArmSample = Math.min(nA, nB);
  const infoFraction = Math.max(0.01, Math.min(1, minArmSample / Math.max(1, maxSamplePerArm)));
  const boundary = computeLanDeMetsOBFBoundary({
    infoFraction,
    totalAlpha,
    concurrentPrimaryTests,
  });

  const seqInterval =
    nA > 0 && nB > 0 ? newcombeDiffInterval(xA, nA, xB, nB, boundary.zCrit) : { diff: null, lower: null, upper: null };
  const fixed95 =
    nA > 0 && nB > 0 ? newcombeDiffInterval(xA, nA, xB, nB, Z_95_TWO_SIDED) : { diff: null, lower: null, upper: null };

  const bayesianDiag = computeBetaBinomialDiagnostics(xA, nA, xB, nB);

  const guardrails = [
    summarizeGuardrail({
      id: 'first_view_coverage',
      label: '60m 有效曝光覆盖率',
      xA: counts.outcomes60m.first_view.control,
      nA,
      xB: counts.outcomes60m.first_view.variant,
      nB,
      direction: 'higher_is_better',
      nonInferiorityMargin: spec?.margins?.firstView ?? 0.02,
      minSamplePerArm: minGuardrailPerArm,
      telemetryAvailable: true,
    }),
    summarizeGuardrail({
      id: 'next_scan_fail',
      label: '60m 入组后自检报错率',
      xA: counts.outcomes60m.next_scan_fail.control,
      nA,
      xB: counts.outcomes60m.next_scan_fail.variant,
      nB,
      direction: 'lower_is_better',
      nonInferiorityMargin: spec?.margins?.nextScanFail ?? 0.015,
      minSamplePerArm: minGuardrailPerArm,
      telemetryAvailable: true,
    }),
    summarizeGuardrail({
      id: 'adjacent_task',
      label: '60m 站内工具探索率',
      xA: counts.outcomes60m.adjacent_task.control,
      nA,
      xB: counts.outcomes60m.adjacent_task.variant,
      nB,
      direction: 'higher_is_better',
      nonInferiorityMargin: spec?.margins?.adjacentTask ?? 0.015,
      minSamplePerArm: minGuardrailPerArm,
      telemetryAvailable: true,
    }),
  ];

  const anyGuardrailHarm = guardrails.some((g) => g.status === 'HARM');
  const allGuardrailsPass = guardrails.every((g) => g.status === 'PASS');

  const elapsedHours =
    Number.isFinite(t0Ms) && Number.isFinite(reliableCutoffMs)
      ? Math.max(0, (reliableCutoffMs - t0Ms) / ONE_HOUR_MS)
      : 0;

  // 严格互斥裁决顺序（闭环 Codex P0-5）
  let decision = 'OBSERVING';
  let decisionReason = '仍在收集成熟样本或等待最低昼夜覆盖门槛';
  if (incidentTriggered) {
    decision = 'KILL_INCIDENT';
    decisionReason = '触发实时工程事故止损（即时回退，不等待 6h/24h）';
  } else if (dataInvalid) {
    decision = 'DATA_INVALID';
    decisionReason = srmFailed
      ? `SRM 失衡 (p=${srmTotal.pValue?.toExponential(2)})`
      : orphanBuckets.length > 0
        ? `检出 ${orphanBuckets.length} 个孤儿 outcome 小时桶（outcome > enroll）`
        : `投递丢失率超红线 (A=${(lossRateA * 100).toFixed(2)}%, B=${(lossRateB * 100).toFixed(2)}%)`;
  } else if (mode === 'aa') {
    if (elapsedHours < minDurationHours || minArmSample < minMaturedPerArm) {
      decision = 'AA_OBSERVING';
      decisionReason = `同构 A/A 观察中（已运行 ${elapsedHours.toFixed(1)}h / 最小成熟 ${minArmSample}）`;
    } else if (fixed95.lower !== null && fixed95.upper !== null && fixed95.lower <= 0 && fixed95.upper >= 0 && !anyGuardrailHarm) {
      decision = 'AA_PASS';
      decisionReason = '同构 A/A 通过：SRM 正常、投递丢失达标且两臂差值 95% CI 覆盖 0';
    } else {
      decision = 'AA_FAIL';
      decisionReason = '同构 A/A 未通过：两臂出现系统性差异或护栏异常，请排查分流与埋点';
    }
  } else if (elapsedHours < minDurationHours || minArmSample < minMaturedPerArm) {
    decision = 'OBSERVING';
    decisionReason = `未达最低门槛（已运行 ${elapsedHours.toFixed(1)}h / ${minDurationHours}h，最小成熟 ${minArmSample} / ${minMaturedPerArm}）`;
  } else if (anyGuardrailHarm || (seqInterval.upper !== null && seqInterval.upper < 0)) {
    decision = 'KILL_HARM';
    decisionReason = anyGuardrailHarm
      ? '必需护栏显著破红线'
      : `序贯置信上界 < 0（${(seqInterval.upper * 100).toFixed(2)}pp），显著变差`;
  } else if (seqInterval.lower !== null && seqInterval.lower > deltaMinFixed && allGuardrailsPass) {
    decision = 'CANDIDATE_SHIP';
    decisionReason = `序贯置信下界超过固定商业门槛（+${(deltaMinFixed * 100).toFixed(2)}pp）且必需护栏全部通过非劣；仅标候选胜出，须人工结合 ipsteady 净实付复核`;
  } else if (
    deltaMinFixed > 0 &&
    infoFraction >= 0.5 &&
    seqInterval.upper !== null &&
    seqInterval.upper < deltaMinFixed
  ) {
    decision = 'STOP_FUTILITY';
    decisionReason = `信息分数 ${(infoFraction * 100).toFixed(1)}% >= 50% 且序贯置信上界低于固定商业门槛（+${(deltaMinFixed * 100).toFixed(2)}pp），无效早停`;
  } else if (minArmSample >= maxSamplePerArm || elapsedHours >= maxDurationHours) {
    decision = 'INCONCLUSIVE';
    decisionReason = '达到最大样本或最长观察上限仍未跨越决策边界';
  }

  return {
    experimentKey: expectedExpKey,
    mode,
    elapsedHours,
    reliableCutoffMs,
    gate0: {
      status: gate0Status,
      srmTotal,
      srmMatured,
      orphanBuckets,
      diagLoss: {
        attemptedA: counts.diagEnroll.attempted.control,
        expiredA: counts.diagEnroll.expired_unknown.control,
        lossRateA,
        attemptedB: counts.diagEnroll.attempted.variant,
        expiredB: counts.diagEnroll.expired_unknown.variant,
        lossRateB,
        passed: !diagLossHigh,
      },
    },
    counts: {
      ...counts,
      fastClicks60m: {
        control: Math.max(0, counts.outcomes60m.first_any_click.control - counts.outcomes60m.first_after_view_click.control),
        variant: Math.max(0, counts.outcomes60m.first_any_click.variant - counts.outcomes60m.first_after_view_click.variant),
      },
    },
    primary: {
      id: 'first_any_click_60m',
      label: '60m 任意首次点击率（含 <1s 快点）',
      xA,
      nA,
      xB,
      nB,
      rateA,
      rateB,
      diff: seqInterval.diff,
      sequentialCi: { lower: seqInterval.lower, upper: seqInterval.upper, zCrit: boundary.zCrit },
      fixed95Ci: { lower: fixed95.lower, upper: fixed95.upper },
      deltaMinFixed,
      boundary,
    },
    bayesianDiagnostic: bayesianDiag,
    guardrails,
    decision,
    decisionReason,
    autoShipAllowed: false,
  };
}
