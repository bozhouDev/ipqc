import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as pingGet, dynamic as pingDynamic } from '@/app/api/network-boost/ping/route';
import { containsIpLiteral } from '@/lib/analytics/payload';
import {
  BOOST_DIMENSIONS,
  BOOST_DIMENSION_WEIGHTS,
  BOOST_FORBIDDEN_JARGON_PATTERNS,
  BOOST_PERCENTILE_ANCHORS,
  BOOST_PERCENTILE_PRIOR_WEIGHT,
  BOOST_SAFETY_BOUNDARY_NOTE,
  BOOST_SAFETY_CHECK_ORDER,
  aggregateSafetyOverall,
  applyEnvToSafetyReport,
  buildSafetyBlindSpots,
  buildSafetyRetestSummary,
  classifyRetestOutcome,
  computeBlendedPercentile,
  computeReferencePercentile,
  computeWeightedScore,
  computeWeightedSummary,
  convertBandwidthToMbps,
  evaluateBoostSafety,
  evaluateManualBandwidth,
  formatSafetyLevelLabel,
  formatSafetyOverallBadge,
  getDimensionTone,
  getScoreTier,
  isHighScoreCelebration,
  scoreBufferbloat,
  scoreManualBandwidth,
  scorePageStart,
  scoreRouteHealth,
  scoreStability,
  summarizeSafetyCounts,
} from '@/lib/scoring/network-boost-rules';
import {
  BOOST_HISTORY_MAX_ITEMS,
  BOOST_HISTORY_STORAGE_KEY,
  applyManualBandwidth,
  applySafetyEnv,
  buildRetestComparison,
  clearBoostHistory,
  detectClientEnv,
  loadBoostHistory,
  resolveSpeedEndpointConfig,
  runNetworkBoostScan,
  saveBoostRecord,
  submitAnonymousBoostScore,
} from '@/lib/tools/network-boost';
import {
  MAX_DOWN_BYTES,
  MAX_UP_BYTES,
  handleSpeedRequest,
  type SpeedWorkerRequest,
} from '../../../../speed-worker/src/index';
import {
  BOOST_ALL_OS,
  BOOST_OS_GUIDES,
  BOOST_PRESET_LIST,
  BOOST_SAFETY_CORP_NOTE,
  BOOST_SAFETY_OS_GUIDE,
  buildAdminNote,
  buildAiPrompt,
  buildPresetSafetyOverride,
  getGuideForReport,
  getPresetReport,
  getPresetRetestComparison,
  sanitizeBoostText,
} from '@/lib/tools/network-boost-presets';
import type {
  BoostSafetyApiResponse,
  BoostScenarioId,
  BoostScanProgress,
  BoostSimRetestMode,
} from '@/lib/tools/network-boost-types';
import { evaluateWebRtcCandidates } from '@/lib/probes/webrtc';
import { assessSplitRouting } from '@/lib/probes/split-routing';

function assertZeroForbiddenJargon(text: string, context: string) {
  for (const pattern of BOOST_FORBIDDEN_JARGON_PATTERNS) {
    expect(text, `[${context}] 不应包含内部黑话 ${pattern}`).not.toMatch(pattern);
  }
}

describe('network-boost rules (single source of truth)', () => {
  it('defines exact 5-dimension weights summing to 100 with jargon-free public labels', () => {
    expect(BOOST_DIMENSION_WEIGHTS).toEqual({
      page_start: 30,
      stability: 30,
      route_health: 20,
      bandwidth: 10,
      bufferbloat: 10,
    });
    const totalWeight = BOOST_DIMENSIONS.reduce((sum, d) => sum + d.weight, 0);
    expect(totalWeight).toBe(100);
    expect(BOOST_DIMENSIONS.map((d) => d.label)).toEqual([
      '网页起手',
      '连接稳定',
      '线路健康',
      '可用带宽',
      '高负载抗压',
    ]);
    for (const dim of BOOST_DIMENSIONS) {
      assertZeroForbiddenJargon(`${dim.label} ${dim.description}`, `dim:${dim.key}`);
    }
  });

  it('computes weighted score across 5/5, 4/5, 3/5 and all-unmeasured cases', () => {
    // 5/5 (100 权重)
    expect(
      computeWeightedScore({
        page_start: 20,
        stability: 90,
        route_health: 90,
        bandwidth: 35,
        bufferbloat: 85,
      }),
    ).toBe(63);

    // 3/5 (80 权重)
    const threeOfFive = computeWeightedSummary({
      page_start: 20,
      stability: 90,
      route_health: 90,
      bandwidth: null,
      bufferbloat: null,
    });
    expect(threeOfFive).toEqual({
      totalScore: 64,
      measuredCount: 3,
      measuredWeight: 80,
      tier: 'fair',
    });

    // 4/5 (90 权重，如手填 12.5 MB/s = 100 Mbps -> 88 分)
    const fourOfFive = computeWeightedSummary([
      { key: 'page_start', score: 20, measured: true },
      { key: 'stability', score: 90, measured: true },
      { key: 'route_health', score: 90, measured: true },
      { key: 'bandwidth', score: 88, measured: true },
      { key: 'bufferbloat', score: null, measured: false },
    ]);
    expect(fourOfFive).toEqual({
      totalScore: 66,
      measuredCount: 4,
      measuredWeight: 90,
      tier: 'fair',
    });

    // 全部未测返回 null
    expect(
      computeWeightedScore([
        { key: 'page_start', score: null, measured: false },
        { key: 'stability', score: null, measured: false },
        { key: 'route_health', score: null, measured: false },
        { key: 'bandwidth', score: null, measured: false },
        { key: 'bufferbloat', score: null, measured: false },
      ]),
    ).toBeNull();
  });

  it('maps score tiers and dimension tones accurately on boundary values', () => {
    expect(getScoreTier(100)).toMatchObject({ tier: 'excellent', label: '流畅优秀' });
    expect(getScoreTier(90)).toMatchObject({ tier: 'excellent', label: '流畅优秀' });
    expect(getScoreTier(89)).toMatchObject({ tier: 'good', label: '良好可用' });
    expect(getScoreTier(75)).toMatchObject({ tier: 'good', label: '良好可用' });
    expect(getScoreTier(74)).toMatchObject({ tier: 'fair', label: '偏慢可优化' });
    expect(getScoreTier(60)).toMatchObject({ tier: 'fair', label: '偏慢可优化' });
    expect(getScoreTier(59)).toMatchObject({ tier: 'poor', label: '明显卡顿' });
    expect(getScoreTier(0)).toMatchObject({ tier: 'poor', label: '明显卡顿' });

    expect(getDimensionTone(null)).toBe('skip');
    expect(getDimensionTone(85)).toBe('ok');
    expect(getDimensionTone(70)).toBe('good');
    expect(getDimensionTone(50)).toBe('warn');
    expect(getDimensionTone(49)).toBe('bad');
  });

  it('classifies retest outcomes strictly against single-source thresholds', () => {
    const before = {
      page_start: 20,
      stability: 90,
      route_health: 90,
      bandwidth: 35,
      bufferbloat: 85,
    };

    // partial: total +22 (>=5), primary +72 (>=15), 且 bandwidth=36 (<50 未解外部上限)
    expect(
      classifyRetestOutcome(
        before,
        { page_start: 92, stability: 90, route_health: 90, bandwidth: 36, bufferbloat: 85 },
        'page_start',
      ),
    ).toBe('partial');

    // improved: 不含低带宽外部瓶颈
    expect(
      classifyRetestOutcome(
        { page_start: 20, stability: 90, route_health: 90, bandwidth: null, bufferbloat: null },
        { page_start: 92, stability: 90, route_health: 90, bandwidth: null, bufferbloat: null },
        'page_start',
      ),
    ).toBe('improved');

    // no_change: 主瓶颈提升不足 15（+14）即使总分涨了 5 分也归为 no_change
    expect(
      classifyRetestOutcome(
        { page_start: 40, stability: 80, route_health: 80, bandwidth: null, bufferbloat: null },
        { page_start: 54, stability: 82, route_health: 80, bandwidth: null, bufferbloat: null },
        'page_start',
      ),
    ).toBe('no_change');

    // no_change: 主瓶颈正好 +15 但总分提升不足 5
    expect(
      classifyRetestOutcome(
        { page_start: 40, stability: 90, route_health: 90, bandwidth: 90, bufferbloat: 90 },
        { page_start: 55, stability: 88, route_health: 90, bandwidth: 90, bufferbloat: 90 },
        'page_start',
      ),
    ).toBe('no_change');

    // worse: 总分下降
    expect(
      classifyRetestOutcome(
        before,
        { page_start: 10, stability: 76, route_health: 90, bandwidth: 35, bufferbloat: 85 },
        'page_start',
      ),
    ).toBe('worse');
  });

  it('scores individual dimensions faithfully and rejects invalid manual bandwidth inputs', () => {
    // 网页起手
    expect(scorePageStart({ dnsMs: 21, ttfbMs: 118 })).toBeGreaterThanOrEqual(90);
    expect(scorePageStart({ dnsMs: 420, ttfbMs: 560 })).toBeLessThanOrEqual(35);
    expect(scorePageStart({ dnsMs: null, ttfbMs: 95 })).toBeGreaterThanOrEqual(90);
    expect(scorePageStart({ dnsMs: 25, ttfbMs: 150, protocolFallbackMs: 2100 })).toBeLessThanOrEqual(
      44,
    );

    // 连接稳定
    expect(scoreStability({ medianMs: 28, jitterMs: 3, spikes: 0, timeouts: 0 })).toBeGreaterThanOrEqual(
      92,
    );
    expect(
      scoreStability({ medianMs: 186, jitterMs: 120, spikes: 14, timeouts: 0 }),
    ).toBeLessThanOrEqual(45);
    expect(
      scoreStability({ medianMs: 40, jitterMs: 10, spikes: 0, timeouts: 4, totalSamples: 10 }),
    ).toBeLessThanOrEqual(65);

    // 线路健康
    expect(scoreRouteHealth({ hasIpv4: true, hasIntlIpv6: true, splitRoutingNormal: true })).toBe(95);
    expect(scoreRouteHealth({ hasIpv4: true, hasIntlIpv6: false })).toBe(88);
    expect(scoreRouteHealth({ hasIpv4: true, hasIntlIpv6: false, ipv6Blackhole: true })).toBeLessThanOrEqual(
      25,
    );
    expect(scoreRouteHealth({ hasIpv4: true, hasIntlIpv6: false, domesticDetour: true })).toBeLessThanOrEqual(
      30,
    );

    // 手填带宽：MB/s 自动 ×8，下行 0.7 / 上行 0.3，拒绝负数/0/NaN
    expect(convertBandwidthToMbps(12.5, 'MB/s')).toBe(100);
    expect(convertBandwidthToMbps(3, 'MB/s')).toBe(24);
    expect(scoreManualBandwidth(12.5, null, 'MB/s')).toBe(88);
    expect(scoreManualBandwidth(12.5, 3, 'MB/s')).toBe(88);
    expect(scoreManualBandwidth(100, 24, 'Mbps')).toBe(88);
    expect(scoreManualBandwidth(5, 2.3, 'Mbps')).toBeGreaterThanOrEqual(32);
    expect(scoreManualBandwidth(5, 2.3, 'Mbps')).toBeLessThanOrEqual(38);
    expect(scoreManualBandwidth(156, 31, 'Mbps')).toBe(95);

    for (const invalid of [0, -1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(scoreManualBandwidth(invalid, 10, 'Mbps')).toBeNull();
      expect(scoreManualBandwidth(100, invalid, 'Mbps')).toBeNull();
      expect(evaluateManualBandwidth({ down: invalid, up: 10, unit: 'Mbps' })).toBeNull();
    }

    // 高负载抗压
    expect(scoreBufferbloat(11)).toBeGreaterThanOrEqual(85);
    expect(scoreBufferbloat(58)).toBeGreaterThanOrEqual(65);
    expect(scoreBufferbloat(434)).toBeLessThanOrEqual(25);
    expect(scoreBufferbloat(Number.NaN)).toBeNull();
  });

  it('computes monotonic reference percentiles clamped to [1, 99] on exact anchor boundaries', () => {
    expect(BOOST_PERCENTILE_ANCHORS[0]).toEqual([0, 1]);
    expect(BOOST_PERCENTILE_ANCHORS.at(-1)).toEqual([100, 99]);

    // 关键锚点与常见分值边界
    expect(computeReferencePercentile(0)).toBe(1);
    expect(computeReferencePercentile(30)).toBe(5);
    expect(computeReferencePercentile(50)).toBe(16);
    expect(computeReferencePercentile(51)).toBe(17);
    expect(computeReferencePercentile(60)).toBe(28);
    expect(computeReferencePercentile(63)).toBe(33);
    expect(computeReferencePercentile(70)).toBe(46);
    expect(computeReferencePercentile(75)).toBe(58);
    expect(computeReferencePercentile(80)).toBe(69);
    expect(computeReferencePercentile(85)).toBe(80);
    expect(computeReferencePercentile(90)).toBe(89);
    expect(computeReferencePercentile(91)).toBe(91);
    expect(computeReferencePercentile(94)).toBe(95);
    expect(computeReferencePercentile(95)).toBe(96);
    expect(computeReferencePercentile(98)).toBe(98);
    expect(computeReferencePercentile(100)).toBe(99);

    // 超范围与非有限数安全夹紧在 [1, 99]
    expect(computeReferencePercentile(-50)).toBe(1);
    expect(computeReferencePercentile(150)).toBe(99);
    expect(computeReferencePercentile(Number.NaN)).toBe(1);

    // 0..100 全域单调非递减，永不出现 0 或 100
    let prev = 0;
    for (let s = 0; s <= 100; s += 1) {
      const p = computeReferencePercentile(s);
      expect(Number.isInteger(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(1);
      expect(p).toBeLessThanOrEqual(99);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
  });

  it('blends prior and anonymous buckets smoothly across reference, blended and live stages', () => {
    expect(BOOST_PERCENTILE_PRIOR_WEIGHT).toBe(200);

    // 冷启动 (realTotal = 0) 与参考分布完全一致
    for (const [score, expectedPct] of [
      [63, 33],
      [85, 80],
      [94, 95],
      [95, 96],
      [100, 99],
    ] as const) {
      const info = computeBlendedPercentile(score, [], 0);
      expect(info).toEqual({
        percentile: expectedPct,
        basis: 'reference',
        sampleCount: 0,
        basisLabel: '参考公开体验分布',
      });
      assertZeroForbiddenJargon(info.basisLabel, `percentile-ref-${score}`);
    }

    // realTotal < 100 仍保持 reference 口径
    const lowBuckets = new Array<number>(101).fill(0);
    lowBuckets[50] = 99;
    const refStage = computeBlendedPercentile(85, lowBuckets, 99);
    expect(refStage.basis).toBe('reference');
    expect(refStage.sampleCount).toBe(99);
    expect(refStage.basisLabel).toBe('参考公开体验分布');

    // 100 <= realTotal < 500 切换 blended 口径，验证贝叶斯平滑公式（严格低于 + 0.5×同分）
    const midBuckets = new Array<number>(101).fill(0);
    midBuckets[50] = 200; // 与 PRIOR_WEIGHT=200 等权
    const atTie = computeBlendedPercentile(50, midBuckets, 200);
    // prior(50)=0.16*200=32, real=0 + 0.5*200=100 -> 132/400 = 33%
    expect(atTie).toEqual({
      percentile: 33,
      basis: 'blended',
      sampleCount: 200,
      basisLabel: '结合 200 次匿名体检',
    });
    assertZeroForbiddenJargon(atTie.basisLabel, 'percentile-blended');

    const aboveTie = computeBlendedPercentile(60, midBuckets, 200);
    // prior(60)=0.28*200=56, real=200 -> 256/400 = 64%
    expect(aboveTie.percentile).toBe(64);

    const belowTie = computeBlendedPercentile(30, midBuckets, 200);
    // prior(30)=0.05*200=10, real=0 -> 10/400 = 2.5% -> 3%
    expect(belowTie.percentile).toBe(3);

    // 边界：100 与 499 为 blended，500 起为 live
    const b100 = new Array<number>(101).fill(0);
    b100[70] = 100;
    expect(computeBlendedPercentile(70, b100, 100)).toMatchObject({
      basis: 'blended',
      sampleCount: 100,
      basisLabel: '结合 100 次匿名体检',
    });
    const b499 = new Array<number>(101).fill(0);
    b499[70] = 499;
    expect(computeBlendedPercentile(70, b499, 499)).toMatchObject({
      basis: 'blended',
      sampleCount: 499,
      basisLabel: '结合 499 次匿名体检',
    });

    // realTotal >= 500 切换 live 口径并趋近真实分布，且全域保持单调非递减与 [1, 99] 边界
    const liveBuckets = new Array<number>(101).fill(0);
    liveBuckets[40] = 300;
    liveBuckets[70] = 200;
    const liveStage = computeBlendedPercentile(70, liveBuckets, 500);
    // prior(70)=0.46*200=92, real=300 + 0.5*200=400 -> 492/700 = 70.29% -> 70
    expect(liveStage).toEqual({
      percentile: 70,
      basis: 'live',
      sampleCount: 500,
      basisLabel: '基于 500 次匿名体检',
    });
    assertZeroForbiddenJargon(liveStage.basisLabel, 'percentile-live');

    let prev = 0;
    for (let s = 0; s <= 100; s += 1) {
      const p = computeBlendedPercentile(s, liveBuckets, 500).percentile;
      expect(p).toBeGreaterThanOrEqual(1);
      expect(p).toBeLessThanOrEqual(99);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
  });

  it('triggers high-score celebration strictly by single-source rules', () => {
    // 缺分 / 非法分不触发
    expect(isHighScoreCelebration({ score: null })).toBe(false);
    expect(isHighScoreCelebration({ score: Number.NaN })).toBe(false);

    // 首次/普通报告：>= 90 触发，< 90 不触发
    expect(isHighScoreCelebration({ score: 95 })).toBe(true);
    expect(isHighScoreCelebration({ score: 90 })).toBe(true);
    expect(isHighScoreCelebration({ score: 89 })).toBe(false);
    expect(isHighScoreCelebration({ score: 85 })).toBe(false);
    expect(isHighScoreCelebration({ score: 63 })).toBe(false);

    // 复测报告：>= 90 必触发；或 improved/partial 且 >= 85 且 totalDelta >= 15 触发
    expect(
      isHighScoreCelebration({ score: 85, retestOutcome: 'partial', totalDelta: 22 }),
    ).toBe(true);
    expect(
      isHighScoreCelebration({ score: 85, retestOutcome: 'improved', totalDelta: 15 }),
    ).toBe(true);
    expect(
      isHighScoreCelebration({ score: 91, retestOutcome: 'improved', totalDelta: 40 }),
    ).toBe(true);
    expect(
      isHighScoreCelebration({ score: 90, retestOutcome: 'no_change', totalDelta: 0 }),
    ).toBe(true);

    // 复测反例：提分不足 15 / 分数不足 85 / 无改善 / 变差
    expect(
      isHighScoreCelebration({ score: 85, retestOutcome: 'improved', totalDelta: 14 }),
    ).toBe(false);
    expect(
      isHighScoreCelebration({ score: 84, retestOutcome: 'improved', totalDelta: 25 }),
    ).toBe(false);
    expect(
      isHighScoreCelebration({ score: 88, retestOutcome: 'no_change', totalDelta: 20 }),
    ).toBe(false);
    expect(
      isHighScoreCelebration({ score: 86, retestOutcome: 'worse', totalDelta: -5 }),
    ).toBe(false);
  });
});

describe('network-boost presets, 4 OS guides, AI prompts and sanitization', () => {
  it('matches exact v0.8 before/after scores (both with and without speed test) for all 5 scenarios', () => {
    const expected: Array<{
      id: BoostScenarioId;
      beforeWithSpeed: number;
      beforeNoSpeed: number;
      afterWithSpeed: number;
      afterNoSpeed: number;
      expectedOutcomeWithSpeed: 'improved' | 'partial' | 'no_change';
    }> = [
      {
        id: 'hotel-dns',
        beforeWithSpeed: 63,
        beforeNoSpeed: 64,
        afterWithSpeed: 85,
        afterNoSpeed: 91,
        expectedOutcomeWithSpeed: 'partial',
      },
      {
        id: 'proxy-detour',
        beforeWithSpeed: 51,
        beforeNoSpeed: 48,
        afterWithSpeed: 91,
        afterNoSpeed: 92,
        expectedOutcomeWithSpeed: 'improved',
      },
      {
        id: 'ipv6-blackhole',
        beforeWithSpeed: 60,
        beforeNoSpeed: 54,
        afterWithSpeed: 88,
        afterNoSpeed: 89,
        expectedOutcomeWithSpeed: 'improved',
      },
      {
        id: 'upload-bloat',
        beforeWithSpeed: 62,
        beforeNoSpeed: 69,
        afterWithSpeed: 86,
        afterNoSpeed: 89,
        expectedOutcomeWithSpeed: 'improved',
      },
      {
        id: 'healthy',
        beforeWithSpeed: 95,
        beforeNoSpeed: 95,
        afterWithSpeed: 95,
        afterNoSpeed: 95,
        expectedOutcomeWithSpeed: 'no_change',
      },
    ];

    expect(BOOST_PRESET_LIST).toHaveLength(5);

    for (const row of expected) {
      const repWith = getPresetReport(row.id, { includesSpeedTest: true });
      const repWithout = getPresetReport(row.id, { includesSpeedTest: false });
      expect(repWith.totalScore, `${row.id} with speed`).toBe(row.beforeWithSpeed);
      expect(repWithout.totalScore, `${row.id} without speed`).toBe(row.beforeNoSpeed);
      expect(repWith.percentile).toEqual(computeBlendedPercentile(row.beforeWithSpeed, [], 0));
      expect(repWithout.percentile).toEqual(computeBlendedPercentile(row.beforeNoSpeed, [], 0));
      expect(repWith.measuredCount).toBe(5);
      expect(repWith.measuredWeight).toBe(100);
      expect(repWithout.measuredCount).toBe(3);
      expect(repWithout.measuredWeight).toBe(80);

      const retWith = getPresetRetestComparison(row.id, 'improved', { includesSpeedTest: true });
      const retWithout = getPresetRetestComparison(row.id, 'improved', { includesSpeedTest: false });
      expect(retWith.after.totalScore, `${row.id} after with speed`).toBe(row.afterWithSpeed);
      expect(retWithout.after.totalScore, `${row.id} after without speed`).toBe(row.afterNoSpeed);
      expect(retWith.beforePercentile).toBe(computeReferencePercentile(row.beforeWithSpeed));
      expect(retWith.afterPercentile).toBe(computeReferencePercentile(row.afterWithSpeed));
      expect(retWithout.beforePercentile).toBe(computeReferencePercentile(row.beforeNoSpeed));
      expect(retWithout.afterPercentile).toBe(computeReferencePercentile(row.afterNoSpeed));
      expect(retWith.outcome, `${row.id} outcome`).toBe(row.expectedOutcomeWithSpeed);

      if (row.id !== 'healthy') {
        const flat = getPresetRetestComparison(row.id, 'no_change', { includesSpeedTest: true });
        expect(flat.outcome, `${row.id} flat`).toBe('no_change');
        const worse = getPresetRetestComparison(row.id, 'worse', { includesSpeedTest: true });
        expect(worse.outcome, `${row.id} worse`).toBe('worse');
      }
    }
  });

  it('provides 4 OS guides with copyable parameter chips and hides CLI commands on mobile OSes', () => {
    const dnsGuide = BOOST_OS_GUIDES['hotel-dns'];
    for (const os of BOOST_ALL_OS) {
      expect(dnsGuide.steps[os]).toHaveLength(3);
    }

    const macChips = dnsGuide.steps.macOS
      .flatMap((s) => s.parts)
      .filter((p) => p.type === 'copy')
      .map((p) => p.value);
    expect(macChips).toEqual(['119.29.29.29', '223.5.5.5']);

    const androidChips = dnsGuide.steps.Android
      .flatMap((s) => s.parts)
      .filter((p) => p.type === 'copy')
      .map((p) => p.value);
    expect(androidChips).toContain('dns.alidns.com');

    expect(dnsGuide.readonlyCmd.macOS).toBeTruthy();
    expect(dnsGuide.readonlyCmd.Windows).toBeTruthy();
    expect(dnsGuide.readonlyCmd.iOS).toBeUndefined();
    expect(dnsGuide.readonlyCmd.Android).toBeUndefined();

    expect(getGuideForReport('proxy').id).toBe('proxy-detour');
    expect(getGuideForReport('ipv6').id).toBe('ipv6-blackhole');
    expect(getGuideForReport('stability').id).toBe('upload-bloat');
  });

  it('generates jargon-free, IP-free dual-mode AI prompts and admin notes even with dirty inputs', () => {
    const modes = ['agent', 'chat'] as const;
    const simModes: BoostSimRetestMode[] = ['improved', 'no_change', 'worse'];

    for (const preset of BOOST_PRESET_LIST) {
      const report = getPresetReport(preset.id, { includesSpeedTest: true, env: 'hotel' });
      assertZeroForbiddenJargon(
        `${report.bottleneckLabel} ${report.headline} ${report.summary} ${report.dimensions
          .map((d) => `${d.label} ${d.shortReadout} ${d.summary} ${d.detail} ${d.boundary}`)
          .join(' ')}`,
        `report:${preset.id}`,
      );

      for (const mode of modes) {
        for (const sim of simModes) {
          const retest = getPresetRetestComparison(preset.id, sim, { includesSpeedTest: true });
          const prompt = buildAiPrompt({
            mode,
            report,
            retest,
            os: 'macOS',
            browser: 'Chrome',
            env: 'hotel',
            symptom: 'web',
            feedback: sim === 'improved' ? 'slow' : '',
            slowTarget: 'Zoom 和测试地址 203.0.113.45 与 2408:8207::1',
          });

          expect(containsIpLiteral(prompt), `${preset.id}/${mode}/${sim} must not leak IP`).toBe(
            false,
          );
          expect(prompt).not.toContain('203.0.113.45');
          expect(prompt).not.toContain('2408:8207::1');
          assertZeroForbiddenJargon(prompt, `prompt:${preset.id}/${mode}/${sim}`);

          if (mode === 'agent') {
            expect(prompt).toContain('只读优先');
            expect(prompt).toContain('征得我同意');
            expect(prompt).toContain('一键回滚命令');
            expect(prompt).toContain('改完了，复测');
          } else {
            expect(prompt).toContain('通俗大白话');
            expect(prompt).toContain('改完了，复测');
          }
        }
      }

      const adminNote = buildAdminNote({
        report,
        os: 'Windows',
        browser: 'Edge',
        env: 'corp',
      });
      expect(containsIpLiteral(adminNote)).toBe(false);
      assertZeroForbiddenJargon(adminNote, `admin:${preset.id}`);
    }

    // sanitizeBoostText 显式校验（含紧邻中文、括号、标点的 IPv6 与误伤防护）
    const scrubbed = sanitizeBoostText(
      '我的出口 198.51.100.77 和 2001:db8::99 命中了 D1 Bufferbloat Captive Portal 权重重归一',
    );
    expect(containsIpLiteral(scrubbed)).toBe(false);
    assertZeroForbiddenJargon(scrubbed, 'sanitizeBoostText');

    expect(sanitizeBoostText('卡在2408:8207::1上')).toBe('卡在[已脱敏]上');
    expect(sanitizeBoostText('访问(2408:8207::1)慢')).toBe('访问([已脱敏])慢');
    expect(sanitizeBoostText('2408:8207::1，很慢')).toBe('[已脱敏]，很慢');
    expect(sanitizeBoostText('出口2001:0db8:85a3:0000:0000:8a2e:0370:7334异常')).toBe(
      '出口[已脱敏]异常',
    );
    expect(sanitizeBoostText('卡在203.0.113.45上')).toBe('卡在[已脱敏]上');
    // 常规 URL、时间戳、C++ 符号不得误伤
    expect(sanitizeBoostText('访问 https://ipqc.cc/network-boost 于 12-14 22:30:15 排查 std::vector')).toBe(
      '访问 https://ipqc.cc/network-boost 于 12-14 22:30:15 排查 std::vector',
    );
    const chineseIpv6Prompt = buildAiPrompt({
      mode: 'chat',
      report: getPresetReport('ipv6-blackhole', { includesSpeedTest: false }),
      os: 'macOS',
      browser: 'Chrome',
      env: 'home',
      symptom: 'web',
      slowTarget: '卡在2408:8207::1上且访问(2408:8207::2)很慢',
    });
    expect(chineseIpv6Prompt).not.toContain('2408:8207');
    expect(chineseIpv6Prompt).toContain('https://ipqc.cc/network-boost');
  });
});

describe('network-boost live engine, manual bandwidth, history and ping route', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      // @ts-expect-error test cleanup
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
    if (originalDocument === undefined) {
      // @ts-expect-error test cleanup
      delete globalThis.document;
    } else {
      globalThis.document = originalDocument;
    }
  });

  it('detects OS and browser safely in SSR and across all 4 OS families', () => {
    expect(detectClientEnv('', '')).toEqual({
      os: 'macOS',
      browser: '浏览器',
      isDesktop: true,
    });
    expect(
      detectClientEnv(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
        'macOS',
      ),
    ).toEqual({ os: 'macOS', browser: 'Chrome', isDesktop: true });
    expect(
      detectClientEnv(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
        'Windows',
      ),
    ).toEqual({ os: 'Windows', browser: 'Edge', isDesktop: true });
    expect(
      detectClientEnv(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
        'iPhone',
      ),
    ).toEqual({ os: 'iOS', browser: 'Safari', isDesktop: false });
    expect(
      detectClientEnv(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',
        'Android',
      ),
    ).toEqual({ os: 'Android', browser: 'Chrome', isDesktop: false });
  });

  it('runs a data-saving 3-phase scan with 0 speed requests, honest unmeasured speed dims, and zero IP leaks', async () => {
    const progressEvents: BoostScanProgress[] = [];
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes('/api/network-boost/ping')) {
        return new Response(JSON.stringify({ ok: true, ts: Date.now() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/whoami')) {
        return new Response(
          JSON.stringify({
            ip: '203.0.113.88',
            isPrivate: false,
            cfCountry: 'CN',
            detectedVia: 'cf-connecting-ip',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('icanhazip.com') && url.includes('ipv4')) {
        return new Response('203.0.113.88\n', { status: 200 });
      }
      if (url.includes('icanhazip.com') && url.includes('ipv6')) {
        return new Response('2408:8207:100::1\n', { status: 200 });
      }
      if (url.includes('myip.ipip.net')) {
        return new Response(
          JSON.stringify({ data: { ip: '203.0.113.88', location: ['中国', '上海', '联通'] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('cloudflare-cn.com')) {
        return new Response('ip=2408:8207:100::1\nloc=CN\ncolo=SHA\n', { status: 200 });
      }
      if (url.includes('/cdn-cgi/trace')) {
        return new Response('ip=203.0.113.88\nloc=CN\ncolo=HKG\n', { status: 200 });
      }
      if (url.includes('browserleaks.net')) {
        return new Response(
          JSON.stringify({ '223.5.5.5': ['CN', 'China', 'Alibaba DNS'] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('fastly-analytics.com')) {
        return new Response(
          JSON.stringify({
            dns_resolver_info: { ip: '223.5.5.5', cc: 'CN', as_name: 'ALIBABA' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('', { status: 200 });
    };

    const report = await runNetworkBoostScan({
      env: 'home',
      symptom: 'web',
      includeSpeedTest: false,
      pingCount: 6,
      pingIntervalMs: 0,
      fetchImpl: mockFetch,
      onProgress: (p) => progressEvents.push(p),
    });

    // 省流模式必须 0 请求发往任何测速节点
    expect(
      requestedUrls.filter(
        (u) =>
          u.includes('speed.cloudflare.com') || u.includes('/down?') || u.includes('/up?'),
      ),
    ).toHaveLength(0);

    expect(report.origin).toBe('live');
    expect(report.includesSpeedTest).toBe(false);
    expect(report.speedTestSkipped).toBe(true);
    expect(report.speedTestFailed).toBe(false);
    expect(report.speedNodeLabel).toBeNull();
    expect(report.measuredCount).toBe(3);
    expect(report.measuredWeight).toBe(80);
    expect(report.totalScore).not.toBeNull();
    expect(report.percentile).toEqual(computeBlendedPercentile(report.totalScore!, [], 0));
    expect(report.dimensions[3]).toMatchObject({ key: 'bandwidth', measured: false, score: null });
    expect(report.dimensions[4]).toMatchObject({ key: 'bufferbloat', measured: false, score: null });
    expect(report.metrics.pingSamplesMs).toHaveLength(6);
    expect(report.metrics.resolverNames).toContain('阿里公共 DNS');
    // 未获取真实独立 DNS timing 时绝不造假 0ms
    expect(report.metrics.dnsExactTiming).toBe(false);
    expect(report.metrics.dnsMs).toBeNull();
    expect(progressEvents.length).toBeGreaterThanOrEqual(8);
    expect(progressEvents.at(-1)?.steps).toHaveLength(4);
    expect(progressEvents.at(-1)?.steps.map((s) => s.key)).toEqual([
      'page_start',
      'stability',
      'route_health',
      'safety',
    ]);
    expect(progressEvents.at(-1)?.percent).toBe(100);

    // 整份报告 JSON 中绝不能包含用户公网 IP 或内部黑话/排期文案
    const serialized = JSON.stringify(report);
    expect(containsIpLiteral(serialized)).toBe(false);
    expect(serialized).not.toContain('203.0.113.88');
    expect(serialized).not.toContain('2408:8207:100::1');
    assertZeroForbiddenJargon(
      `${report.headline} ${report.summary} ${report.dimensions
        .map((d) => `${d.label} ${d.shortReadout} ${d.summary} ${d.detail} ${d.boundary}`)
        .join(' ')}`,
      'live-report-3phase',
    );
  });

  it('aborts cleanly on caller AbortSignal and marks visibility interruption without counting timeouts', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runNetworkBoostScan({
        signal: controller.signal,
        pingCount: 6,
        pingIntervalMs: 0,
      }),
    ).rejects.toThrow(/取消|abort/i);

    // 模拟页面切到后台（visibilitychange -> hidden）
    const listeners: Array<() => void> = [];
    let visibilityState: 'visible' | 'hidden' = 'visible';
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get visibilityState() {
          return visibilityState;
        },
        addEventListener: (event: string, cb: () => void) => {
          if (event === 'visibilitychange') listeners.push(cb);
        },
        removeEventListener: (event: string, cb: () => void) => {
          if (event === 'visibilitychange') {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          }
        },
      },
    });

    let callCount = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/network-boost/ping')) {
        callCount += 1;
        if (callCount === 4) {
          visibilityState = 'hidden';
          for (const cb of [...listeners]) cb();
          throw new DOMException('Aborted', 'AbortError');
        }
        return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    const report = await runNetworkBoostScan({
      pingCount: 10,
      pingIntervalMs: 0,
      fetchImpl: mockFetch,
    });
    expect(report.interruptedByVisibility).toBe(true);
    // 切后台中断绝不记为超时
    expect(report.metrics.pingTimeouts).toBe(0);
    // 事件监听已被彻底回收
    expect(listeners).toHaveLength(0);
  });

  it('applies and clears manual bandwidth with 90-weight recalculation and builds real retest comparisons', () => {
    const base = getPresetReport('hotel-dns', { includesSpeedTest: false });
    expect(base.totalScore).toBe(64);
    expect(base.measuredWeight).toBe(80);

    // 手填 12.5 MB/s -> 100 Mbps -> 88 分 -> (20*30 + 90*30 + 90*20 + 88*10) / 90 = 66 分
    const updated = applyManualBandwidth(base, { down: 12.5, up: 3, unit: 'MB/s' });
    expect(updated.totalScore).toBe(66);
    expect(updated.percentile).toEqual(computeBlendedPercentile(66, [], 0));
    expect(updated.measuredCount).toBe(4);
    expect(updated.measuredWeight).toBe(90);
    expect(updated.manualBandwidth).toMatchObject({
      rawDown: 12.5,
      rawUp: 3,
      unit: 'MB/s',
      downMbps: 100,
      upMbps: 24,
      score: 88,
    });

    // 无效手填保持原报告不变
    expect(applyManualBandwidth(base, { down: -5, unit: 'Mbps' }).totalScore).toBe(64);

    // 清除手填还原 64 分与 80 权重
    const cleared = applyManualBandwidth(updated, null);
    expect(cleared.totalScore).toBe(64);
    expect(cleared.percentile).toEqual(computeBlendedPercentile(64, [], 0));
    expect(cleared.measuredCount).toBe(3);
    expect(cleared.measuredWeight).toBe(80);
    expect(cleared.manualBandwidth).toBeNull();

    // 真实复测对比
    const before = getPresetReport('proxy-detour', { includesSpeedTest: false });
    const after = getPresetRetestComparison('proxy-detour', 'improved', {
      includesSpeedTest: false,
    }).after;
    const comparison = buildRetestComparison(before, after, { env: 'home' });
    expect(comparison.outcome).toBe('improved');
    expect(comparison.totalDelta).toBe(92 - 48);
    expect(comparison.primaryDelta).toBe(95 - 25);
    expect(comparison.beforePercentile).toBe(computeReferencePercentile(48));
    expect(comparison.afterPercentile).toBe(computeReferencePercentile(92));

    // 实时健康报告手填极低带宽时联动更新主瓶颈，清除后恢复
    const liveHealthy = {
      ...getPresetReport('healthy', { includesSpeedTest: false }),
      origin: 'live' as const,
    };
    const lowBw = applyManualBandwidth(liveHealthy, { down: 3, up: 1, unit: 'Mbps' });
    expect(lowBw.primaryKey).toBe('bandwidth');
    expect(lowBw.bottleneckLabel).toBe('核心瓶颈 · 可用带宽');
    const restored = applyManualBandwidth(lowBw, null);
    expect(restored.primaryKey).toBe('page_start');
    expect(restored.bottleneckLabel).toBe('检测结论 · 全部健康');
  });

  it('classifies proxy detour and honestly distinguishes exact DNS timing vs reused connections', async () => {
    const fakeEntries: Array<Partial<PerformanceResourceTiming>> = [];
    const spy = globalThis.performance
      ? vi
          .spyOn(globalThis.performance, 'getEntriesByType')
          .mockImplementation(() => fakeEntries as PerformanceEntryList)
      : null;

    try {
      const proxyMockFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/network-boost/ping')) {
          if (url.includes('r=')) {
            fakeEntries.push({
              name: url,
              domainLookupStart: 100,
              domainLookupEnd: 132,
              connectStart: 132,
              connectEnd: 158,
              requestStart: 158,
              responseStart: 220,
            });
          }
          return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
        }
        if (url.includes('/api/whoami')) {
          return new Response(
            JSON.stringify({
              ip: '198.51.100.22',
              isPrivate: false,
              cfCountry: 'US',
              detectedVia: 'cf-connecting-ip',
            }),
            { status: 200 },
          );
        }
        if (url.includes('icanhazip.com') && url.includes('ipv4')) {
          return new Response('198.51.100.22\n', { status: 200 });
        }
        if (url.includes('myip.ipip.net')) {
          return new Response(
            JSON.stringify({ data: { ip: '198.51.100.22', location: ['美国', '加州'] } }),
            { status: 200 },
          );
        }
        if (url.includes('cloudflare-cn.com')) {
          return new Response('ip=198.51.100.22\nloc=US\ncolo=LAX\n', { status: 200 });
        }
        return new Response('', { status: 404 });
      };

      const report = await runNetworkBoostScan({
        includeSpeedTest: false,
        pingCount: 6,
        pingIntervalMs: 0,
        fetchImpl: proxyMockFetch,
      });

      expect(report.metrics.dnsExactTiming).toBe(true);
      expect(report.metrics.dnsMs).toBe(32);
      expect(report.metrics.domesticDetourSuspected).toBe(true);
      expect(report.bottleneck).toBe('proxy');
      expect(report.scenarioId).toBe('proxy-detour');
      expect(containsIpLiteral(JSON.stringify(report))).toBe(false);
    } finally {
      spy?.mockRestore();
    }
  });

  it('keeps page_start readouts and breakdown consistent with capped score when IPv6 blackhole fallback occurs', async () => {
    let fakeClock = 1000;
    const nowSpy = vi.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeClock);

    try {
      const ipv6BlackholeFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/network-boost/ping')) {
          fakeClock += 2;
          return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
        }
        if (url.includes('/api/whoami')) {
          fakeClock += 5;
          return new Response(
            JSON.stringify({
              ip: '203.0.113.55',
              isPrivate: false,
              cfCountry: 'CN',
              detectedVia: 'cf-connecting-ip',
            }),
            { status: 200 },
          );
        }
        if (url.includes('icanhazip.com') && url.includes('ipv4')) {
          fakeClock += 25;
          return new Response('203.0.113.55\n', { status: 200 });
        }
        if (url.includes('ipv6.icanhazip.com') || url.includes('api6.ipify.org')) {
          // 等待同批 IPv4 / 国内探测先落定，再模拟国际纯 AAAA 探测超时 2600ms
          await new Promise((resolve) => setTimeout(resolve, 5));
          fakeClock += 2600;
          throw new DOMException('Timeout', 'AbortError');
        }
        if (url.includes('myip.ipip.net')) {
          fakeClock += 20;
          return new Response(
            JSON.stringify({ data: { ip: '203.0.113.55', location: ['中国', '北京', '联通'] } }),
            { status: 200 },
          );
        }
        if (url.includes('cloudflare-cn.com')) {
          fakeClock += 22;
          return new Response('ip=2408:8207:200::1\nloc=CN\ncolo=BJS\n', { status: 200 });
        }
        return new Response('', { status: 404 });
      };

      const report = await runNetworkBoostScan({
        includeSpeedTest: false,
        pingCount: 6,
        pingIntervalMs: 0,
        fetchImpl: ipv6BlackholeFetch,
      });

      const pageStart = report.dimensions.find((d) => d.key === 'page_start')!;
      const routeHealth = report.dimensions.find((d) => d.key === 'route_health')!;

      expect(report.bottleneck).toBe('ipv6');
      expect(report.scenarioId).toBe('ipv6-blackhole');
      expect(report.metrics.ipv6TimeoutMs).toBeGreaterThanOrEqual(2500);
      expect(pageStart.score).toBe(30);
      expect(routeHealth.score).toBeLessThanOrEqual(25);
      // 分数被 IPv6 回退压低时，短读数与账单文案必须自洽，不能只显示 "首包 2 ms"
      expect(pageStart.shortReadout).toContain('双栈回退');
      expect(pageStart.shortReadout).not.toMatch(/^首包\s+\d+\s*ms$/);
      expect(pageStart.summary).toContain('IPv6 超时回退');
      expect(pageStart.summary).toContain('首包');
      expect(pageStart.detail).toContain('IPv6 超时回退');
      expect(pageStart.detail).toContain('双栈');
      expect(containsIpLiteral(JSON.stringify(report))).toBe(false);
      assertZeroForbiddenJargon(
        `${pageStart.shortReadout} ${pageStart.summary} ${pageStart.detail}`,
        'ipv6-blackhole-page-start',
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('persists isolated desensitized history up to 15 records without touching other storage keys', () => {
    const map = new Map<string, string>();
    map.set('ipqc:history:v1', JSON.stringify([{ untouched: true }]));
    const fakeStorage: Storage = {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (key) => map.get(key) ?? null,
      key: (idx) => [...map.keys()][idx] ?? null,
      removeItem: (key) => {
        map.delete(key);
      },
      setItem: (key, val) => {
        map.set(key, val);
      },
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: fakeStorage },
    });

    for (let i = 0; i < BOOST_HISTORY_MAX_ITEMS + 4; i += 1) {
      const rep = getPresetReport('hotel-dns', { includesSpeedTest: false });
      saveBoostRecord(
        {
          ...rep,
          id: `rec-${i}`,
          headline: `样本 ${i} 含测试地址 203.0.113.${i + 1}`,
        },
        { env: 'hotel', os: 'macOS' },
      );
    }

    const loaded = loadBoostHistory();
    expect(loaded).toHaveLength(BOOST_HISTORY_MAX_ITEMS);
    expect(loaded[0].id).toBe(`rec-${BOOST_HISTORY_MAX_ITEMS + 3}`);
    expect(containsIpLiteral(map.get(BOOST_HISTORY_STORAGE_KEY) ?? '')).toBe(false);

    clearBoostHistory();
    expect(loadBoostHistory()).toEqual([]);
    // 原有 history.ts 键完全不受影响
    expect(map.get('ipqc:history:v1')).toBe(JSON.stringify([{ untouched: true }]));
  });

  it('serves ultra-lightweight no-store JSON from /api/network-boost/ping', async () => {
    expect(pingDynamic).toBe('force-dynamic');
    const res = await pingGet();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('timing-allow-origin')).toBe('*');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const rawText = await res.text();
    expect(rawText.length).toBeLessThan(64);
    const body = JSON.parse(rawText) as { ok: boolean; ts: number };
    expect(body.ok).toBe(true);
    expect(typeof body.ts).toBe('number');
    expect(body.ts).toBeGreaterThan(0);
  });

  it('serves zero-privacy anonymous score buckets via /api/network-boost/stats GET & POST with strict validation', async () => {
    vi.resetModules();
    const statsRoute = await import('@/app/api/network-boost/stats/route');
    expect(statsRoute.dynamic).toBe('force-dynamic');

    // 初始 GET ?score=94 -> percentile 95, sampleCount 0
    const getRes = await statsRoute.GET(
      new Request('http://localhost/api/network-boost/stats?score=94'),
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('cache-control')).toContain('no-store');
    expect(getRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const getBody = await getRes.json();
    expect(getBody).toEqual({
      percentile: 95,
      basis: 'reference',
      sampleCount: 0,
      basisLabel: '参考公开体验分布',
    });

    // GET 非法参数一律返回 400
    for (const badUrl of [
      'http://localhost/api/network-boost/stats',
      'http://localhost/api/network-boost/stats?score=',
      'http://localhost/api/network-boost/stats?score=%20%20',
      'http://localhost/api/network-boost/stats?score=abc',
      'http://localhost/api/network-boost/stats?score=-1',
      'http://localhost/api/network-boost/stats?score=101',
      'http://localhost/api/network-boost/stats?score=999',
      'http://localhost/api/network-boost/stats?score=NaN',
    ]) {
      const badRes = await statsRoute.GET(new Request(badUrl));
      expect(badRes.status, `GET ${badUrl}`).toBe(400);
      expect(badRes.headers.get('cache-control')).toContain('no-store');
    }

    // POST 合法整数分数累加分桶并返回最新 BoostPercentileInfo
    const post1 = await statsRoute.POST(
      new Request('http://localhost/api/network-boost/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: 94 }),
      }),
    );
    expect(post1.status).toBe(200);
    expect(post1.headers.get('cache-control')).toContain('no-store');
    expect(post1.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const post1Body = await post1.json();
    expect(post1Body.sampleCount).toBe(1);
    expect(post1Body.basis).toBe('reference');
    expect(post1Body.percentile).toBeGreaterThanOrEqual(1);
    expect(post1Body.percentile).toBeLessThanOrEqual(99);

    // 再 POST 一次 63 分
    const post2 = await statsRoute.POST(
      new Request('http://localhost/api/network-boost/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: 63 }),
      }),
    );
    expect(post2.status).toBe(200);
    expect((await post2.json()).sampleCount).toBe(2);

    // POST 非法载荷全部返回 400 且不污染累计次数
    for (const rawPayload of [
      JSON.stringify({ score: 999 }),
      JSON.stringify({ score: -1 }),
      JSON.stringify({ score: 94.5 }),
      JSON.stringify({ score: '94' }),
      JSON.stringify({ score: null }),
      JSON.stringify({}),
      JSON.stringify([94]),
      'not-valid-json',
    ]) {
      const badPost = await statsRoute.POST(
        new Request('http://localhost/api/network-boost/stats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: rawPayload,
        }),
      );
      expect(badPost.status, `POST ${rawPayload}`).toBe(400);
      expect(badPost.headers.get('cache-control')).toContain('no-store');
    }

    // POST 非法 Content-Length 返回 400
    for (const badCl of ['-1', 'abc', '12.5']) {
      const badClRes = await statsRoute.POST(
        new Request('http://localhost/api/network-boost/stats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': badCl },
        }),
      );
      expect(badClRes.status, `POST Content-Length=${badCl}`).toBe(400);
      expect(badClRes.headers.get('cache-control')).toContain('no-store');
      expect(badClRes.headers.get('x-content-type-options')).toBe('nosniff');
    }

    // POST 超大请求体（声明 Content-Length 超限与流式 chunked 超限）返回 413 并提前取消读取
    const oversizedCl = await statsRoute.POST(
      new Request('http://localhost/api/network-boost/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': '512' },
      }),
    );
    expect(oversizedCl.status).toBe(413);
    expect(oversizedCl.headers.get('cache-control')).toContain('no-store');
    expect(oversizedCl.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(oversizedCl.headers.get('x-content-type-options')).toBe('nosniff');

    const oversizedDirect = await statsRoute.POST(
      new Request('http://localhost/api/network-boost/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: 94, pad: 'x'.repeat(400) }),
      }),
    );
    expect(oversizedDirect.status).toBe(413);
    expect(oversizedDirect.headers.get('cache-control')).toContain('no-store');

    let statsChunksSent = 0;
    const chunkedOversize = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (statsChunksSent >= 20) {
          controller.close();
          return;
        }
        statsChunksSent += 1;
        controller.enqueue(new Uint8Array(64).fill(0x61));
      },
    });
    const oversizedChunked = await statsRoute.POST(
      new Request('http://localhost/api/network-boost/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: chunkedOversize,
        duplex: 'half',
      } as RequestInit),
    );
    expect(oversizedChunked.status).toBe(413);
    expect(oversizedChunked.headers.get('cache-control')).toContain('no-store');
    expect(oversizedChunked.headers.get('x-content-type-options')).toBe('nosniff');
    expect(statsChunksSent).toBeLessThan(20);

    // 验证非法请求未增加 sampleCount
    const afterCheck = await statsRoute.GET(
      new Request('http://localhost/api/network-boost/stats?score=94'),
    );
    expect(afterCheck.status).toBe(200);
    expect((await afterCheck.json()).sampleCount).toBe(2);
  });

  it('submits only { score } via submitAnonymousBoostScore and fails silently without throwing', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const okFetch: typeof fetch = async (input, init) => {
      calls.push({ url: typeof input === 'string' ? input : input.toString(), init });
      return new Response(
        JSON.stringify({
          percentile: 95,
          basis: 'blended',
          sampleCount: 120,
          basisLabel: '结合 120 次匿名体检',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const result = await submitAnonymousBoostScore(94, { fetchImpl: okFetch });
    expect(result).toEqual({
      percentile: 95,
      basis: 'blended',
      sampleCount: 120,
      basisLabel: '结合 120 次匿名体检',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/network-boost/stats');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.credentials).toBe('omit');
    expect(calls[0].init?.body).toBe(JSON.stringify({ score: 94 }));

    // 非法分数不发请求直接返回 null
    expect(await submitAnonymousBoostScore(-1, { fetchImpl: okFetch })).toBeNull();
    expect(await submitAnonymousBoostScore(101, { fetchImpl: okFetch })).toBeNull();
    expect(await submitAnonymousBoostScore(Number.NaN, { fetchImpl: okFetch })).toBeNull();
    expect(calls).toHaveLength(1);

    // 接口报错或网络异常静默返回 null，绝不抛错
    const errFetch: typeof fetch = async () => new Response('boom', { status: 500 });
    expect(await submitAnonymousBoostScore(85, { fetchImpl: errFetch })).toBeNull();

    const throwFetch: typeof fetch = async () => {
      throw new Error('network down');
    };
    expect(await submitAnonymousBoostScore(85, { fetchImpl: throwFetch })).toBeNull();
  });

  it('runs default 5/5 real speed + concurrent bufferbloat scan via Cloudflare fallback without calling __results/__aim', async () => {
    let fakeClock = 10_000;
    const nowSpy = vi.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeClock);
    const seenUrls: string[] = [];
    const progressEvents: BoostScanProgress[] = [];
    let speedPhase: 'idle' | 'down' | 'up' = 'idle';
    let downTotalRequested = 0;
    let upTotalSent = 0;

    try {
      const cfSpeedFetch: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        seenUrls.push(url);

        if (url.includes('/api/network-boost/ping')) {
          fakeClock += 18;
          return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
        }
        if (url.includes('/api/whoami')) {
          fakeClock += 15;
          return new Response(
            JSON.stringify({
              ip: '203.0.113.88',
              isPrivate: false,
              cfCountry: 'CN',
              detectedVia: 'cf-connecting-ip',
            }),
            { status: 200 },
          );
        }
        if (url.includes('icanhazip.com') && url.includes('ipv4')) {
          fakeClock += 24;
          return new Response('203.0.113.88\n', { status: 200 });
        }
        if (url.includes('icanhazip.com') && url.includes('ipv6')) {
          fakeClock += 26;
          return new Response('2408:8207:100::1\n', { status: 200 });
        }
        if (url.includes('myip.ipip.net')) {
          fakeClock += 20;
          return new Response(
            JSON.stringify({ data: { ip: '203.0.113.88', location: ['中国', '上海', '联通'] } }),
            { status: 200 },
          );
        }
        if (url.includes('cloudflare-cn.com')) {
          fakeClock += 22;
          return new Response('ip=2408:8207:100::1\nloc=CN\ncolo=SHA\n', { status: 200 });
        }
        if (url.includes('speed.cloudflare.com/__down')) {
          const parsed = new URL(url);
          const bytes = Number(parsed.searchParams.get('bytes') ?? '0');
          if (bytes === 0) {
            // 同节点空闲 42ms；下载满载 56ms（+14ms）；上传满载 64ms（+22ms）
            const rtt = speedPhase === 'up' ? 64 : speedPhase === 'down' ? 56 : 42;
            fakeClock += rtt;
            return new Response('', {
              status: 200,
              headers: {
                'cf-meta-colo': 'LAX',
                'timing-allow-origin': '*',
                'access-control-allow-origin': '*',
              },
            });
          }
          speedPhase = 'down';
          downTotalRequested += bytes;
          const blockStart = fakeClock;
          // 让本块并行启动的第 1 次负载 ping 先在同一时间轴上完成，再推进到本块传输结束
          await new Promise((resolve) => setTimeout(resolve, 2));
          // 模拟 ~100 Mbps 下载速率（1MB=84ms, 2MB=168ms, 4MB=336ms，均 > 56ms 负载 ping）
          const transferMs = Math.max(20, Math.round((bytes * 8) / (100 * 1000)));
          fakeClock = Math.max(fakeClock, blockStart + transferMs);
          return new Response(new Uint8Array(bytes), {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'cf-meta-colo': 'LAX',
              'timing-allow-origin': '*',
            },
          });
        }
        if (url.includes('speed.cloudflare.com/__up')) {
          speedPhase = 'up';
          const bodyBytes =
            init?.body instanceof Uint8Array
              ? init.body.byteLength
              : init?.body instanceof ArrayBuffer
                ? init.body.byteLength
                : 0;
          upTotalSent += bodyBytes;
          const blockStart = fakeClock;
          await new Promise((resolve) => setTimeout(resolve, 2));
          // 模拟 ~30 Mbps 上传速率（512KB=137ms, 1MB=273ms, 2MB=546ms，均 > 64ms 负载 ping）
          const transferMs = Math.max(20, Math.round((bodyBytes * 8) / (30 * 1000)));
          fakeClock = Math.max(fakeClock, blockStart + transferMs);
          return new Response('ok', {
            status: 200,
            headers: { 'cf-meta-colo': 'LAX' },
          });
        }
        return new Response('', { status: 200 });
      };

      const report = await runNetworkBoostScan({
        pingCount: 6,
        pingIntervalMs: 0,
        speedLoadPingIntervalMs: 30,
        fetchImpl: cfSpeedFetch,
        onProgress: (p) => progressEvents.push(p),
      });

      // 严禁调用 Cloudflare 上报接口
      expect(seenUrls.some((u) => u.includes('/__results') || u.includes('/__aim'))).toBe(false);
      // 总流量严格低于硬上限（13.25 MB 下载 / 6.75 MB 上传）
      expect(downTotalRequested).toBeGreaterThan(0);
      expect(downTotalRequested).toBeLessThanOrEqual(13_893_632);
      expect(upTotalSent).toBeGreaterThan(0);
      expect(upTotalSent).toBeLessThanOrEqual(7_077_888);

      expect(report.includesSpeedTest).toBe(true);
      expect(report.speedTestSkipped).toBe(false);
      expect(report.speedTestFailed).toBe(false);
      expect(report.speedNodeLabel).toBe('Cloudflare 边缘 (LAX)');
      expect(report.measuredCount).toBe(5);
      expect(report.measuredWeight).toBe(100);
      expect(report.metrics.downMbps).toBeGreaterThan(80);
      expect(report.metrics.upMbps).toBeGreaterThan(20);
      expect(report.metrics.speedIdleMs).toBe(42);
      expect(report.metrics.loadDeltaMs).toBeGreaterThanOrEqual(10);

      const bwDim = report.dimensions.find((d) => d.key === 'bandwidth')!;
      const bbDim = report.dimensions.find((d) => d.key === 'bufferbloat')!;
      expect(bwDim).toMatchObject({ measured: true, source: 'auto' });
      expect(bwDim.score).toBeGreaterThanOrEqual(80);
      expect(bwDim.summary).toContain('Cloudflare 边缘 (LAX)');
      expect(bbDim).toMatchObject({ measured: true, source: 'auto' });
      expect(bbDim.score).toBeGreaterThanOrEqual(70);
      expect(bbDim.detail).toContain('42 ms');

      // 流式进度包含 6 步（含位于 route_health 与 bandwidth 之间的 safety）并推送实时测速读数
      expect(progressEvents.at(-1)?.steps).toHaveLength(6);
      expect(progressEvents.at(-1)?.steps.map((s) => s.key)).toEqual([
        'page_start',
        'stability',
        'route_health',
        'safety',
        'bandwidth',
        'bufferbloat',
      ]);
      expect(progressEvents.some((p) => (p.latestDownMbps ?? 0) > 0)).toBe(true);
      expect(progressEvents.some((p) => (p.latestUpMbps ?? 0) > 0)).toBe(true);

      // 0 IP 泄漏 & 0 排期/内部黑话
      expect(containsIpLiteral(JSON.stringify(report))).toBe(false);
      assertZeroForbiddenJargon(
        `${report.headline} ${report.summary} ${report.dimensions
          .map((d) => `${d.label} ${d.shortReadout} ${d.summary} ${d.detail} ${d.boundary}`)
          .join(' ')}`,
        'live-5-of-5-cf',
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('uses custom speed worker endpoint, subtracts same-node idle baseline, and detects real upload bufferbloat bottleneck', async () => {
    let fakeClock = 50_000;
    const nowSpy = vi.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeClock);
    let idlePingSeq = 0;
    let phase: 'idle' | 'down' | 'up' = 'idle';

    // 验证环境变量解析与默认回退
    const customCfg = resolveSpeedEndpointConfig('https://speed.ipqc.cc/');
    expect(customCfg.mode).toBe('custom');
    expect(customCfg.pingUrl('abc')).toBe('https://speed.ipqc.cc/ping?r=abc');
    expect(customCfg.downUrl(1024, 'abc')).toBe('https://speed.ipqc.cc/down?bytes=1024&r=abc');
    expect(customCfg.upUrl('abc')).toBe('https://speed.ipqc.cc/up?r=abc');
    expect(customCfg.formatNodeLabel('HKG')).toBe('自有测速节点 (HKG)');

    const defaultCfg = resolveSpeedEndpointConfig('');
    expect(defaultCfg.mode).toBe('cloudflare');
    expect(defaultCfg.formatNodeLabel('SJC')).toBe('Cloudflare 边缘 (SJC)');

    try {
      const bloatFetch: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();

        // 同源 ping 仅 4ms（用于验证绝不会拿 4ms 当跨节点测速空闲基线！）
        if (url.includes('/api/network-boost/ping')) {
          fakeClock += 4;
          return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
        }
        if (url.includes('/api/whoami')) {
          fakeClock += 10;
          return new Response(
            JSON.stringify({
              ip: '203.0.113.10',
              isPrivate: false,
              cfCountry: 'CN',
              detectedVia: 'cf-connecting-ip',
            }),
            { status: 200 },
          );
        }
        if (url.includes('icanhazip.com') && url.includes('ipv4')) {
          fakeClock += 20;
          return new Response('203.0.113.10\n', { status: 200 });
        }
        if (url.includes('icanhazip.com') && url.includes('ipv6')) {
          fakeClock += 22;
          return new Response('2408:8207:10::1\n', { status: 200 });
        }
        if (url.includes('myip.ipip.net')) {
          fakeClock += 16;
          return new Response(
            JSON.stringify({ data: { ip: '203.0.113.10', location: ['中国', '北京', '电信'] } }),
            { status: 200 },
          );
        }
        if (url.includes('cloudflare-cn.com')) {
          fakeClock += 18;
          return new Response('ip=2408:8207:10::1\nloc=CN\ncolo=BJS\n', { status: 200 });
        }
        if (url.startsWith('https://speed.ipqc.cc/ping')) {
          if (phase === 'idle') {
            idlePingSeq += 1;
            // 第 1 次预热故意 320ms（应被丢弃），其余 5 次稳定在 120ms
            fakeClock += idlePingSeq === 1 ? 320 : 120;
          } else if (phase === 'down') {
            fakeClock += 145; // +25ms
          } else {
            fakeClock += 360; // +240ms (>=100 且 >= 120 * 1.8 = 216) -> 触发真实上传 Bufferbloat
          }
          return new Response('ok', {
            status: 200,
            headers: { 'x-edge-colo': 'HKG' },
          });
        }
        if (url.startsWith('https://speed.ipqc.cc/down')) {
          phase = 'down';
          const bytes = Number(new URL(url).searchParams.get('bytes') ?? '0');
          const blockStart = fakeClock;
          await new Promise((resolve) => setTimeout(resolve, 2));
          // 模拟 ~50 Mbps 下载速率（1MB=168ms, 2MB=336ms, 4MB=671ms，均 > 145ms 下载负载 ping）
          const transferMs = Math.max(20, Math.round((bytes * 8) / (50 * 1000)));
          fakeClock = Math.max(fakeClock, blockStart + transferMs);
          return new Response(new Uint8Array(bytes), {
            status: 200,
            headers: { 'x-edge-colo': 'HKG' },
          });
        }
        if (url.startsWith('https://speed.ipqc.cc/up')) {
          phase = 'up';
          const bodyBytes = init?.body instanceof Uint8Array ? init.body.byteLength : 0;
          const blockStart = fakeClock;
          await new Promise((resolve) => setTimeout(resolve, 2));
          // 模拟 ~10 Mbps 上传速率（512KB=420ms, 1MB=839ms, 2MB=1678ms，均 > 360ms 上传负载 ping）
          const transferMs = Math.max(25, Math.round((bodyBytes * 8) / (10 * 1000)));
          fakeClock = Math.max(fakeClock, blockStart + transferMs);
          return new Response(JSON.stringify({ ok: true, receivedBytes: bodyBytes, colo: 'HKG' }), {
            status: 200,
            headers: { 'x-edge-colo': 'HKG' },
          });
        }
        return new Response('', { status: 200 });
      };

      const report = await runNetworkBoostScan({
        speedEndpoint: 'https://speed.ipqc.cc',
        pingCount: 6,
        pingIntervalMs: 0,
        speedLoadPingIntervalMs: 30,
        fetchImpl: bloatFetch,
      });

      expect(report.speedNodeLabel).toBe('自有测速节点 (HKG)');
      expect(report.metrics.speedIdleMs).toBe(120);
      expect(report.metrics.downloadDeltaMs).toBe(25);
      // 严守同节点基线相减铁律：360 - 120 = 240（绝不是 360 - 4 = 356）
      expect(report.metrics.uploadLoadedMs).toBe(360);
      expect(report.metrics.uploadDeltaMs).toBe(240);
      expect(report.metrics.loadDeltaMs).toBe(240);

      // 真实 Bufferbloat 瓶颈识别：直接命中 stability / upload-bloat 并展示空闲 vs 上传满载对比条
      expect(report.bottleneck).toBe('stability');
      expect(report.scenarioId).toBe('upload-bloat');
      expect(report.primaryKey).toBe('bufferbloat');
      expect(report.chart.kind).toBe('compare');
      if (report.chart.kind === 'compare') {
        expect(report.chart.bars[0].value).toBe(120);
        expect(report.chart.bars[1].value).toBe(360);
      }
      expect(getGuideForReport(report).id).toBe('upload-bloat');
      assertZeroForbiddenJargon(
        `${report.bottleneckLabel} ${report.headline} ${report.summary} ${report.dimensions
          .map((d) => `${d.shortReadout} ${d.summary} ${d.detail}`)
          .join(' ')}`,
        'live-upload-bloat',
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('stops progressive speed blocks early on slow links (>2200ms) and degrades honestly when speed node is unreachable', async () => {
    // 1. 慢网早停保护：256KB 块耗时 2400ms 后不再请求 1MB/2MB/4MB
    let fakeClock = 80_000;
    const nowSpy = vi.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeClock);
    const downBlocksRequested: number[] = [];
    const upBlocksSent: number[] = [];

    try {
      const slowFetch: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/network-boost/ping')) {
          fakeClock += 35;
          return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
        }
        if (url.includes('/api/whoami')) {
          fakeClock += 20;
          return new Response(
            JSON.stringify({ ip: '203.0.113.20', isPrivate: false, cfCountry: 'CN' }),
            { status: 200 },
          );
        }
        if (url.startsWith('https://speed.ipqc.cc/ping')) {
          fakeClock += 60;
          return new Response('ok', { status: 200, headers: { 'x-edge-colo': 'SIN' } });
        }
        if (url.startsWith('https://speed.ipqc.cc/down')) {
          const bytes = Number(new URL(url).searchParams.get('bytes') ?? '0');
          downBlocksRequested.push(bytes);
          fakeClock += 2400; // > 2200ms 触发早停
          return new Response(new Uint8Array(bytes), {
            status: 200,
            headers: { 'x-edge-colo': 'SIN' },
          });
        }
        if (url.startsWith('https://speed.ipqc.cc/up')) {
          const bodyBytes = init?.body instanceof Uint8Array ? init.body.byteLength : 0;
          upBlocksSent.push(bodyBytes);
          fakeClock += 2400; // > 2200ms 触发早停
          return new Response(JSON.stringify({ ok: true, receivedBytes: bodyBytes, colo: 'SIN' }), {
            status: 200,
            headers: { 'x-edge-colo': 'SIN' },
          });
        }
        return new Response('', { status: 404 });
      };

      const slowReport = await runNetworkBoostScan({
        speedEndpoint: 'https://speed.ipqc.cc',
        pingCount: 6,
        pingIntervalMs: 0,
        fetchImpl: slowFetch,
      });

      expect(downBlocksRequested).toEqual([256 * 1024]);
      expect(upBlocksSent).toEqual([256 * 1024]);
      expect(slowReport.includesSpeedTest).toBe(true);
      expect(slowReport.metrics.downMbps).toBeGreaterThan(0);

      // 2. 测速节点被防火墙拦截：诚实标记 speedTestFailed，绝不假冒 0 Mbps，仍支持手填带宽重算
      const blockedFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/network-boost/ping')) {
          fakeClock += 22;
          return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
        }
        if (url.includes('/api/whoami')) {
          fakeClock += 15;
          return new Response(
            JSON.stringify({ ip: '203.0.113.21', isPrivate: false, cfCountry: 'CN' }),
            { status: 200 },
          );
        }
        if (url.includes('speed.cloudflare.com') || url.includes('speed.ipqc.cc')) {
          throw new Error('blocked by firewall');
        }
        return new Response('', { status: 404 });
      };

      const failedReport = await runNetworkBoostScan({
        pingCount: 6,
        pingIntervalMs: 0,
        fetchImpl: blockedFetch,
      });

      expect(failedReport.speedTestFailed).toBe(true);
      expect(failedReport.speedTestSkipped).toBe(false);
      expect(failedReport.includesSpeedTest).toBe(false);
      expect(failedReport.measuredCount).toBe(3);
      expect(failedReport.measuredWeight).toBe(80);
      expect(failedReport.metrics.downMbps).toBeNull();
      expect(failedReport.metrics.upMbps).toBeNull();
      expect(failedReport.dimensions[3]).toMatchObject({ measured: false, score: null });
      expect(failedReport.dimensions[3].detail).toContain('本次测速节点暂不可达');
      expect(failedReport.dimensions[4]).toMatchObject({ measured: false, score: null });

      const withManual = applyManualBandwidth(failedReport, { down: 12.5, up: 3, unit: 'MB/s' });
      expect(withManual.measuredCount).toBe(4);
      expect(withManual.measuredWeight).toBe(90);
      expect(withManual.manualBandwidth?.downMbps).toBe(100);
      assertZeroForbiddenJargon(
        `${failedReport.dimensions.map((d) => `${d.shortReadout} ${d.summary} ${d.detail}`).join(' ')}`,
        'live-speed-failed',
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('never misclassifies healthy IPv4 route (88) as proxy detour when only bandwidth (<60) or bufferbloat (<65) is low', async () => {
    let fakeClock = 120_000;
    const nowSpy = vi.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeClock);

    const runScenario = async (opts: {
      downMbps: number;
      upMbps: number;
      idleMs: number;
      dlLoadedMs: number;
      ulLoadedMs: number;
    }) => {
      let phase: 'idle' | 'down' | 'up' = 'idle';
      const scenarioFetch: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/network-boost/ping')) {
          fakeClock += 12; // 网页起手 96、连接稳定 96
          return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
        }
        if (url.includes('/api/whoami')) {
          fakeClock += 12;
          return new Response(
            JSON.stringify({
              ip: '203.0.113.66',
              isPrivate: false,
              cfCountry: 'CN',
              detectedVia: 'cf-connecting-ip',
            }),
            { status: 200 },
          );
        }
        if (url.includes('icanhazip.com') && url.includes('ipv4')) {
          fakeClock += 24;
          return new Response('203.0.113.66\n', { status: 200 });
        }
        if (url.includes('myip.ipip.net')) {
          fakeClock += 32; // 国内直连正常 -> domesticDetourSuspected=false, 单栈 IPv4 -> route_health=88
          return new Response(
            JSON.stringify({ data: { ip: '203.0.113.66', location: ['中国', '上海', '电信'] } }),
            { status: 200 },
          );
        }
        if (url.includes('speed.cloudflare.com/__down')) {
          const parsed = new URL(url);
          const bytes = Number(parsed.searchParams.get('bytes') ?? '0');
          if (bytes === 0) {
            fakeClock +=
              phase === 'up' ? opts.ulLoadedMs : phase === 'down' ? opts.dlLoadedMs : opts.idleMs;
            return new Response('', {
              status: 200,
              headers: { 'cf-meta-colo': 'LAX', 'timing-allow-origin': '*' },
            });
          }
          phase = 'down';
          const blockStart = fakeClock;
          await new Promise((resolve) => setTimeout(resolve, 2));
          const transferMs = Math.max(40, Math.round((bytes * 8) / (opts.downMbps * 1000)));
          fakeClock = Math.max(fakeClock, blockStart + transferMs);
          return new Response(new Uint8Array(bytes), {
            status: 200,
            headers: { 'cf-meta-colo': 'LAX' },
          });
        }
        if (url.includes('speed.cloudflare.com/__up')) {
          phase = 'up';
          const bodyBytes = init?.body instanceof Uint8Array ? init.body.byteLength : 0;
          const blockStart = fakeClock;
          await new Promise((resolve) => setTimeout(resolve, 2));
          const transferMs = Math.max(40, Math.round((bodyBytes * 8) / (opts.upMbps * 1000)));
          fakeClock = Math.max(fakeClock, blockStart + transferMs);
          return new Response('ok', {
            status: 200,
            headers: { 'cf-meta-colo': 'LAX' },
          });
        }
        return new Response('', { status: 404 });
      };

      return runNetworkBoostScan({
        pingCount: 6,
        pingIntervalMs: 0,
        speedLoadPingIntervalMs: 30,
        fetchImpl: scenarioFetch,
      });
    };

    try {
      // 场景 1：前 3 项全健康（96 / 96 / 88 IPv4 正常）、高负载抗压 80（下载 +34ms），仅跨境带宽偏低（7.6 / 15.5 Mbps -> 50 分）
      const lowBwReport = await runScenario({
        downMbps: 7.6,
        upMbps: 15.5,
        idleMs: 140,
        dlLoadedMs: 174, // +34ms -> bufferbloat ~80
        ulLoadedMs: 160, // +20ms
      });

      const pageStart = lowBwReport.dimensions.find((d) => d.key === 'page_start')!;
      const stability = lowBwReport.dimensions.find((d) => d.key === 'stability')!;
      const routeHealth = lowBwReport.dimensions.find((d) => d.key === 'route_health')!;
      const bandwidth = lowBwReport.dimensions.find((d) => d.key === 'bandwidth')!;
      const bufferbloat = lowBwReport.dimensions.find((d) => d.key === 'bufferbloat')!;

      expect(pageStart.score).toBe(96);
      expect(stability.score).toBe(96);
      expect(routeHealth.score).toBe(88);
      expect(bandwidth.score).toBeLessThan(60);
      expect(bufferbloat.score).toBeGreaterThanOrEqual(75);

      // 绝不可把 88 分的健康 IPv4 线路误报成 proxy 绕行！
      expect(lowBwReport.bottleneck).not.toBe('proxy');
      expect(lowBwReport.bottleneck).toBe('healthy');
      expect(lowBwReport.scenarioId).toBe('healthy');
      expect(lowBwReport.primaryKey).toBe('bandwidth');
      expect(lowBwReport.bottleneckLabel).toBe('核心瓶颈 · 可用带宽');
      expect(lowBwReport.headline).toContain('可用带宽偏低');
      expect(lowBwReport.headline).not.toContain('绕行');
      expect(lowBwReport.chart.kind).toBe('compare');
      if (lowBwReport.chart.kind === 'compare') {
        expect(lowBwReport.chart.bars[0].unit).toBe('Mbps');
      }

      // 场景 2：前 3 项全健康（96 / 96 / 88），带宽正常，仅下载高负载延迟飙升 +110ms（bufferbloat < 65）
      const dlBloatReport = await runScenario({
        downMbps: 80,
        upMbps: 30,
        idleMs: 150,
        dlLoadedMs: 260, // +110ms (< 1.8x 但 bufferbloat 分数 < 65)
        ulLoadedMs: 170, // +20ms
      });
      expect(dlBloatReport.bottleneck).toBe('stability');
      expect(dlBloatReport.primaryKey).toBe('bufferbloat');
      expect(dlBloatReport.bottleneckLabel).toContain('高负载抗压');
      expect(dlBloatReport.headline).toContain('满载下载');
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('self-hosted zero-egress Cloudflare speed worker (speed-worker/src/index.ts)', () => {
  function makeWorkerReq(
    url: string,
    init?: RequestInit & { duplex?: 'half' },
    colo = 'HKG',
  ): SpeedWorkerRequest {
    const req = new Request(url, init) as SpeedWorkerRequest;
    Object.defineProperty(req, 'cf', { value: { colo }, configurable: true });
    return req;
  }

  it('serves /ping with strict CORS whitelist, Timing-Allow-Origin, no-store, and X-Edge-Colo', async () => {
    const okRes = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/ping', {
        method: 'GET',
        headers: { Origin: 'https://ipqc.cc' },
      }),
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe('ok');
    expect(okRes.headers.get('cache-control')).toContain('no-store');
    expect(okRes.headers.get('timing-allow-origin')).toBe('*');
    expect(okRes.headers.get('access-control-allow-origin')).toBe('https://ipqc.cc');
    expect(okRes.headers.get('access-control-expose-headers')).toContain('X-Edge-Colo');
    expect(okRes.headers.get('x-edge-colo')).toBe('HKG');
    expect(okRes.headers.get('x-content-type-options')).toBe('nosniff');

    // GET /ping 无 Origin 允许健康探活，但不下发 Access-Control-Allow-Origin
    const pingNoOrigin = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/ping', { method: 'GET' }),
    );
    expect(pingNoOrigin.status).toBe(200);
    expect(await pingNoOrigin.text()).toBe('ok');
    expect(pingNoOrigin.headers.get('access-control-allow-origin')).toBeNull();
    expect(pingNoOrigin.headers.get('x-content-type-options')).toBe('nosniff');

    // OPTIONS 预检仅放行白名单 Origin；非白名单或缺失 Origin 返回 403
    const optOk = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/up', {
        method: 'OPTIONS',
        headers: { Origin: 'http://localhost:3000' },
      }),
    );
    expect(optOk.status).toBe(204);
    expect(optOk.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');

    const optNoOrigin = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/up', { method: 'OPTIONS' }),
    );
    expect(optNoOrigin.status).toBe(403);

    // 缺失 Origin 调用 /down 与 /up 一律返回 403 防盗刷
    const downNoOrigin = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/down?bytes=1024', { method: 'GET' }),
    );
    expect(downNoOrigin.status).toBe(403);
    expect(downNoOrigin.headers.get('access-control-allow-origin')).toBeNull();

    const upNoOrigin = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/up', { method: 'POST', body: new Uint8Array(16) }),
    );
    expect(upNoOrigin.status).toBe(403);
    expect(upNoOrigin.headers.get('access-control-allow-origin')).toBeNull();

    // 伪造/畸形/空 Origin（含 userinfo、路径、前缀拼接域名、尾斜杠、null）全端点拒绝且绝不反射 ACAO
    const badOrigins = [
      'https://evil.example',
      'https://ipqc.cc.evil.com',
      'https://evil@ipqc.cc',
      'https://ipqc.cc/evil',
      'https://ipqc.cc/',
      'https://ipqc.cc?x=1',
      'null',
      '',
    ];
    for (const badOrigin of badOrigins) {
      for (const reqSpec of [
        { method: 'GET', path: '/ping' },
        { method: 'GET', path: '/down?bytes=1024' },
        { method: 'POST', path: '/up' },
        { method: 'OPTIONS', path: '/up' },
      ] as const) {
        const denied = await handleSpeedRequest(
          makeWorkerReq(`https://speed.ipqc.cc${reqSpec.path}`, {
            method: reqSpec.method,
            headers: { Origin: badOrigin },
          }),
        );
        expect(denied.status, `${reqSpec.method} ${reqSpec.path} origin=${badOrigin}`).toBe(403);
        expect(denied.headers.get('access-control-allow-origin')).toBeNull();
      }
    }
  });

  it('streams incompressible random bytes from /down and strictly enforces 0..8MB bounds', async () => {
    expect(MAX_DOWN_BYTES).toBe(8_388_608);

    // 0 字节合法
    const zeroRes = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/down?bytes=0', {
        headers: { Origin: 'https://www.ipqc.cc' },
      }),
    );
    expect(zeroRes.status).toBe(200);
    expect((await zeroRes.arrayBuffer()).byteLength).toBe(0);

    // 128KB（跨 2 个 64KB 块）：校验精确长度与两块内容不同（防重复块压缩作弊）
    const res128k = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/down?bytes=131072', {
        headers: { Origin: 'https://ipqc.cc' },
      }),
    );
    expect(res128k.status).toBe(200);
    expect(res128k.headers.get('content-type')).toBe('application/octet-stream');
    expect(res128k.headers.get('content-length')).toBe('131072');
    expect(res128k.headers.get('cache-control')).toContain('no-store');
    expect(res128k.headers.get('timing-allow-origin')).toBe('*');
    expect(res128k.headers.get('x-edge-colo')).toBe('HKG');
    const buf = new Uint8Array(await res128k.arrayBuffer());
    expect(buf.byteLength).toBe(131_072);
    let diffCount = 0;
    for (let i = 0; i < 256; i += 1) {
      if (buf[i] !== buf[65_536 + i]) diffCount += 1;
    }
    expect(diffCount).toBeGreaterThan(200);

    // 超限或非法参数一律 400
    for (const badUrl of [
      'https://speed.ipqc.cc/down',
      'https://speed.ipqc.cc/down?bytes=-1',
      'https://speed.ipqc.cc/down?bytes=abc',
      'https://speed.ipqc.cc/down?bytes=NaN',
      'https://speed.ipqc.cc/down?bytes=12.5',
      `https://speed.ipqc.cc/down?bytes=${MAX_DOWN_BYTES + 1}`,
    ]) {
      const bad = await handleSpeedRequest(
        makeWorkerReq(badUrl, { headers: { Origin: 'https://ipqc.cc' } }),
      );
      expect(bad.status, badUrl).toBe(400);
    }
  });

  it('discards /up body and enforces 4MB cap via both Content-Length and streaming byte counter', async () => {
    expect(MAX_UP_BYTES).toBe(4_194_304);

    // 合法 128KB 上传
    const payload = new Uint8Array(131_072);
    const okUp = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/up', {
        method: 'POST',
        headers: { Origin: 'https://ipqc.cc', 'Content-Type': 'text/plain;charset=UTF-8' },
        body: payload,
      }),
    );
    expect(okUp.status).toBe(200);
    expect(okUp.headers.get('cache-control')).toContain('no-store');
    expect(okUp.headers.get('timing-allow-origin')).toBe('*');
    expect(okUp.headers.get('x-edge-colo')).toBe('HKG');
    expect(await okUp.json()).toEqual({ ok: true, receivedBytes: 131_072, colo: 'HKG' });

    // 声明 Content-Length 超限立刻返回 413
    const clTooLarge = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/up', {
        method: 'POST',
        headers: {
          Origin: 'https://ipqc.cc',
          'Content-Length': String(MAX_UP_BYTES + 1),
        },
      }),
    );
    expect(clTooLarge.status).toBe(413);

    // 无 Content-Length 的流式超限请求也在读取超 4MB 时立即返回 413 断开
    let sentChunks = 0;
    const oversizeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sentChunks >= 70) {
          controller.close();
          return;
        }
        sentChunks += 1;
        controller.enqueue(new Uint8Array(65_536)); // 70 * 64KB = 4.375 MB > 4 MB
      },
    });
    const streamTooLarge = await handleSpeedRequest(
      makeWorkerReq('https://speed.ipqc.cc/up', {
        method: 'POST',
        headers: { Origin: 'https://ipqc.cc' },
        body: oversizeStream,
        duplex: 'half',
      }),
    );
    expect(streamTooLarge.status).toBe(413);
    // 应在刚超 64 块（4MB）时即中断，不会读完所有 70 块
    expect(sentChunks).toBeLessThan(70);
  });
});

describe('network-boost safety & privacy audit (rules, anti-false-positives, presets, AI focus, live scan)', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      // @ts-expect-error test cleanup
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
    if (originalDocument === undefined) {
      // @ts-expect-error test cleanup
      delete globalThis.document;
    } else {
      globalThis.document = originalDocument;
    }
  });

  function makeCleanSafetyApi(
    overrides: Partial<BoostSafetyApiResponse> = {},
  ): BoostSafetyApiResponse {
    return {
      ok: true,
      nonce: 'nb_test_nonce_1234',
      transport: {
        proxySignals: [],
        ...(overrides.transport ?? {}),
      },
      exit: {
        level: 'ok',
        reason: 'clean',
        exitKind: 'isp',
        countryCode: 'CN',
        ...(overrides.exit ?? {}),
      },
      datasetsLoaded: overrides.datasetsLoaded ?? true,
    };
  }

  it('evaluates all 5 safety checks accurately with strict anti-false-positive guardrails', () => {
    // 1. 正常 HTTPS + TLSv1.2（绝不误报旧协议）+ 公共 Anycast DNS + 正常分流 WebRTC -> overall ok
    const splitRtc = evaluateWebRtcCandidates(
      [
        {
          stunServer: 'stun:stun.l.google.com:19302',
          region: 'global',
          ips: ['198.51.100.10'],
          status: 'ok',
          latencyMs: 220,
        },
        {
          stunServer: 'stun:stun.chat.bilibili.com:3478',
          region: 'china',
          ips: ['114.80.10.22'],
          status: 'ok',
          latencyMs: 45,
        },
      ],
      {
        httpExitIps: ['198.51.100.10'],
        primaryCountry: 'US',
        chinaIp: '114.80.10.22',
        supported: true,
      },
    );
    const splitAssess = assessSplitRouting({
      mainIp: '198.51.100.10',
      mainCountry: 'US',
      webrtc: splitRtc,
      egress: null,
    });
    expect(splitAssess.webrtc).toBe('expected_split');

    const cleanReport = evaluateBoostSafety({
      env: 'home',
      pageProtocol: 'https:',
      pageHostname: 'ipqc.cc',
      isSecureContext: true,
      safetyApi: { kind: 'ok', data: makeCleanSafetyApi({ exit: { level: 'ok', reason: 'clean', exitKind: 'vpn_or_relay', countryCode: 'CN' } }) },
      traceTls: 'TLSv1.2',
      dnsObserver: { probeRan: true, unexpectedHttpResponse: false },
      dnsResolvers: [
        { ip: '223.5.5.5', country: 'CN', isp: 'Alibaba DNS', source: 'IPQC DNS' },
        { ip: '1.1.1.1', country: 'SG', isp: 'Cloudflare', source: 'browserleaks.net (v4)' },
      ],
      intlExitCountry: 'US',
      siteExitCountry: 'CN',
      webrtcReport: splitRtc,
      splitAssessment: splitAssess,
      primaryExitIp: '198.51.100.10',
      primaryCountry: 'US',
      chinaExitIp: '114.80.10.22',
      hasProxyOrSplitSignal: true,
    });

    expect(cleanReport.overall).toBe('ok');
    expect(cleanReport.counts).toEqual({ ok: 5, warn: 0, risk: 0, unknown: 0, total: 5 });
    expect(cleanReport.checks.map((c) => c.key)).toEqual([...BOOST_SAFETY_CHECK_ORDER]);
    expect(cleanReport.boundaryNote).toBe(BOOST_SAFETY_BOUNDARY_NOTE);
    expect(containsIpLiteral(JSON.stringify(cleanReport))).toBe(false);
    assertZeroForbiddenJargon(JSON.stringify(cleanReport), 'safety-clean-split');

    // 2. 大陆直连无代理同 /16 CGNAT 波动 -> ok（不误报泄露）；跨 /16 -> 仅 warn（不误报高危）
    const cnSameSlash16Rtc = evaluateWebRtcCandidates(
      [
        {
          stunServer: 'stun:stun.cloudflare.com:3478',
          region: 'global',
          ips: ['114.80.99.22'],
          status: 'ok',
          latencyMs: 180,
        },
      ],
      { httpExitIps: ['114.80.10.1'], primaryCountry: 'CN', supported: true },
    );
    const cnSameReport = evaluateBoostSafety({
      pageProtocol: 'https:',
      pageHostname: 'ipqc.cc',
      isSecureContext: true,
      safetyApi: { kind: 'ok', data: makeCleanSafetyApi() },
      webrtcReport: cnSameSlash16Rtc,
      splitAssessment: assessSplitRouting({
        mainIp: '114.80.10.1',
        mainCountry: 'CN',
        webrtc: cnSameSlash16Rtc,
      }),
      primaryExitIp: '114.80.10.1',
      primaryCountry: 'CN',
      hasProxyOrSplitSignal: false,
    });
    expect(cnSameReport.checks.find((c) => c.key === 'webrtc_exposure')?.level).toBe('ok');

    const cnDiffSlash16Rtc = evaluateWebRtcCandidates(
      [
        {
          stunServer: 'stun:stun.cloudflare.com:3478',
          region: 'global',
          ips: ['222.73.5.8'],
          status: 'ok',
          latencyMs: 180,
        },
      ],
      { httpExitIps: ['114.80.10.1'], primaryCountry: 'CN', supported: true },
    );
    const cnDiffReport = evaluateBoostSafety({
      pageProtocol: 'https:',
      pageHostname: 'ipqc.cc',
      isSecureContext: true,
      safetyApi: { kind: 'ok', data: makeCleanSafetyApi() },
      webrtcReport: cnDiffSlash16Rtc,
      splitAssessment: assessSplitRouting({
        mainIp: '114.80.10.1',
        mainCountry: 'CN',
        webrtc: cnDiffSlash16Rtc,
      }),
      primaryExitIp: '114.80.10.1',
      primaryCountry: 'CN',
      hasProxyOrSplitSignal: false,
    });
    expect(cnDiffReport.checks.find((c) => c.key === 'webrtc_exposure')?.level).toBe('warn');

    // 3. 海外出口真实 WebRTC 跨界泄露 + 海外 DNS 命中国内运营商 + 无记录域名异常代答 + 302 跳转劫持 -> 全命中 risk 且零 IP
    const leakRtc = evaluateWebRtcCandidates(
      [
        {
          stunServer: 'stun:stun.l.google.com:19302',
          region: 'global',
          ips: ['114.80.10.22'],
          status: 'ok',
          latencyMs: 260,
        },
      ],
      {
        httpExitIps: ['198.51.100.10'],
        primaryCountry: 'US',
        chinaIp: '114.80.10.22',
        supported: true,
      },
    );
    const riskReport = evaluateBoostSafety({
      env: 'hotel',
      pageProtocol: 'https:',
      pageHostname: 'ipqc.cc',
      isSecureContext: true,
      safetyApi: { kind: 'opaque_redirect', httpStatus: 302 },
      dnsObserver: { probeRan: true, unexpectedHttpResponse: true },
      dnsResolvers: [
        { ip: '202.96.209.5', country: 'CN', isp: 'China Telecom', source: 'browserleaks.net (v4)' },
      ],
      intlExitCountry: 'US',
      siteExitCountry: 'US',
      webrtcReport: leakRtc,
      splitAssessment: assessSplitRouting({
        mainIp: '198.51.100.10',
        mainCountry: 'US',
        webrtc: leakRtc,
      }),
      primaryExitIp: '198.51.100.10',
      primaryCountry: 'US',
      chinaExitIp: '114.80.10.22',
      hasProxyOrSplitSignal: true,
    });
    expect(riskReport.overall).toBe('risk');
    expect(riskReport.checks.find((c) => c.key === 'transport_integrity')?.level).toBe('risk');
    expect(riskReport.checks.find((c) => c.key === 'proxy_interception')?.level).toBe('risk');
    expect(riskReport.checks.find((c) => c.key === 'dns_privacy')?.level).toBe('risk');
    expect(riskReport.checks.find((c) => c.key === 'webrtc_exposure')?.level).toBe('risk');
    expect(riskReport.checks.find((c) => c.key === 'exit_reputation')?.level).toBe('unknown');
    expect(containsIpLiteral(JSON.stringify(riskReport))).toBe(false);
    assertZeroForbiddenJargon(JSON.stringify(riskReport), 'safety-multi-risk');

    // 4. 协议族不同（IPv4 出口 vs IPv6 反射）防误报：未确认跨国冲突降级 warn；确认 CN IPv6 vs US 出口判 risk
    const v6UnconfirmedRtc = evaluateWebRtcCandidates(
      [
        {
          stunServer: 'stun:stun.cloudflare.com:3478',
          region: 'global',
          ips: ['2606:4700:4700::1111'],
          status: 'ok',
          latencyMs: 210,
        },
      ],
      { httpExitIps: ['198.51.100.10'], primaryCountry: 'US', supported: true },
    );
    const v6WarnReport = evaluateBoostSafety({
      pageProtocol: 'https:',
      pageHostname: 'ipqc.cc',
      isSecureContext: true,
      safetyApi: { kind: 'ok', data: makeCleanSafetyApi() },
      webrtcReport: v6UnconfirmedRtc,
      splitAssessment: assessSplitRouting({
        mainIp: '198.51.100.10',
        mainCountry: 'US',
        webrtc: v6UnconfirmedRtc,
      }),
      primaryExitIp: '198.51.100.10',
      primaryCountry: 'US',
    });
    expect(v6WarnReport.checks.find((c) => c.key === 'webrtc_exposure')?.level).toBe('warn');

    const v6CnConflictRtc = evaluateWebRtcCandidates(
      [
        {
          stunServer: 'stun:stun.cloudflare.com:3478',
          region: 'global',
          ips: ['2408:8207:100::1'],
          status: 'ok',
          latencyMs: 210,
        },
      ],
      { httpExitIps: ['198.51.100.10'], primaryCountry: 'US', supported: true },
    );
    const v6RiskReport = evaluateBoostSafety({
      pageProtocol: 'https:',
      pageHostname: 'ipqc.cc',
      isSecureContext: true,
      safetyApi: { kind: 'ok', data: makeCleanSafetyApi() },
      webrtcReport: v6CnConflictRtc,
      splitAssessment: assessSplitRouting({
        mainIp: '198.51.100.10',
        mainCountry: 'US',
        webrtc: v6CnConflictRtc,
      }),
      primaryExitIp: '198.51.100.10',
      primaryCountry: 'US',
    });
    expect(v6RiskReport.checks.find((c) => c.key === 'webrtc_exposure')?.level).toBe('risk');

    // 5. 本地 HTTP / 429 限流 / 无数据全部诚实降级为 unknown（不误报风险也不假装正常）
    const localAndLimited = evaluateBoostSafety({
      pageProtocol: 'http:',
      pageHostname: 'localhost',
      isSecureContext: true,
      safetyApi: { kind: 'rate_limited', httpStatus: 429 },
      dnsResolvers: [],
      webrtcReport: null,
    });
    expect(localAndLimited.overall).toBe('unknown');
    expect(localAndLimited.counts.unknown).toBe(5);

    // 6. 酒店环境使用本地非主流 DNS -> warn；HTTP 511 -> transport warn；外部代理头 -> proxy warn
    const hotelWarn = evaluateBoostSafety({
      env: 'hotel',
      pageProtocol: 'https:',
      pageHostname: 'ipqc.cc',
      isSecureContext: true,
      safetyApi: {
        kind: 'ok',
        data: makeCleanSafetyApi({
          transport: { proxySignals: ['via_header'] },
          exit: { level: 'warn', reason: 'shared_neighbor_noise', exitKind: 'isp', countryCode: 'CN' },
        }),
      },
      dnsResolvers: [
        { ip: '202.96.209.5', country: 'CN', isp: 'China Telecom', source: 'IPQC DNS' },
      ],
      siteExitCountry: 'CN',
      intlExitCountry: 'CN',
    });
    expect(hotelWarn.overall).toBe('warn');
    expect(hotelWarn.checks.find((c) => c.key === 'proxy_interception')?.level).toBe('warn');
    expect(hotelWarn.checks.find((c) => c.key === 'dns_privacy')?.level).toBe('warn');
    expect(hotelWarn.checks.find((c) => c.key === 'exit_reputation')?.level).toBe('warn');
    assertZeroForbiddenJargon(JSON.stringify(hotelWarn), 'safety-hotel-warn');

    const captive511 = evaluateBoostSafety({
      pageProtocol: 'https:',
      pageHostname: 'ipqc.cc',
      isSecureContext: true,
      safetyApi: { kind: 'captive_portal_511', httpStatus: 511 },
    });
    expect(captive511.checks.find((c) => c.key === 'transport_integrity')?.level).toBe('warn');

    // 7. 聚合规则与标签工具校验
    expect(aggregateSafetyOverall({ ok: 1, warn: 0, risk: 0, unknown: 4, total: 5 })).toBe('unknown');
    expect(aggregateSafetyOverall({ ok: 2, warn: 0, risk: 0, unknown: 3, total: 5 })).toBe('ok');
    expect(formatSafetyLevelLabel('risk')).toBe('风险');
    expect(formatSafetyOverallBadge('risk', { ok: 3, warn: 1, risk: 1, unknown: 0, total: 5 })).toBe(
      '发现 1 项风险',
    );
    expect(summarizeSafetyCounts(cleanReport.checks)).toEqual(cleanReport.counts);

    // 8. 3 项盲区随环境切换重点
    expect(buildSafetyBlindSpots('hotel').filter((b) => b.isPrimaryForEnv).map((b) => b.key)).toEqual([
      'wifi_layer',
      'lan_isolation',
    ]);
    expect(buildSafetyBlindSpots('corp').filter((b) => b.isPrimaryForEnv).map((b) => b.key)).toEqual([
      'device_trust_surface',
    ]);
    expect(buildSafetyBlindSpots('').every((b) => !b.isPrimaryForEnv)).toBe(true);
    const refreshed = applyEnvToSafetyReport(cleanReport, 'hotel');
    expect(refreshed.blindSpots[0].isPrimaryForEnv).toBe(true);
  });

  it('populates coherent safety reports, retest safetyDelta, 4 OS safety guides, and dual-focus AI prompts across all 5 presets with zero IP/jargon', () => {
    // 5 套预设安全等级对齐 #3 §2.6
    const hotelBefore = getPresetReport('hotel-dns', { env: 'hotel' });
    expect(hotelBefore.safety.overall).toBe('risk');
    expect(hotelBefore.safety.counts).toMatchObject({ risk: 1, warn: 1 });
    const hotelImproved = getPresetRetestComparison('hotel-dns', 'improved', { env: 'hotel' });
    expect(hotelImproved.after.safety.overall).toBe('warn');
    expect(hotelImproved.safetyDelta?.resolvedRiskCount).toBe(1);
    expect(hotelImproved.safetyDelta?.badgeText).toBe('1 项风险 → 1 项提醒');

    const proxyBefore = getPresetReport('proxy-detour');
    expect(proxyBefore.safety.overall).toBe('warn');
    expect(proxyBefore.safety.counts.warn).toBe(2);
    const proxyImproved = getPresetRetestComparison('proxy-detour', 'improved');
    expect(proxyImproved.after.safety.overall).toBe('ok');
    expect(proxyImproved.safetyDelta?.resolvedWarnCount).toBe(2);
    expect(proxyImproved.safetyDelta?.badgeText).toBe('2 项提醒 → 未见异常');

    const ipv6Before = getPresetReport('ipv6-blackhole');
    expect(ipv6Before.safety.overall).toBe('warn');
    expect(ipv6Before.safety.counts.unknown).toBe(1);
    const ipv6Improved = getPresetRetestComparison('ipv6-blackhole', 'improved');
    expect(ipv6Improved.after.safety.overall).toBe('ok');
    expect(ipv6Improved.safetyDelta?.resolvedWarnCount).toBe(1);

    expect(getPresetReport('upload-bloat').safety.overall).toBe('ok');
    expect(getPresetReport('healthy').safety.overall).toBe('ok');

    // applySafetyEnv 同步刷新盲区重点
    const envSwitched = applySafetyEnv(getPresetReport('healthy'), 'hotel');
    expect(envSwitched.safety.blindSpots.filter((b) => b.isPrimaryForEnv)).toHaveLength(2);

    // QA ReviewBar 安全模拟覆盖工具
    expect(buildPresetSafetyOverride('ok', 'home').overall).toBe('ok');
    expect(buildPresetSafetyOverride('warn', 'corp').overall).toBe('warn');
    expect(buildPresetSafetyOverride('risk', 'hotel').overall).toBe('risk');

    // 4 OS 安全防护指引：每系统 3 步，手机端隐藏命令行
    for (const os of BOOST_ALL_OS) {
      expect(BOOST_SAFETY_OS_GUIDE.steps[os]).toHaveLength(3);
      const stepText = BOOST_SAFETY_OS_GUIDE.steps[os]
        .flatMap((s) => s.parts.map((p) => p.value))
        .join(' ');
      assertZeroForbiddenJargon(stepText, `safety-os-guide:${os}`);
      expect(containsIpLiteral(stepText)).toBe(false);
    }
    expect(BOOST_SAFETY_OS_GUIDE.readonlyCmd.macOS).toContain('SPAirPortDataType');
    expect(BOOST_SAFETY_OS_GUIDE.readonlyCmd.Windows).toContain('netsh wlan show interfaces');
    expect(BOOST_SAFETY_OS_GUIDE.readonlyCmd.iOS).toBeUndefined();
    expect(BOOST_SAFETY_OS_GUIDE.readonlyCmd.Android).toBeUndefined();
    assertZeroForbiddenJargon(BOOST_SAFETY_CORP_NOTE, 'safety-corp-note');

    // 全 5 预设 × 双焦点（speed / security）× 双模式（agent / chat）严格零 IP、零黑话
    for (const preset of BOOST_PRESET_LIST) {
      const report = getPresetReport(preset.id, { env: 'hotel' });
      expect(containsIpLiteral(JSON.stringify(report.safety))).toBe(false);
      assertZeroForbiddenJargon(JSON.stringify(report.safety), `preset-safety:${preset.id}`);

      const retest = getPresetRetestComparison(preset.id, 'improved', { env: 'hotel' });
      const liveComp = buildRetestComparison(report, retest.after, { env: 'hotel' });
      expect(liveComp.safetyDelta).toBeTruthy();

      for (const focus of ['speed', 'security'] as const) {
        for (const mode of ['agent', 'chat'] as const) {
          const prompt = buildAiPrompt({
            mode,
            focus,
            report,
            retest,
            os: 'macOS',
            browser: 'Chrome',
            env: 'hotel',
            alreadyTried: '试过 203.0.113.99 和 NXDOMAIN / MITM / STUN',
          });
          expect(containsIpLiteral(prompt), `${preset.id}/${focus}/${mode}`).toBe(false);
          assertZeroForbiddenJargon(prompt, `${preset.id}/${focus}/${mode}`);
          if (focus === 'security' && mode === 'agent') {
            expect(prompt).toContain('只读优先');
            expect(prompt).toContain('网页测不到的 3 项盲区');
            expect(prompt).toContain('严防误删正常与受管组件');
            expect(prompt).toContain('改完了，复测');
          }
          if (focus === 'security' && mode === 'chat') {
            expect(prompt).toContain('通俗大白话');
            expect(prompt).toContain('切勿安装陌生证书');
            expect(prompt).toContain('改完了，复测');
          }
          if (focus === 'speed' && (retest.after.safety.overall === 'warn' || retest.after.safety.overall === 'risk')) {
            expect(prompt).toContain('安全体检顺带发现');
          }
        }
      }

      const adminNote = buildAdminNote({ report, os: 'Windows', browser: 'Edge', env: 'hotel' });
      expect(containsIpLiteral(adminNote)).toBe(false);
      assertZeroForbiddenJargon(adminNote, `admin-safety:${preset.id}`);
      if (report.safety.overall === 'warn' || report.safety.overall === 'risk') {
        expect(adminNote).toContain('安全体检附注');
      }
    }

    // buildSafetyRetestSummary 新增风险检测
    const regressed = buildSafetyRetestSummary(
      buildPresetSafetyOverride('ok'),
      buildPresetSafetyOverride('risk'),
    );
    expect(regressed.newRiskCount).toBe(1);
    expect(regressed.badgeText).toBe('未见异常 → 1 项风险');

    // 未显式传 env 时，具体预设场景（如 hotel-dns / proxy-detour）不得出现自相矛盾的「未额外指定」后缀
    const hotelDefaultEnvPrompt = buildAiPrompt({
      mode: 'agent',
      focus: 'security',
      report: getPresetReport('hotel-dns'),
      os: 'macOS',
      browser: 'Chrome',
      env: '',
    });
    expect(hotelDefaultEnvPrompt).toContain('酒店 / 公共 Wi-Fi（路由器不可控');
    expect(hotelDefaultEnvPrompt).not.toContain('未额外指定');

    const proxyDefaultEnvPrompt = buildAiPrompt({
      mode: 'agent',
      focus: 'speed',
      report: getPresetReport('proxy-detour'),
      os: 'macOS',
      browser: 'Chrome',
      env: '',
    });
    expect(proxyDefaultEnvPrompt).toContain('代理分流环境（示例默认场景');
    expect(proxyDefaultEnvPrompt).not.toContain('未额外指定');
  });

  it('integrates /api/network-boost/safety cleanly in live scan, degrades safely on failure, saves only safetyLevel enum, and cleans up WebRTC on abort', async () => {
    // 1. 线上 HTTPS + 正常 /api/network-boost/safety -> report.safety.overall === 'ok'
    const storeMap = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { protocol: 'https:', hostname: 'ipqc.cc' },
        isSecureContext: true,
        localStorage: {
          getItem: (k: string) => storeMap.get(k) ?? null,
          setItem: (k: string, v: string) => storeMap.set(k, v),
          removeItem: (k: string) => storeMap.delete(k),
          clear: () => storeMap.clear(),
          key: () => null,
          length: 0,
        },
      },
    });

    const liveOkFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/network-boost/ping')) {
        return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
      }
      if (url.includes('/api/network-boost/safety')) {
        const nonce = new URL(url, 'https://ipqc.cc').searchParams.get('n') ?? '';
        const body: BoostSafetyApiResponse = {
          ok: true,
          nonce,
          transport: { proxySignals: [] },
          exit: { level: 'ok', reason: 'clean', exitKind: 'isp', countryCode: 'CN' },
          datasetsLoaded: true,
        };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/whoami')) {
        return new Response(
          JSON.stringify({ ip: '203.0.113.88', isPrivate: false, cfCountry: 'CN' }),
          { status: 200 },
        );
      }
      if (url.includes('cloudflare-cn.com')) {
        return new Response('ip=2408:8207:100::1\nloc=CN\ncolo=SHA\ntls=TLSv1.3\n', { status: 200 });
      }
      if (url.includes('browserleaks.net')) {
        return new Response(JSON.stringify({ '223.5.5.5': ['CN', 'China', 'Alibaba DNS'] }), {
          status: 200,
        });
      }
      return new Response('', { status: 404 });
    };

    const okReport = await runNetworkBoostScan({
      includeSpeedTest: false,
      pingCount: 6,
      pingIntervalMs: 0,
      fetchImpl: liveOkFetch,
    });
    expect(okReport.safety.overall).toBe('ok');
    expect(okReport.safety.checks.find((c) => c.key === 'transport_integrity')?.shortReadout).toContain(
      'TLSv1.3',
    );
    expect(containsIpLiteral(JSON.stringify(okReport))).toBe(false);
    assertZeroForbiddenJargon(JSON.stringify(okReport.safety), 'live-safety-ok');

    // 本地历史仅存 safetyLevel 枚举，绝不存 IP 或明细
    const saved = saveBoostRecord(okReport, { env: 'home', os: 'macOS' });
    expect(saved[0].safetyLevel).toBe('ok');
    expect(containsIpLiteral(storeMap.get(BOOST_HISTORY_STORAGE_KEY) ?? '')).toBe(false);

    // 2. /api/network-boost/safety 抛错或返回 429/500 时安全降级 unknown 不崩
    const failingSafetyFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/network-boost/ping')) {
        return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
      }
      if (url.includes('/api/network-boost/safety')) {
        throw new Error('network down');
      }
      return new Response('', { status: 404 });
    };
    const degradedReport = await runNetworkBoostScan({
      includeSpeedTest: false,
      pingCount: 6,
      pingIntervalMs: 0,
      fetchImpl: failingSafetyFetch,
    });
    expect(degradedReport.safety.overall).toBe('unknown');
    expect(degradedReport.safety.checks.find((c) => c.key === 'transport_integrity')?.level).toBe(
      'unknown',
    );
    expect(degradedReport.safety.checks.find((c) => c.key === 'exit_reputation')?.level).toBe(
      'unknown',
    );

    // 3. 切后台中断时立即关闭全部 RTCPeerConnection
    const closeSpy = vi.fn();
    class FakeRTCPeerConnection {
      onicecandidate: ((e: { candidate: null }) => void) | null = null;
      onicegatheringstatechange: (() => void) | null = null;
      iceGatheringState = 'gathering';
      createDataChannel() {
        return {};
      }
      async createOffer() {
        return { type: 'offer', sdp: '' };
      }
      async setLocalDescription() {
        // 保持挂起直至 abort
      }
      close() {
        closeSpy();
      }
    }
    const visListeners: Array<() => void> = [];
    let visState: 'visible' | 'hidden' = 'visible';
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { protocol: 'https:', hostname: 'ipqc.cc' },
        isSecureContext: true,
        RTCPeerConnection: FakeRTCPeerConnection,
      },
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get visibilityState() {
          return visState;
        },
        addEventListener: (ev: string, cb: () => void) => {
          if (ev === 'visibilitychange') visListeners.push(cb);
        },
        removeEventListener: (ev: string, cb: () => void) => {
          if (ev === 'visibilitychange') {
            const i = visListeners.indexOf(cb);
            if (i >= 0) visListeners.splice(i, 1);
          }
        },
      },
    });

    const visFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/network-boost/ping')) {
        return new Response(JSON.stringify({ ok: true, ts: Date.now() }), { status: 200 });
      }
      if (url.includes('/api/network-boost/safety')) {
        // 在阶段 3 并发启动 WebRTC 后触发切后台
        setTimeout(() => {
          visState = 'hidden';
          for (const cb of [...visListeners]) cb();
        }, 15);
        return new Promise<Response>((_, reject) => {
          setTimeout(() => reject(new DOMException('Aborted', 'AbortError')), 20);
        });
      }
      return new Response('', { status: 404 });
    };

    const visReport = await runNetworkBoostScan({
      includeSpeedTest: false,
      pingCount: 6,
      pingIntervalMs: 0,
      fetchImpl: visFetch,
    });
    expect(visReport.interruptedByVisibility).toBe(true);
    expect(closeSpy).toHaveBeenCalled();
    expect(visListeners).toHaveLength(0);
  });
});
