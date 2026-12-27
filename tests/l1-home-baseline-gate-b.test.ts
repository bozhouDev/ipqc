import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as getExperimentsApi } from '@/app/api/experiments/route';
import {
  executeIdempotentRelay,
  resetAnalyticsIdempotencyStoreForTests,
} from '@/lib/analytics/idempotency';
import { handleUmamiProxyRequest } from '@/lib/analytics/proxy-handler';
import {
  addShanghaiDays,
  checkAndReportL1Revisit,
  disableAutoBaselineWithTracking,
  enrollL1Cohort,
  flushRetentionDiagnostics,
  formatHomeBaselineExpKey,
  getAllowedAutoBaselineExpKeys,
  handleConvertAutoToManualBaseline,
  handleOptOutForRetention,
  handleRollbackRetentionBatch,
  isExpKeyBlocked,
  isRetentionPendingSchedulerActive,
  markPromoViewAfterEnrollment,
  readRetentionCohort,
  readRetentionDiagnostics,
  reconcilePendingRetentionTasks,
  recordFirstPostEnrollSelfOutcome,
  recordL1GuardrailEvent,
  registerFirstPostEnrollSelfStart,
  resetRetentionLifecycleForTests,
  RETENTION_BLOCKED_EXPS_KEY,
  RETENTION_COHORT_STORAGE_KEY,
  shanghaiMidnightMs,
  startRetentionPendingScheduler,
  stopRetentionPendingScheduler,
  wakeRetentionPendingScheduler,
  type ConfirmedEventSender,
  type StrictLockRunner,
} from '@/lib/analytics/retention-cohort';
import {
  AUTO_BASELINE_STORAGE_KEY,
  resolveComparisonReference,
} from '@/lib/probes/history';
import {
  buildC1ActivationConfig,
  buildDefaultRuntimeConfig,
  buildDefaultRuntimeV2Config,
  buildHomeBaselineAaConfig,
  buildHomeBaselineAbConfig,
  buildHomeBaselinePhaseConfig,
  buildV4PriceBaselineConfig,
  hydrateV2ConfigForBrowser,
  projectV2ToV1Config,
  runtimeExperimentsConfigSchema,
  runtimeExperimentsV2ConfigSchema,
  runtimeExperimentsV2ResponseSchema,
  validateActiveL1ReleaseConfig,
} from '@/lib/experiments/schema';
import {
  getRuntimeExperimentsConfig,
  getRuntimeExperimentsV2Config,
  migrateV1ToV2Config,
  resetExperimentsStoreCache,
  resolveExperimentsConfigPath,
  resolveExperimentsGlobalLockPath,
  resolveExperimentsV2ConfigPath,
  rollbackV2ToV1Config,
  writeRuntimeExperimentsConfig,
  writeRuntimeExperimentsV2Config,
} from '@/lib/experiments/store';
import {
  AUTO_BASELINE_DISABLED_KEY,
  AUTO_BASELINE_TTL_MS,
  BASELINE_STORAGE_KEY,
  clearHistory,
  readAutoBaseline,
  readBaseline,
  readBaselineStatus,
  readEffectiveBaseline,
  setBaseline,
  type StorageLike,
} from '@/lib/probes/history';
import type { HistoryEntry, IpReport } from '@/types/ipqc';
import { createPromoViewTracker } from '@/components/ui/IpsteadyPromo';
import { setActiveRuntimeConfig } from '@/lib/analytics/entry-trial';
import { validateRetentionDiagEventData, validateRetentionEventData } from '@/lib/analytics/payload';
import { ALLOWED_IPSTEADY_HREFS } from '@/lib/promo/ipsteady-scenarios';
import {
  atomicWriteJson,
  bucketCacheFilePath,
  buildHourlyBuckets,
  sanitizeEventForCache,
} from '../scripts/lib/ab/cache.mjs';
import {
  CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT,
  collectRequiredEventsForSpecs,
  DEFAULT_UMAMI_WEBSITE_ID,
  QUERY_VERSION,
  SCHEMA_VERSION,
  validatePreRegistration,
} from '../scripts/lib/ab/config.mjs';
import {
  assertNativeV2ConfigForManagement,
  buildRealtimeSafetyMetricsFromEvents,
  buildSanitizedPublicReport,
  computeWindows,
  evaluateCohortRetentionExperiment,
  evaluateCohortRetentionForReport,
  evaluateRealtimeSafetyIncident,
  normalizePivotRow,
  renderExperimentMarkdownReport,
  validateGuardrailHealthProof,
} from '../scripts/lib/ab/stats.mjs';

const tempDirs: string[] = [];

function makeTempCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-l1-gate-b-'));
  tempDirs.push(dir);
  return dir;
}

class MemoryStorage implements StorageLike {
  map = new Map<string, string>();
  failWrite = false;
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrite) throw new Error('QuotaExceededError');
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function makeSerializedLockRunner(): StrictLockRunner {
  let chain = Promise.resolve();
  return async <T,>(_name: string, fn: () => Promise<T> | T) => {
    const next = chain.then(() => fn());
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    const value = await next;
    return { acquired: true as const, value };
  };
}

function makeFailingLockRunner(): StrictLockRunner {
  return async () => ({ acquired: false as const });
}

function makeValidReport(score = 92): IpReport {
  return {
    ip: '198.51.100.25',
    isPrivate: false,
    ipType: 'residential',
    ipTypeLabel: '住宅家宽',
    geo: { primary: { countryCode: 'US', countryName: '美国' } },
    asn: { asn: 7922, org: 'Comcast' },
    score: {
      value: score,
      grade: 'clean',
      label: '纯净',
      tone: 'tier5',
      summary: 'ok',
      breakdown: [],
      insufficientEvidence: false,
    },
    dataFreshness: { degraded: false, sources: [] },
  } as unknown as IpReport;
}

function makeSnapshotEntry(timestampIso: string, ip = '198.51.100.25'): HistoryEntry {
  return {
    id: `scan_${Date.parse(timestampIso)}`,
    timestamp: timestampIso,
    ip,
    score: 92,
    grade: 'clean',
    ipType: 'residential',
    ipTypeLabel: '住宅家宽',
    countryCode: 'US',
    countryName: '美国',
    asn: 7922,
    asnOrg: 'Comcast',
  };
}

function makeValidActiveL1V2(mode: 'aa' | 'ab' = 'ab', runId = mode === 'aa' ? 'r001' : 'r002') {
  const v1Shipped = buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: false });
  const v2Base = {
    ...v1Shipped,
    experiments: {
      ...v1Shipped.experiments,
      home_baseline: buildDefaultRuntimeV2Config().experiments.home_baseline,
    },
  };
  return mode === 'aa'
    ? buildHomeBaselineAaConfig(v2Base, {
        runId,
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2026-12-28',
        ttlDays: 21,
        incrementVersion: false,
      })
    : buildHomeBaselineAbConfig(v2Base, {
        runId,
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        ttlDays: 28,
        incrementVersion: false,
      });
}

function makeCompleteDiag(
  enrollC = 3780,
  enrollV = 3780,
  revC = 189,
  revV = 300,
  guardC = 990,
  guardV = 1033,
  expEnrollC = 0,
  expEnrollV = 0,
) {
  return {
    controlAttempted: enrollC,
    variantAttempted: enrollV,
    controlExpiredUnknown: expEnrollC,
    variantExpiredUnknown: expEnrollV,
    revisit: { controlAttempted: revC, variantAttempted: revV, controlExpiredUnknown: 0, variantExpiredUnknown: 0 },
    guardrail: { controlAttempted: guardC, variantAttempted: guardV, controlExpiredUnknown: 0, variantExpiredUnknown: 0 },
  };
}

function makePassingGuardrails(total = 3780) {
  const cap = (n: number) => Math.min(n, total);
  return [
    // 按 4% 基线 × 20% 相对界换算绝对界 0.008（80bp）
    { id: 'l1_promo_click_60m', direction: 'higher_is_better', margin: 0.008, controlHits: cap(150), controlTotal: total, variantHits: cap(158), variantTotal: total },
    { id: 'l1_next_scan_fail_60m', direction: 'lower_is_better', margin: 0.005, controlHits: cap(20), controlTotal: total, variantHits: cap(18), variantTotal: total },
    { id: 'l1_adjacent_task_60m', direction: 'higher_is_better', margin: 0.015, controlHits: cap(400), controlTotal: total, variantHits: cap(412), variantTotal: total },
    { id: 'l1_adjacent_network_boost_60m', direction: 'higher_is_better', margin: 0.01, controlHits: cap(120), controlTotal: total, variantHits: cap(124), variantTotal: total },
    { id: 'l1_adjacent_residential_60m', direction: 'higher_is_better', margin: 0.01, controlHits: cap(200), controlTotal: total, variantHits: cap(208), variantTotal: total },
    { id: 'l1_adjacent_outbound_60m', direction: 'higher_is_better', margin: 0.01, controlHits: cap(150), controlTotal: total, variantHits: cap(155), variantTotal: total },
    { id: 'l1_auto_disable_60m', direction: 'lower_is_better', margin: 0.05, controlHits: 0, controlTotal: total, variantHits: cap(10), variantTotal: total },
  ];
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetExperimentsStoreCache();
  resetAnalyticsIdempotencyStoreForTests();
  resetRetentionLifecycleForTests();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('L1（home_baseline）关口 B 全链反例与端到端回归套件（零 /docs 依赖、全假时钟）', () => {
  describe('B01 / B02 / P2：ab-report 接线、无护栏/未冻结拒 WIN、独立事故回退与不升全局缓存版本', () => {
    it('P2 确认不破坏 C1 缓存版本且 ab-report.mjs 源码无未定义 activeSpecs；demo CLI 正常退出 0', () => {
      expect(SCHEMA_VERSION).toBe('ab-v5.1');
      const reportSrc = fs.readFileSync(path.join(process.cwd(), 'scripts/ab-report.mjs'), 'utf8');
      expect(reportSrc).not.toContain('activeSpecs');
      expect(reportSrc).toContain('evaluateCohortRetentionForReport');

      const out = execFileSync('node', ['scripts/ab-report.mjs', '--demo'], {
        cwd: process.cwd(),
        encoding: 'utf8',
      });
      expect(out).toContain('IPQC');
    });

    it('B02：空护栏、缺原生 v2、缺可观测失败诊断、未满末批 D8+24h 冻结均严禁 WIN；招募期未成熟 SRM 即时检出', () => {
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      const enrolls = [
        ...Array.from({ length: 3780 }, () => ({
          props: { experiment: 'home_baseline_ab_r002', arm: 'control', cohort_day: '2026-12-26', browser_group: 'chromium' },
        })),
        ...Array.from({ length: 3780 }, () => ({
          props: { experiment: 'home_baseline_ab_r002', arm: 'variant', cohort_day: '2026-12-26', browser_group: 'chromium' },
        })),
      ];
      const revisitTs = Date.parse('2026-12-27T10:00:00+08:00');
      const revisits = [
        ...Array.from({ length: 189 }, () => ({
          ts: revisitTs,
          props: {
            experiment: 'home_baseline_ab_r002',
            arm: 'control',
            cohort_day: '2026-12-26',
            day_bucket: 'd1',
            complete_day_delta: '1',
            revisit_surface: 'home',
            browser_group: 'chromium',
          },
        })),
        ...Array.from({ length: 300 }, () => ({
          ts: revisitTs,
          props: {
            experiment: 'home_baseline_ab_r002',
            arm: 'variant',
            cohort_day: '2026-12-26',
            day_bucket: 'd1',
            complete_day_delta: '1',
            revisit_surface: 'home',
            browser_group: 'chromium',
          },
        })),
      ];

      // 1) 空护栏 + 未传原生 v2 + 缺失败诊断 + 1/3 仅首批成熟 -> 绝不可 WIN（必须 DATA_INVALID）
      const badEarly = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs: Date.parse('2027-01-03T00:01:00+08:00'),
        enrollEvents: enrolls,
        revisitEvents: revisits,
        guardrails: [],
      });
      expect(badEarly.verdict).toBe('DATA_INVALID');

      // 2) 全套护栏 + 原生 v2 + 失败诊断齐全，但在末批 1/1 的 D8+24h（1/10 00:00）之前 -> 只能 OBSERVING，绝不可提前 WIN
      const validBeforeFreeze = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs: Date.parse('2027-01-09T23:59:00+08:00'),
        isFrozen: false,
        enrollEvents: enrolls,
        revisitEvents: revisits,
        guardrails: makePassingGuardrails(3780),
        expiredUnknownDiagnostics: makeCompleteDiag(3800, 3800, 189, 300, 990, 1033, 20, 20),
        runtimeConfig: runtimeV2,
      });
      expect(validBeforeFreeze.verdict).toBe('OBSERVING');

      // 3) 招募期未成熟队列存在 SRM（500 vs 200）-> 即使首批未到 D8 也即时检出 DATA_INVALID
      const recruitingSrm = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs: Date.parse('2026-12-27T12:00:00+08:00'),
        enrollEvents: [
          ...Array.from({ length: 500 }, () => ({
            props: { experiment: 'home_baseline_ab_r002', arm: 'control', cohort_day: '2026-12-26', browser_group: 'chromium' },
          })),
          ...Array.from({ length: 200 }, () => ({
            props: { experiment: 'home_baseline_ab_r002', arm: 'variant', cohort_day: '2026-12-26', browser_group: 'chromium' },
          })),
        ],
        guardrails: makePassingGuardrails(500),
        expiredUnknownDiagnostics: {
          controlAttempted: 500,
          variantAttempted: 200,
          controlExpiredUnknown: 0,
          variantExpiredUnknown: 0,
        },
        runtimeConfig: runtimeV2,
      });
      expect(recruitingSrm.verdict).toBe('DATA_INVALID');
      expect(recruitingSrm.invalidReasons.some((r: string) => r.includes('SRM'))).toBe(true);

      // 4) 到达末批 D8+24h 且冻结，护栏全过 + 显著胜出 -> WIN；探索档 -> EXPLORATORY_POSITIVE；A/A -> 不出 WIN
      const frozenWin = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        runType: 'confirmatory',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs: Date.parse('2027-01-10T00:00:00+08:00'),
        isFrozen: true,
        enrollEvents: enrolls,
        revisitEvents: revisits,
        guardrails: makePassingGuardrails(3780),
        expiredUnknownDiagnostics: makeCompleteDiag(3800, 3800, 189, 300, 990, 1033, 20, 20),
        runtimeConfig: runtimeV2,
      });
      expect(frozenWin.verdict).toBe('WIN');

      const exploratoryRes = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        runType: 'exploratory',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs: Date.parse('2027-01-10T00:00:00+08:00'),
        isFrozen: true,
        enrollEvents: enrolls,
        revisitEvents: revisits,
        guardrails: makePassingGuardrails(3780),
        expiredUnknownDiagnostics: makeCompleteDiag(3800, 3800, 189, 300, 990, 1033, 20, 20),
        runtimeConfig: runtimeV2,
      });
      expect(exploratoryRes.verdict).toBe('EXPLORATORY_POSITIVE');

      // 5) 适配器 evaluateCohortRetentionForReport 正确对接缓存事件并支持小样本脱敏
      const specForReport = {
        id: 'home_baseline',
        name: 'L1 自动留作对照',
        experimentKey: 'home_baseline_ab_r002',
        runId: 'r002',
        runType: 'confirmatory',
        metricMode: 'cohort_day_retention',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        targetSamplePerArm: 3780,
        primary: { minimumBusinessLift: 0.015 },
        guardrails: CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline.map((id) => ({
          id,
          direction: id.includes('fail') || id.includes('disable') ? 'lower_is_better' : 'higher_is_better',
          nonInferiorityMargin: 0.01,
        })),
      };
      const reportObj = evaluateCohortRetentionForReport(
        specForReport,
        {
          retention_enroll: enrolls.slice(0, 6),
          retention_revisit: [],
          retention_guardrail: [],
        },
        {
          scheduledRunMs: Date.parse('2027-01-05T00:00:00+08:00'),
          runtimeConfig: runtimeV2,
          expiredUnknownDiagnostics: {
            controlAttempted: 3,
            variantAttempted: 3,
            controlExpiredUnknown: 0,
            variantExpiredUnknown: 0,
          },
        },
      );
      expect(reportObj.metricMode).toBe('cohort_day_retention');
      expect(reportObj.cohortRetention.allowAutoAdvance).toBe(false);
    });

    it('B02：Codex R3 三组方向性非劣与兜底反例（INCONCLUSIVE / HARM / INCONCLUSIVE）+ 实时事故独立于终点 HARM 与 DATA_INVALID', () => {
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      const cutoffMs = Date.parse('2027-01-10T00:00:00+08:00');
      const enrolls = [
        ...Array.from({ length: 3780 }, () => ({
          props: { experiment: 'home_baseline_ab_r002', arm: 'control', cohort_day: '2026-12-26', browser_group: 'chromium' },
        })),
        ...Array.from({ length: 3780 }, () => ({
          props: { experiment: 'home_baseline_ab_r002', arm: 'variant', cohort_day: '2026-12-26', browser_group: 'chromium' },
        })),
      ];
      const revTs = Date.parse('2026-12-27T10:00:00+08:00');
      const makeRev = (c: number, v: number) => [
        ...Array.from({ length: c }, () => ({
          ts: revTs,
          props: {
            experiment: 'home_baseline_ab_r002',
            arm: 'control',
            cohort_day: '2026-12-26',
            day_bucket: 'd1',
            complete_day_delta: '1',
            revisit_surface: 'home',
            browser_group: 'chromium',
          },
        })),
        ...Array.from({ length: v }, () => ({
          ts: revTs,
          props: {
            experiment: 'home_baseline_ab_r002',
            arm: 'variant',
            cohort_day: '2026-12-26',
            day_bucket: 'd1',
            complete_day_delta: '1',
            revisit_surface: 'home',
            browser_group: 'chromium',
          },
        })),
      ];
      const diag = makeCompleteDiag(3780, 3780, 189, 250, 990, 1033, 0, 0);

      // 反例 1：高者优广告点击同分母 3780（151/3780 vs 140/3780，Δ=-0.29pp @ m=0.50pp）-> INCONCLUSIVE（不误判 HARM）
      const g1 = makePassingGuardrails(3780);
      g1[0] = { id: 'l1_promo_click_60m', direction: 'higher_is_better', margin: 0.005, controlHits: 151, controlTotal: 3780, variantHits: 140, variantTotal: 3780 };
      const c1 = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs,
        isFrozen: true,
        minimumBusinessLift: 0.01,
        targetSamplePerArm: 3780,
        enrollEvents: enrolls,
        revisitEvents: makeRev(189, 250),
        guardrails: g1,
        expiredUnknownDiagnostics: diag,
        runtimeConfig: runtimeV2,
      });
      expect(c1.guardrails[0].status).toBe('INCONCLUSIVE');
      expect(c1.verdict).toBe('INCONCLUSIVE');

      // 反例 2：低者优失败率同分母 3780（38/3780 vs 95/3780，Δ=+1.51pp @ m=0.25pp）-> 终点确证 HARM，但不混为实时安全回退
      const g2 = makePassingGuardrails(3780);
      g2[1] = { id: 'l1_next_scan_fail_60m', direction: 'lower_is_better', margin: 0.0025, controlHits: 38, controlTotal: 3780, variantHits: 95, variantTotal: 3780 };
      const c2 = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs,
        isFrozen: true,
        minimumBusinessLift: 0.01,
        targetSamplePerArm: 3780,
        enrollEvents: enrolls,
        revisitEvents: makeRev(189, 250),
        guardrails: g2,
        expiredUnknownDiagnostics: makeCompleteDiag(3780, 3780, 189, 250, 1008, 1110, 0, 0),
        runtimeConfig: runtimeV2,
      });
      expect(c2.guardrails[1].status).toBe('HARM');
      expect(c2.verdict).toBe('HARM');
      expect(c2.realtimeSafetyRollbackTriggered).toBe(false);

      // 反例 3：主指标 189/3780 vs 208/3780（Δ=+0.503pp 跨 0 且未达 1pp 门槛）-> INCONCLUSIVE 兜底
      const c3 = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs,
        isFrozen: true,
        minimumBusinessLift: 0.01,
        targetSamplePerArm: 3780,
        enrollEvents: enrolls,
        revisitEvents: makeRev(189, 208),
        guardrails: makePassingGuardrails(3780),
        expiredUnknownDiagnostics: makeCompleteDiag(3780, 3780, 189, 208, 990, 1033, 0, 0),
        runtimeConfig: runtimeV2,
      });
      expect(c3.verdict).toBe('INCONCLUSIVE');

      // 实时事故由真实 3h 指标计算，即使 DATA_INVALID 也不阻断 realtimeSafetyRollbackTriggered
      const c4 = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs,
        isFrozen: true,
        enrollEvents: enrolls.slice(0, 200),
        revisitEvents: [],
        guardrails: [],
        realtimeSafetyMetrics: {
          scanError: { controlHits: 5, controlTotal: 500, variantHits: 25, variantTotal: 500 },
        },
        runtimeConfig: runtimeV2,
      });
      expect(c4.verdict).toBe('DATA_INVALID');
      expect(c4.realtimeSafetyRollbackTriggered).toBe(true);
    });
  });

  describe('B03 / B04：协议与目标文件名强绑定、跨版本锁、防覆盖 C1 v9、四条件全路径贯通与 0 流量拒绝', () => {
    it('禁止 --v2 写进 experiments.json 或 v1 写进 experiments.v2.json；禁止覆盖活跃 C1 v9；活跃 global lock 阻止回滚', async () => {
      const cacheDir = makeTempCache();
      vi.stubEnv('IPQC_CACHE_DIR', cacheDir);

      // 现存 C1 v9（v1 盘）
      const c1 = buildC1ActivationConfig(buildDefaultRuntimeConfig());
      c1.version = 9;
      writeRuntimeExperimentsConfig(c1, { expectedVersion: 1 });

      // 1) 新服读仅剩 3 项旧盘：/api/experiments 返回 3 项，/api/experiments?v=2 返回 sourceSchemaVersion='v1' 不伪补 off
      const resV2 = await getExperimentsApi(new Request('https://ipqc.cc/api/experiments?v=2'));
      expect(resV2.status).toBe(200);
      const bodyV2 = await resV2.json();
      expect(runtimeExperimentsV2ResponseSchema.safeParse(bodyV2).success).toBe(true);
      expect(bodyV2.sourceSchemaVersion).toBe('v1');
      expect('home_baseline' in bodyV2.experiments).toBe(false);
      expect(() => assertNativeV2ConfigForManagement(bodyV2)).toThrow();
      expect(hydrateV2ConfigForBrowser(bodyV2).experiments.home_baseline.mode).toBe('off');

      // 2) 企图写 v2 覆盖活跃 C1 v9（无论 expectedVersion=1 或 9）-> 全部拒绝
      const activeL1 = makeValidActiveL1V2('ab', 'r002');
      activeL1.version = 10;
      const l1Path = path.join(cacheDir, 'l1.json');
      fs.writeFileSync(l1Path, JSON.stringify(activeL1), 'utf8');
      for (const expVer of ['1', '9']) {
        expect(() =>
          execFileSync(
            'node',
            [
              'deploy/apply-experiments-config.mjs',
              '--file',
              l1Path,
              '--expected-version',
              expVer,
              '--v2',
              '--target',
              resolveExperimentsV2ConfigPath({ IPQC_CACHE_DIR: cacheDir }),
            ],
            { cwd: process.cwd(), stdio: 'pipe' },
          ),
        ).toThrow();
      }

      // 3) 错配目标文件名：--v2 指向 experiments.json，或非 --v2 指向 experiments.v2.json -> 均拒绝
      expect(() =>
        execFileSync(
          'node',
          [
            'deploy/apply-experiments-config.mjs',
            '--file',
            l1Path,
            '--expected-version',
            '9',
            '--v2',
            '--target',
            resolveExperimentsConfigPath({ IPQC_CACHE_DIR: cacheDir }),
          ],
          { cwd: process.cwd(), stdio: 'pipe' },
        ),
      ).toThrow();
      const v1Path = path.join(cacheDir, 'v1.json');
      fs.writeFileSync(v1Path, JSON.stringify(projectV2ToV1Config(activeL1)), 'utf8');
      expect(() =>
        execFileSync(
          'node',
          [
            'deploy/apply-experiments-config.mjs',
            '--file',
            v1Path,
            '--expected-version',
            '9',
            '--target',
            resolveExperimentsV2ConfigPath({ IPQC_CACHE_DIR: cacheDir }),
          ],
          { cwd: process.cwd(), stdio: 'pipe' },
        ),
      ).toThrow();

      // 4) 先收口 C1 为 v4_price(v10)，再受控迁移至 v2(v11, L1=off)，再激活 L1(v12)
      const c1Closed = buildV4PriceBaselineConfig(c1);
      writeRuntimeExperimentsConfig(c1Closed, { expectedVersion: 9 });
      const migrated = migrateV1ToV2Config({ env: { IPQC_CACHE_DIR: cacheDir }, expectedVersion: 10 });
      expect(migrated.version).toBe(11);
      expect(migrated.experiments.home_baseline.mode).toBe('off');

      // 已启用 v2 后，禁止旧 v1 写路径篡改回滚垫 experiments.json
      const v1Tamper = buildV4PriceBaselineConfig(c1Closed);
      v1Tamper.version = 12;
      expect(() => writeRuntimeExperimentsConfig(v1Tamper, { expectedVersion: 11 })).toThrow(/禁止旧 v1 写路径/);

      // 激活 L1(v12)
      const l1V12 = buildHomeBaselineAbConfig(migrated, {
        runId: 'r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        ttlDays: 28,
      });
      writeRuntimeExperimentsV2Config(l1V12, { env: { IPQC_CACHE_DIR: cacheDir }, expectedVersion: 11 });

      // 活跃全局写锁存在时，rollbackV2ToV1Config 必须拒绝（共用同一把锁）
      const gLock = resolveExperimentsGlobalLockPath({ IPQC_CACHE_DIR: cacheDir });
      fs.writeFileSync(gLock, JSON.stringify({ pid: process.pid, token: 'busy', startedAt: Date.now() }), 'utf8');
      expect(() => rollbackV2ToV1Config({ env: { IPQC_CACHE_DIR: cacheDir }, expectedVersion: 12 })).toThrow(/锁被占用/);
      fs.unlinkSync(gLock);

      // 错误 expectedVersion 必须拒绝回滚
      expect(() => rollbackV2ToV1Config({ env: { IPQC_CACHE_DIR: cacheDir }, expectedVersion: 11 })).toThrow(/版本冲突/);

      // 正确 expectedVersion=12 回滚：备份 v2 + 还原同基线 3 项 v1 + 删除 v2 + 旧 3 项读取器 200
      const rb = rollbackV2ToV1Config({ env: { IPQC_CACHE_DIR: cacheDir }, expectedVersion: 12 });
      expect(rb.interruptedHomeBaselineRunId).toBe('r002');
      expect(rb.backupPath && fs.existsSync(rb.backupPath)).toBe(true);
      expect(getRuntimeExperimentsConfig({ forceReload: true, env: { IPQC_CACHE_DIR: cacheDir } }).source).toBe('override');
      expect(getRuntimeExperimentsV2Config({ forceReload: true, env: { IPQC_CACHE_DIR: cacheDir } }).sourceSchemaVersion).toBe('v1');
    });

    it('B04：schema 全路径拦截 promo.enabled=false 绕过与缺日期，前端 trafficPercent=0 严禁入组', async () => {
      const badPromoOff = makeValidActiveL1V2('ab', 'r002');
      badPromoOff.experiments.ipsteady_promo.enabled = false;
      expect(runtimeExperimentsV2ConfigSchema.safeParse(badPromoOff).success).toBe(false);
      expect(validateActiveL1ReleaseConfig(badPromoOff).valid).toBe(false);

      const zeroTrafficSpec = { ...makeValidActiveL1V2('ab', 'r002').experiments.home_baseline, trafficPercent: 0 };
      const st = new MemoryStorage();
      const sender = vi.fn(async () => ({ confirmed: true }));
      const res = await enrollL1Cohort({
        spec: zeroTrafficSpec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: st,
        },
        snapshotEntry: makeSnapshotEntry('2026-12-26T10:00:00+08:00'),
        sender,
        nowMs: Date.parse('2026-12-26T10:00:00+08:00'),
        lockRunner: makeSerializedLockRunner(),
      });
      expect(res.status).toBe('not_recruiting');
      expect(res.autoSaved).toBe(false);
      expect(sender).not.toHaveBeenCalled();

      // 预注册完整校验：缺护栏或开自动接力均拒收
      expect(
        validatePreRegistration({
          id: 'home_baseline',
          runId: 'r002',
          experimentKey: 'home_baseline_ab_r002',
          runType: 'confirmatory',
          metricMode: 'cohort_day_retention',
          t0Iso: '2026-12-26T00:00:00+08:00',
          earliestAssignmentAtIso: '2026-12-26T00:00:00+08:00',
          minDurationHours: 168,
          maxDurationHours: 360,
          cacheRetentionDays: 35,
          retentionWindowDays: 7,
          recruitStartDay: '2026-12-26',
          recruitEndDay: '2027-01-01',
          recruitWindowHours: 168,
          assignmentTtlHours: 400,
          targetSamplePerArm: 3780,
          primary: { minimumBusinessLift: 0.015 },
          guardrails: [],
          aaGatePassed: true,
        }).valid,
      ).toBe(false);
    });
  });

  describe('B05 / B06 / B07：上游 204 拒认、超时不双写、终态不可逆、写盘失败不留档与缓存时序全链', () => {
    it('B05：上游 204 返 503 confirmed=false；超时未知态 10m 内同键重试绝不二次转发上游；缺 dedupe_key 返 400', async () => {
      const cfg = { base: 'https://umami.example', website: 'site-1' };
      const validBody = (dedupeKey?: string) => ({
        type: 'event',
        name: 'retention_enroll',
        url: '/',
        data: {
          experiment: 'home_baseline_ab_r002',
          arm: 'variant',
          cohort_day: '2026-12-26',
          cohort_hour: '10',
          browser_group: 'chromium',
        },
        ...(dedupeKey ? { dedupe_key: dedupeKey } : {}),
      });

      // 1) 留存事件缺 dedupe_key -> 直接 400，绝不跌入普通事件路径
      const rNoKey = await handleUmamiProxyRequest(
        new Request('https://ipqc.cc/api/e', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validBody()),
        }),
        cfg,
        vi.fn() as unknown as typeof fetch,
      );
      expect(rNoKey.status).toBe(400);

      // 2) 上游返回 204 -> 绝不算确认，代理返 503 confirmed=false
      const fetch204 = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
      const r204 = await handleUmamiProxyRequest(
        new Request('https://ipqc.cc/api/e', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validBody('dk_204_test_1234567890')),
        }),
        cfg,
        fetch204,
      );
      expect(r204.status).toBe(503);
      expect((await r204.json()).confirmed).toBe(false);

      // 3) 上游已接收但网络断连抛错 -> 第一次 503 uncertain，10m 内同键重试绝不再调用上游 fetcher（防双写！）
      const fetchDrop = vi.fn(async () => {
        throw new Error('socket hang up after write');
      }) as unknown as typeof fetch;
      const dropKey = 'dk_drop_test_1234567890';
      const reqDrop = () =>
        new Request('https://ipqc.cc/api/e', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(validBody(dropKey)),
        });
      const rd1 = await handleUmamiProxyRequest(reqDrop(), cfg, fetchDrop);
      const rd2 = await handleUmamiProxyRequest(reqDrop(), cfg, fetchDrop);
      expect(rd1.status).toBe(503);
      expect(rd2.status).toBe(503);
      expect((await rd2.json()).deduplicated).toBe(true);
      expect(fetchDrop).toHaveBeenCalledTimes(1);
    });

    it('B06：独立标签终态 expired_unknown 永不复活；请求中切 off 或回写配额失败均绝不 autoSaved；假时钟漂移 3 天仍稳定', async () => {
      const spec = makeValidActiveL1V2('ab', 'r002').experiments.home_baseline;
      const t0 = Date.parse('2026-12-26T10:00:00+08:00');
      const snap = makeSnapshotEntry('2026-12-26T10:00:00+08:00');

      // 1) 标签 1 发请求挂起，标签 2 超 5m 置 expired_unknown，随后标签 1 迟到收到 confirmed=true -> 绝不复活、绝不自动留档
      const sharedStorage = new MemoryStorage();
      const lock = makeSerializedLockRunner();
      let resolveTab1!: (v: { confirmed: boolean }) => void;
      const tab1Sender: ConfirmedEventSender = () => new Promise((r) => { resolveTab1 = r; });

      const tab1Promise = enrollL1Cohort({
        spec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: sharedStorage,
        },
        snapshotEntry: snap,
        sender: tab1Sender,
        nowMs: t0,
        getCommitNowMs: () => t0 + 6 * 60 * 1000,
        randomFn: () => 0.8,
        lockRunner: lock,
      });

      // 等待 tab1 写入 pending
      await new Promise((r) => setTimeout(r, 10));
      // 标签 2 在 t0 + 6m 检查并封账 expired_unknown
      const tab2Res = await enrollL1Cohort({
        spec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: sharedStorage,
        },
        snapshotEntry: snap,
        sender: async () => ({ confirmed: true }),
        nowMs: t0 + 6 * 60 * 1000,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      expect(tab2Res.status).toBe('expired_unknown');

      // 标签 1 迟到收到 200 confirmed -> 必须保持 expired_unknown，绝不复活，autoSaved=false
      resolveTab1({ confirmed: true });
      const tab1Res = await tab1Promise;
      expect(tab1Res.status).toBe('expired_unknown');
      expect(tab1Res.autoSaved).toBe(false);
      expect(readRetentionCohort(sharedStorage)?.enroll.state).toBe('expired_unknown');
      expect(readAutoBaseline({ storage: sharedStorage })).toBeNull();
      expect(readRetentionDiagnostics('home_baseline_ab_r002', sharedStorage).enrollExpiredUnknown).toBe(1);

      // 2) 请求中配置切 off -> 提交时复核拒绝，autoSaved=false
      const stOff = new MemoryStorage();
      let liveSpec = spec;
      const offRes = await enrollL1Cohort({
        spec,
        getLatestSpec: () => liveSpec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: stOff,
        },
        snapshotEntry: snap,
        sender: async () => {
          liveSpec = { ...spec, mode: 'off' };
          return { confirmed: true };
        },
        nowMs: t0,
        getCommitNowMs: () => t0 + 1000,
        randomFn: () => 0.8,
        lockRunner: makeSerializedLockRunner(),
      });
      expect(offRes.autoSaved).toBe(false);
      expect(readAutoBaseline({ storage: stOff })).toBeNull();

      // 3) 确认回写磁盘因配额失败 -> 绝不返回 autoSaved=true，磁盘仍 pending
      const stQuota = new MemoryStorage();
      const quotaRes = await enrollL1Cohort({
        spec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: stQuota,
        },
        snapshotEntry: snap,
        sender: async () => {
          stQuota.failWrite = true;
          return { confirmed: true };
        },
        nowMs: t0,
        getCommitNowMs: () => t0 + 1000,
        randomFn: () => 0.8,
        lockRunner: makeSerializedLockRunner(),
      });
      expect(quotaRes.status).toBe('pending');
      expect(quotaRes.autoSaved).toBe(false);
      stQuota.failWrite = false;
      expect(readRetentionCohort(stQuota)?.enroll.state).toBe('pending');
      expect(readAutoBaseline({ storage: stQuota })).toBeNull();
    });

    it('B07：D1 深夜开始 D2 完成、D7 完成 D8 对账送达、D8 完成非法事件经真实 sanitizeEventForCache 到统计端到端全验', async () => {
      const hmacKey = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
      const spec = makeValidActiveL1V2('ab', 'r002').experiments.home_baseline;
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };

      // D1 23:55 开始、D2 00:02 完成 -> 前端产出 day_bucket='d1', complete_day_delta='2'
      const st = new MemoryStorage();
      const lock = makeSerializedLockRunner();
      const captured: Array<{ name: string; data: Record<string, string | number | boolean> }> = [];
      const sender: ConfirmedEventSender = async (name, data) => {
        captured.push({ name, data });
        return { confirmed: true };
      };
      await enrollL1Cohort({
        spec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: st,
        },
        snapshotEntry: makeSnapshotEntry('2026-12-26T10:00:00+08:00'),
        sender,
        nowMs: Date.parse('2026-12-26T10:00:00+08:00'),
        randomFn: () => 0.8,
        lockRunner: lock,
      });

      const revRes = await checkAndReportL1Revisit({
        spec,
        surface: 'home',
        scanStartMs: Date.parse('2026-12-27T23:55:00+08:00'),
        scanCompleteMs: Date.parse('2026-12-28T00:02:00+08:00'),
        restoredFromCache: false,
        phase: 'complete',
        error: null,
        degraded: false,
        optedOut: false,
        storage: st,
        sender,
        nowMs: Date.parse('2026-12-28T00:02:00+08:00'),
        lockRunner: lock,
      });
      expect(revRes.status).toBe('confirmed');
      expect(revRes.dayBucket).toBe('d1');
      expect(revRes.completeDayDelta).toBe('2');

      // 经过真实 sanitizeEventForCache 清洗（显式传真实数值 ts）再送入 evaluateCohortRetentionExperiment
      const cachedEnrollC = sanitizeEventForCache(
        {
          eventName: 'retention_enroll',
          sessionKey: 's_c',
          ts: Date.parse('2026-12-26T10:00:00+08:00'),
          urlPath: '/',
          props: { experiment: 'home_baseline_ab_r002', arm: 'control', cohort_day: '2026-12-26', browser_group: 'chromium' },
        },
        hmacKey,
        'site-1',
        'scope-l1',
      );
      const cachedEnrollV = sanitizeEventForCache(
        {
          eventName: 'retention_enroll',
          sessionKey: 's_v',
          ts: Date.parse('2026-12-26T10:00:00+08:00'),
          urlPath: '/',
          props: captured[0].data,
        },
        hmacKey,
        'site-1',
        'scope-l1',
      );
      const cachedCrossMidnight = sanitizeEventForCache(
        {
          eventName: 'retention_revisit',
          sessionKey: 's_v2',
          ts: Date.parse('2026-12-28T00:02:00+08:00'),
          urlPath: '/',
          props: captured[1].data,
        },
        hmacKey,
        'site-1',
        'scope-l1',
      );
      // 伪造 D8 完成非法事件（complete_day_delta='8'）经真实 sanitizeEventForCache -> 被脱敏为 [redacted] 并被统计拒收！
      const cachedIllegalD8 = sanitizeEventForCache(
        {
          eventName: 'retention_revisit',
          sessionKey: 's_bad',
          ts: Date.parse('2027-01-03T00:00:03+08:00'),
          urlPath: '/',
          props: {
            experiment: 'home_baseline_ab_r002',
            arm: 'control',
            cohort_day: '2026-12-26',
            day_bucket: 'd4_7',
            complete_day_delta: '8',
            revisit_surface: 'home',
            browser_group: 'chromium',
          },
        },
        hmacKey,
        'site-1',
        'scope-l1',
      );
      expect(cachedIllegalD8.props.complete_day_delta).toBe('[redacted]');

      // 末批 2027-01-01：D7 完成（complete_day_delta='7'），D8 对账期 05:00 送达 -> 经真实缓存后正常归账！
      const cachedLastEnrollV = sanitizeEventForCache(
        {
          eventName: 'retention_enroll',
          sessionKey: 's_lv',
          ts: Date.parse('2027-01-01T10:00:00+08:00'),
          urlPath: '/',
          props: { experiment: 'home_baseline_ab_r002', arm: 'variant', cohort_day: '2027-01-01', browser_group: 'chromium' },
        },
        hmacKey,
        'site-1',
        'scope-l1',
      );
      const cachedDelayedD7 = sanitizeEventForCache(
        {
          eventName: 'retention_revisit',
          sessionKey: 's_ld',
          ts: Date.parse('2027-01-09T05:00:00+08:00'), // D8 对账期内送达（1/1 + 8d = 1/9，严格 < D9 1/10 00:00）
          urlPath: '/',
          props: {
            experiment: 'home_baseline_ab_r002',
            arm: 'variant',
            cohort_day: '2027-01-01',
            day_bucket: 'd4_7',
            complete_day_delta: '7',
            revisit_surface: 'home',
            browser_group: 'chromium',
          },
        },
        hmacKey,
        'site-1',
        'scope-l1',
      );
      // B07：恰好到达 D9 00:00:00+08:00（排他上界）及缺失 ts 必须全部拒收
      const cachedAtExactD9 = sanitizeEventForCache(
        {
          eventName: 'retention_revisit',
          sessionKey: 's_d9',
          ts: Date.parse('2027-01-10T00:00:00+08:00'),
          urlPath: '/',
          props: {
            experiment: 'home_baseline_ab_r002',
            arm: 'control',
            cohort_day: '2027-01-01',
            day_bucket: 'd4_7',
            complete_day_delta: '7',
            revisit_surface: 'home',
            browser_group: 'chromium',
          },
        },
        hmacKey,
        'site-1',
        'scope-l1',
      );
      const cachedMissingTs = {
        ...cachedDelayedD7,
        ts: NaN,
      };

      const res = evaluateCohortRetentionExperiment({
        experimentKey: 'home_baseline_ab_r002',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cutoffMs: Date.parse('2027-01-10T00:00:00+08:00'),
        isFrozen: true,
        targetSamplePerArm: 1,
        enrollEvents: [cachedEnrollC, cachedEnrollV, cachedLastEnrollV],
        revisitEvents: [cachedCrossMidnight, cachedIllegalD8, cachedDelayedD7, cachedAtExactD9, cachedMissingTs],
        guardrails: makePassingGuardrails(2),
        expiredUnknownDiagnostics: { controlAttempted: 1, variantAttempted: 2, controlExpiredUnknown: 0, variantExpiredUnknown: 0 },
        runtimeConfig: runtimeV2,
      });
      expect(res.matureTotals.variantRevisit).toBe(2); // 跨午夜 D1->D2 + 末批 D7 延迟送达均入账
      expect(res.matureTotals.controlRevisit).toBe(0); // D8 非法事件与 D9 恰好截止事件均被拒
      expect(res.rejectedEvents.redactedProp).toBe(1);
      expect(res.rejectedEvents.receivedAfterReconcileCutoff).toBe(1);
      expect(res.rejectedEvents.missingTimestamp).toBe(1);
    });
  });

  describe('B08 / P1-1：四类前端护栏精准归因、切 off 停发、转手动再取消不复活与空串损坏', () => {
    it('promo_click 按 viewDedupKey 精准匹配；next_scan_fail 仅记首个新 self 轮次；auto_disable 验清理结果；转手动->取消固定->再完检不复活', async () => {
      const spec = makeValidActiveL1V2('ab', 'r002').experiments.home_baseline;
      const expKey = formatHomeBaselineExpKey(spec)!;
      const t0 = Date.parse('2026-12-26T10:00:00+08:00');
      const snap = makeSnapshotEntry('2026-12-26T10:00:00+08:00');
      const st = new MemoryStorage();
      const lock = makeSerializedLockRunner();

      await enrollL1Cohort({
        spec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: st,
        },
        snapshotEntry: snap,
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });

      // 1) promo_click：入组后首页曝光 key_home，点入组前 AI 广告 key_ai 拒计；点 key_home 才记
      const sentGuardrails: string[] = [];
      const gSender: ConfirmedEventSender = async (_n, data) => {
        sentGuardrails.push(`${data.guardrail_kind}:${data.guardrail_window}`);
        return { confirmed: true };
      };
      await markPromoViewAfterEnrollment({
        spec,
        viewDedupKey: 'home|self|r1|after_card|clean_price',
        nowMs: t0 + 1000,
        storage: st,
        lockRunner: lock,
      });
      const wrongPromo = await recordL1GuardrailEvent({
        spec,
        kind: 'promo_click',
        viewDedupKey: 'claude|self|r0|after_card|ai_risk',
        nowMs: t0 + 2000,
        optedOut: false,
        storage: st,
        sender: gSender,
        lockRunner: lock,
      });
      expect(wrongPromo).toEqual([]);
      const rightPromo = await recordL1GuardrailEvent({
        spec,
        kind: 'promo_click',
        viewDedupKey: 'home|self|r1|after_card|clean_price',
        nowMs: t0 + 3000,
        optedOut: false,
        storage: st,
        sender: gSender,
        lockRunner: lock,
      });
      expect(rightPromo).toEqual(['60m', '24h']);

      // 切 off 后严禁再发任何护栏
      const offSpec = { ...spec, mode: 'off' as const };
      const afterOff = await recordL1GuardrailEvent({
        spec: offSpec,
        kind: 'adjacent_outbound',
        nowMs: t0 + 4000,
        optedOut: false,
        storage: st,
        sender: gSender,
        lockRunner: lock,
      });
      expect(afterOff).toEqual([]);

      // 2) next_scan_fail：第二轮成功封账后，第三轮失败绝不再误记 next_scan_fail
      await recordFirstPostEnrollSelfOutcome({
        spec,
        outcome: 'succeeded',
        roundId: `home:${t0 + 10_000}`,
        startedAtMs: t0 + 10_000,
        nowMs: t0 + 12_000,
        optedOut: false,
        storage: st,
        sender: gSender,
        lockRunner: lock,
      });
      await recordFirstPostEnrollSelfOutcome({
        spec,
        outcome: 'failed',
        roundId: `home:${t0 + 20_000}`,
        startedAtMs: t0 + 20_000,
        nowMs: t0 + 22_000,
        optedOut: false,
        storage: st,
        sender: gSender,
        lockRunner: lock,
      });
      expect(sentGuardrails.filter((x) => x.startsWith('next_scan_fail'))).toEqual([]);

      // 3) P1-1：转手动固定 -> 取消固定 -> 再次完检 -> 自动留档绝不复活！
      handleConvertAutoToManualBaseline(snap, st);
      expect(readAutoBaseline({ storage: st })).toBeNull();
      setBaseline(null, st);
      const afterUnpin = await enrollL1Cohort({
        spec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: st,
        },
        snapshotEntry: makeSnapshotEntry('2026-12-27T10:00:00+08:00'),
        sender: async () => ({ confirmed: true }),
        nowMs: t0 + 86_400_000,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      expect(afterUnpin.status).toBe('already_confirmed');
      expect(afterUnpin.autoSaved).toBe(false);
      expect(readAutoBaseline({ storage: st })).toBeNull();

      // 4) auto_disable 存储失败绝不报 cleared=true；正常才上报
      const failSt = new MemoryStorage();
      failSt.failWrite = true;
      const failDis = await disableAutoBaselineWithTracking({
        spec,
        optedOut: false,
        storage: failSt,
        sender: gSender,
        nowMs: t0 + 30_000,
        lockRunner: lock,
      });
      expect(failDis.cleared).toBe(false);
      expect(failDis.reported).toBe(false);

      // 5) P1-1：空字符串 '' 判 corrupt_or_unreadable；?aoff=1 -> ?aoff=0 防重入；30 天惰性过期
      const emptySt = new MemoryStorage();
      emptySt.setItem(BASELINE_STORAGE_KEY, '');
      expect(readBaselineStatus(emptySt).status).toBe('corrupt_or_unreadable');

      handleOptOutForRetention(st);
      expect(isExpKeyBlocked(expKey, st)).toBe(true);
      expect(readRetentionCohort(st)).toBeNull();
      expect(getAllowedAutoBaselineExpKeys(spec, st)).toEqual([]);

      // clearHistory 保留停用选择并防重入；另独立验证未清空的自动快照 30 天惰性过期 + 有效 pending 队列被回滚撤销
      const stClear = new MemoryStorage();
      await disableAutoBaselineWithTracking({ spec, optedOut: false, storage: stClear, sender: gSender, nowMs: t0, lockRunner: lock });
      clearHistory(stClear);
      expect(stClear.getItem(AUTO_BASELINE_DISABLED_KEY)).toBe('1');
      expect(readEffectiveBaseline({ storage: stClear }).kind).toBe('none');
      expect(readBaseline(stClear)).toBeNull();

      const stTtl = new MemoryStorage();
      await enrollL1Cohort({
        spec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: stTtl,
        },
        snapshotEntry: snap,
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      expect(readAutoBaseline({ storage: stTtl, nowMs: t0 + 1000 })).not.toBeNull();
      expect(readAutoBaseline({ storage: stTtl, nowMs: t0 + AUTO_BASELINE_TTL_MS + 1 })).toBeNull();

      const stRollback = new MemoryStorage();
      await enrollL1Cohort({
        spec,
        eligibility: {
          page: 'home',
          mode: 'self',
          restoredFromCache: false,
          phase: 'complete',
          error: null,
          reportFailure: null,
          report: makeValidReport(),
          optedOut: false,
          storage: stRollback,
        },
        snapshotEntry: snap,
        sender: async () => ({ confirmed: false }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      expect(readRetentionCohort(stRollback)?.enroll.state).toBe('pending');
      handleRollbackRetentionBatch(expKey, stRollback);
      expect(readRetentionCohort(stRollback)?.enroll.state).toBe('expired_unknown');
      expect(addShanghaiDays('2026-12-26', 8)).toBe('2027-01-03');
      expect(shanghaiMidnightMs('2026-02-31')).toBeNaN();
    });
  });

  describe('Gate B R2 全链反例闭环（B01~B08 / P1-1~P1-5 零回归）', () => {
    it('B01 + B02：真实 CLI --mode incremental --write（隔离临时目录 + 假 fetch）同时跑通 L1 JSON/MD/快照，且单臂 1/3780 联动抑制、5 项硬门禁反例均拒放行', { timeout: 30_000 }, () => {
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      runtimeV2.experiments.home_baseline.phase = 'reconciling';
      const spec = {
        id: 'home_baseline',
        name: 'L1 自动留作对照',
        runId: 'r002',
        runType: 'confirmatory',
        experimentKey: 'home_baseline_ab_r002',
        metricMode: 'cohort_day_retention',
        t0Iso: '2026-12-26T00:00:00+08:00',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cohortScope: 'l1-r002',
        aaGatePassed: true,
        retentionWindowDays: 7,
        recruitWindowHours: 168,
        minDurationHours: 168,
        maxDurationHours: 360,
        cacheRetentionDays: 35,
        assignmentTtlHours: 672,
        earliestAssignmentAtIso: '2026-12-26T00:00:00+08:00',
        targetSamplePerArm: 3780,
        primary: { minimumBusinessLift: 0.01 },
        guardrails: CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline.map((id) => ({
          id,
          nonInferiorityMargin: 0.01,
          direction: id.includes('fail') || id.includes('disable') ? 'lower_is_better' : 'higher_is_better',
        })),
      };

      // 真实 CLI --mode incremental --write 集成测试（隔离目录，不碰生产/仓库）
      const cliDir = makeTempCache();
      const homeDir = path.join(cliDir, 'home');
      const reportsDir = path.join(cliDir, 'reports');
      const registryPath = path.join(cliDir, 'registry.json');
      const runtimePath = path.join(cliDir, 'runtime.json');
      const mockFetchPath = path.join(cliDir, 'mock-fetch.cjs');
      fs.mkdirSync(homeDir, { recursive: true });
      fs.writeFileSync(registryPath, JSON.stringify({ experiments: [spec], snapshots: [] }));
      fs.writeFileSync(runtimePath, JSON.stringify(runtimeV2));
      fs.writeFileSync(
        mockFetchPath,
        `globalThis.fetch = async () => Response.json({ page: 1, count: 0, data: [], isCapped: false, visits: { value: 10 }, visitors: { value: 10 }, pageviews: { value: 20 } });`,
      );
      const cliRun = spawnSync(
        'node',
        [
          '-r',
          mockFetchPath,
          'scripts/ab-report.mjs',
          '--mode',
          'incremental',
          '--window-end',
          '2026-12-26T03:55:00+08:00',
          '--revise',
          '--write',
          '--runtime-config',
          runtimePath,
        ],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: homeDir,
            UMAMI_API_TOKEN: 'dummy-offline-token',
            IPQC_AB_REGISTRY_PATH: registryPath,
            IPQC_AB_REPORTS_DIR: reportsDir,
          },
        },
      );
      expect(cliRun.status).toBe(0);
      expect(cliRun.stdout).toContain('独立 3h 实时事故安全通道');
      const writtenJson = JSON.parse(fs.readFileSync(path.join(reportsDir, '2026-12-26-0355-r1.json'), 'utf8'));
      expect(writtenJson.experiments[0].metricMode).toBe('cohort_day_retention');
      expect(writtenJson.experiments[0].cohortRetention).toBeUndefined();
      expect(fs.existsSync(path.join(reportsDir, '2026-12-26-0355-r1.md'))).toBe(true);
      const updatedReg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      expect(updatedReg.snapshots.length).toBe(1);

      const t = Date.parse('2027-01-10T03:55:00+08:00');
      const enrollTs = Date.parse('2026-12-26T00:05:00+08:00');
      const revTs = Date.parse('2026-12-27T01:00:00+08:00');
      const events: Record<string, Array<Record<string, unknown>>> = {
        retention_enroll: [],
        retention_revisit: [],
        retention_guardrail: [],
        retention_diag: [],
      };
      for (const arm of ['control', 'variant']) {
        const base = { arm, experiment: spec.experimentKey, browser_group: 'chromium', cohort_day: '2026-12-26' };
        for (let i = 0; i < 3780; i += 1) {
          events.retention_enroll.push({ ts: enrollTs, props: { ...base, cohort_hour: '00' } });
          events.retention_diag.push({
            ts: enrollTs,
            props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' },
          });
        }
        const revCount = arm === 'control' ? 189 : 300;
        for (let i = 0; i < revCount; i += 1) {
          events.retention_revisit.push({
            ts: revTs,
            props: { ...base, day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home' },
          });
        }
      }
      const healthyGuardrails = [
        'promo_click',
        'next_scan_fail',
        'adjacent_task',
        'adjacent_network_boost',
        'adjacent_residential',
        'adjacent_outbound',
        'auto_disable',
      ].flatMap((kind) => {
        const countC = kind === 'auto_disable' ? 0 : kind === 'next_scan_fail' ? 30 : 120;
        const countV = kind === 'auto_disable' ? 10 : kind === 'next_scan_fail' ? 30 : 120;
        return [
          ...Array.from({ length: countC }, () => ({
            ts: enrollTs + 60_000,
            props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
          })),
          ...Array.from({ length: countV }, () => ({
            ts: enrollTs + 60_000,
            props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
          })),
        ];
      });
      // 同步补齐真实 revisit 与逐项 60m guardrail 投递诊断（闭环 R4 P0-3 + R5 P0-2）
      const fullDiags = [
        ...events.retention_diag,
        ...Array.from({ length: 189 }, () => ({
          ts: revTs,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
        })),
        ...Array.from({ length: 300 }, () => ({
          ts: revTs,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
        })),
        ...healthyGuardrails.map((g) => ({
          ts: g.ts,
          props: {
            arm: g.props.arm,
            experiment: spec.experimentKey,
            cohort_day: '2026-12-26',
            event_type: 'guardrail',
            outcome: 'attempted',
            guardrail_kind: g.props.guardrail_kind,
            guardrail_window: g.props.guardrail_window,
          },
        })),
      ];

      // 正常完整事件（含真实 retention_diag 与真实 guardrail）-> WIN 映射为 READY_FOR_MANUAL_REVIEW（绝非 SHIP_VARIANT）
      const winRep = evaluateCohortRetentionForReport(
        spec,
        { ...events, retention_guardrail: healthyGuardrails, retention_diag: fullDiags },
        { scheduledRunMs: t, runtimeConfig: runtimeV2 },
      );
      expect(winRep.cohortRetention.verdict).toBe('WIN');
      expect(winRep.decisionState).toBe('READY_FOR_MANUAL_REVIEW');
      expect(winRep.canShip).toBe(false);

      const rawReport = {
        schemaVersion: SCHEMA_VERSION,
        demo: false,
        mode: 'incremental',
        runStatus: 'OK',
        scheduledWindowKey: '2027-01-10-0355',
        revision: 1,
        scheduledRunMs: t,
        actualRunMs: t,
        windows: computeWindows(t, Date.parse(spec.t0Iso), 5, 3),
        experiments: [winRep],
      };
      const pub = buildSanitizedPublicReport(rawReport);
      expect(pub.experiments[0].cohortRetention).toBeUndefined();
      expect(pub.experiments[0].decisionState).toBe('READY_FOR_MANUAL_REVIEW');
      const md = renderExperimentMarkdownReport(rawReport);
      expect(md).toContain('独立 3h 实时事故安全通道');
      expect(md).toContain('READY_FOR_MANUAL_REVIEW');

      // 单臂 1/3780 必须联动抑制
      const singleHit = evaluateCohortRetentionForReport(
        spec,
        { ...events, retention_revisit: [events.retention_revisit[0]], retention_guardrail: healthyGuardrails },
        { scheduledRunMs: t, runtimeConfig: runtimeV2 },
      );
      expect(singleHit.metrics[0].suppressed).toBe(true);
      expect(singleHit.metrics[0].control.hits).toBe('<5');
      expect(singleHit.metrics[0].diff).toBeNull();

      // 反例①：删减 6 条护栏 + aaGatePassed=false -> GATE_FAIL / DATA_INVALID
      const badPreReg = evaluateCohortRetentionForReport(
        { ...spec, guardrails: spec.guardrails.slice(0, 1), aaGatePassed: false },
        { ...events, retention_guardrail: healthyGuardrails },
        { scheduledRunMs: t, runtimeConfig: runtimeV2 },
      );
      expect(badPreReg.decisionState).toBe('GATE_FAIL');
      expect(badPreReg.cohortRetention.verdict).toBe('DATA_INVALID');

      // 反例②：7 项护栏定义齐全但 0 护栏事件且无采集健康证明 -> GATE_FAIL / DATA_INVALID
      const zeroNoProof = evaluateCohortRetentionForReport(
        spec,
        events,
        { scheduledRunMs: t, runtimeConfig: runtimeV2 },
      );
      expect(zeroNoProof.decisionState).toBe('GATE_FAIL');
      expect(zeroNoProof.cohortRetention.verdict).toBe('DATA_INVALID');

      // 反例③：backfillPending=true -> GATE_PENDING / OBSERVING
      const bfRep = evaluateCohortRetentionForReport(
        spec,
        { ...events, retention_guardrail: healthyGuardrails, retention_diag: fullDiags },
        { scheduledRunMs: t, runtimeConfig: runtimeV2, backfillPending: true },
      );
      expect(bfRep.gate0.status).toBe('GATE_PENDING');
      expect(bfRep.decisionState).toBe('GATE_PENDING');
      expect(bfRep.cohortRetention.verdict).toBe('OBSERVING');

      // 反例④：mode='off' + 错 runId -> GATE_FAIL / DATA_INVALID
      const offBroken = structuredClone(runtimeV2);
      offBroken.experiments.home_baseline.mode = 'off';
      offBroken.experiments.home_baseline.runId = 'stale';
      const offRep = evaluateCohortRetentionForReport(
        spec,
        { ...events, retention_guardrail: healthyGuardrails },
        { scheduledRunMs: t, runtimeConfig: offBroken },
      );
      expect(offRep.decisionState).toBe('GATE_FAIL');
      expect(offRep.cohortRetention.verdict).toBe('DATA_INVALID');

      // 反例⑤：A/A 仅 1/arm 或存在 1 条错配日桶 -> AA_FAIL
      const aaCfg = { ...makeValidActiveL1V2('aa', 'r001'), sourceSchemaVersion: 'v2' };
      aaCfg.experiments.home_baseline.phase = 'reconciling';
      const aaSpec = {
        ...spec,
        runType: 'aa_validation',
        runId: 'r001',
        experimentKey: 'home_baseline_aa_r001',
        recruitStartDay: aaCfg.experiments.home_baseline.recruitStartDay,
        recruitEndDay: aaCfg.experiments.home_baseline.recruitEndDay,
        recruitWindowHours: 72,
        minDurationHours: 72,
        assignmentTtlHours: 504,
      };
      const aaGuardrailKinds = [
        'promo_click',
        'next_scan_fail',
        'adjacent_task',
        'adjacent_network_boost',
        'adjacent_residential',
        'adjacent_outbound',
      ];
      const aaGuardrails1 = aaGuardrailKinds.flatMap((kind) =>
        ['control', 'variant'].map((arm) => ({
          ts: enrollTs + 60_000,
          props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
      );
      const aaTiny = evaluateCohortRetentionForReport(
        aaSpec,
        {
          retention_enroll: ['control', 'variant'].map((arm) => ({
            ts: enrollTs,
            props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium' },
          })),
          retention_revisit: ['control', 'variant'].map((arm) => ({
            ts: revTs,
            props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
          })),
          retention_guardrail: aaGuardrails1,
          retention_diag: [
            ...['control', 'variant'].map((arm) => ({
              ts: enrollTs,
              props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' },
            })),
            ...['control', 'variant'].map((arm) => ({
              ts: revTs,
              props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
            })),
            ...aaGuardrails1.map((g) => ({
              ts: g.ts,
              props: { arm: g.props.arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: g.props.guardrail_kind, guardrail_window: g.props.guardrail_window },
            })),
          ],
        },
        { scheduledRunMs: t, runtimeConfig: aaCfg },
      );
      expect(aaTiny.cohortRetention.verdict).toBe('AA_FAIL');

      const aaMismatch = evaluateCohortRetentionForReport(
        aaSpec,
        {
          retention_enroll: ['control', 'variant'].flatMap((arm) =>
            Array.from({ length: 200 }, () => ({
              ts: enrollTs,
              props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium' },
            })),
          ),
          retention_revisit: [
            ...['control', 'variant'].flatMap((arm) =>
              Array.from({ length: 10 }, () => ({
                ts: revTs,
                props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
              })),
            ),
            {
              ts: revTs,
              props: { arm: 'control', experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '7', revisit_surface: 'home', browser_group: 'chromium' },
            },
          ],
          retention_guardrail: aaGuardrails1,
          retention_diag: [
            ...['control', 'variant'].flatMap((arm) =>
              Array.from({ length: 200 }, () => ({
                ts: enrollTs,
                props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' },
              })),
            ),
            ...['control', 'variant'].flatMap((arm) =>
              Array.from({ length: 10 }, () => ({
                ts: revTs,
                props: { arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
              })),
            ),
            ...aaGuardrails1.map((g) => ({
              ts: g.ts,
              props: { arm: g.props.arm, experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: g.props.guardrail_kind, guardrail_window: g.props.guardrail_window },
            })),
          ],
        },
        { scheduledRunMs: t, runtimeConfig: aaCfg },
      );
      expect(aaMismatch.cohortRetention.rejectedEvents.mismatchedDayBucket).toBe(1);
      expect(aaMismatch.cohortRetention.verdict).toBe('AA_FAIL');

      // 实时事故独立评估：停用率 >5% 未显著不误报，显著才报；邻近任务骤降可独立检出
      const nonSigDisable = evaluateRealtimeSafetyIncident({ autoDisable: { variantHits: 11, variantTotal: 200 } });
      expect(nonSigDisable.triggered).toBe(false);
      const sigDisable = evaluateRealtimeSafetyIncident({ autoDisable: { variantHits: 20, variantTotal: 200 } });
      expect(sigDisable.triggered).toBe(true);
      const adjDrop = evaluateRealtimeSafetyIncident({
        adjacentTask: { controlHits: 80, controlTotal: 200, variantHits: 50, variantTotal: 200 },
      });
      expect(adjDrop.triggered).toBe(true);
    });

    it('B03：禁无授权首次写 v2、禁重复迁移、禁借迁移关广告、禁 --kill-l1 --out 覆盖活动盘', { timeout: 30_000 }, () => {
      const dir = makeTempCache();
      const env = { ...process.env, IPQC_CACHE_DIR: dir };
      const v1Path = path.join(dir, 'experiments.json');
      const v2Path = path.join(dir, 'experiments.v2.json');
      const v1Closed = buildV4PriceBaselineConfig(buildDefaultRuntimeConfig());
      v1Closed.version = 10;
      fs.writeFileSync(v1Path, JSON.stringify(v1Closed, null, 2));

      const activeAb = makeValidActiveL1V2('ab', 'r002');
      activeAb.version = 11;
      expect(() => writeRuntimeExperimentsV2Config(activeAb, { env, expectedVersion: 10 })).toThrow();

      const badDraftPath = path.join(dir, 'bad-migrate.json');
      const badDraft = buildDefaultRuntimeV2Config();
      badDraft.version = 11;
      badDraft.experiments.ipsteady_promo.enabled = false;
      fs.writeFileSync(badDraftPath, JSON.stringify(badDraft, null, 2));
      const badMig = spawnSync(
        'node',
        ['deploy/apply-experiments-config.mjs', '--v2', '--migrate-from-v1', '--file', badDraftPath, '--expected-version', '10'],
        { cwd: process.cwd(), env, encoding: 'utf8' },
      );
      expect(badMig.status).not.toBe(0);
      expect(JSON.parse(fs.readFileSync(v1Path, 'utf8')).experiments.ipsteady_promo.enabled).toBe(true);
      expect(fs.existsSync(v2Path)).toBe(false);

      migrateV1ToV2Config({ env, expectedVersion: 10 });
      activeAb.version = 12;
      writeRuntimeExperimentsV2Config(activeAb, { env, expectedVersion: 11 });
      expect(() => migrateV1ToV2Config({ env, expectedVersion: 12 })).toThrow();
      expect(getRuntimeExperimentsV2Config({ env, forceReload: true }).rawV2?.experiments.home_baseline.mode).toBe('ab');

      const badOut = spawnSync(
        'npx',
        ['tsx', 'scripts/ab-config.mjs', '--kill-l1', '--out', v1Path],
        { cwd: process.cwd(), env, encoding: 'utf8' },
      );
      expect(badOut.status).not.toBe(0);
      expect(getRuntimeExperimentsConfig({ env, forceReload: true }).source).toBe('override');
      expect(getRuntimeExperimentsV2Config({ env, forceReload: true }).rawV2?.experiments.home_baseline.mode).toBe('ab');
    });

    it('B05：HTTP 200 显式失败体 {ok:false,error:...} 拒认 503；跨重启磁盘持久化保留满 10m 窗', async () => {
      const idemDir = makeTempCache();
      process.env.IPQC_IDEMPOTENCY_DIR = idemDir;
      try {
        const mkReq = (key: string) =>
          new Request('https://ipqc.cc/api/e', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              type: 'event',
              name: 'retention_enroll',
              url: '/',
              data: { experiment: 'home_baseline_ab_r002', arm: 'control', cohort_day: '2026-12-26', cohort_hour: '12', browser_group: 'chromium' },
              dedupe_key: key,
            }),
          });

        const denyRes = await handleUmamiProxyRequest(
          mkReq('deny_explicit_fail_01'),
          { base: 'https://umami.example', website: 'ws-1' },
          async () => new Response(JSON.stringify({ ok: false, error: 'not saved' }), { status: 200 }),
        );
        expect(denyRes.status).toBe(503);
        expect((await denyRes.json()).confirmed).toBe(false);

        let calls = 0;
        const t = Date.parse('2026-12-26T12:00:00+08:00');
        const r1 = await executeIdempotentRelay(
          'cross_restart_key_001',
          async () => {
            calls += 1;
            return { confirmed: true, cache: 'tok-1' };
          },
          t,
          { dir: idemDir },
        );
        expect(r1.status).toBe('confirmed');
        expect(calls).toBe(1);

        const r2 = await executeIdempotentRelay(
          'cross_restart_key_001',
          async () => {
            calls += 1;
            return { confirmed: true, cache: 'tok-2' };
          },
          t + 180_000,
          { dir: idemDir },
        );
        expect(r2.status).toBe('confirmed');
        expect(r2.deduplicated).toBe(true);
        expect(calls).toBe(1);
      } finally {
        delete process.env.IPQC_IDEMPOTENCY_DIR;
      }
    });

    it('B06 + B08 + P1-1：生产默认时钟 301s 拒确认、跨轮重试不写 snap2、护栏两窗间退出停发、防重入写失败原地墓碑、多标签入组前扫描不抢先封账、离线调度器补送', async () => {
      const spec = makeValidActiveL1V2('ab', 'r002').experiments.home_baseline;
      const t0 = Date.parse('2026-12-26T11:00:00+08:00');
      const lock = makeSerializedLockRunner();
      const snap1 = { ...makeSnapshotEntry('2026-12-26T11:00:00+08:00'), id: 'snap-round-1' };
      const snap2 = { ...makeSnapshotEntry('2026-12-26T11:00:20+08:00'), id: 'snap-round-2' };

      const origNow = Date.now;
      try {
        Date.now = () => t0;
        const stClock = new MemoryStorage();
        const res301 = await enrollL1Cohort({
          spec,
          eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stClock },
          snapshotEntry: snap1,
          sender: async () => {
            Date.now = () => t0 + 301_000;
            return { confirmed: true };
          },
          nowMs: t0,
          randomFn: () => 0.8,
          lockRunner: lock,
        });
        expect(res301.status).toBe('expired_unknown');
        expect(res301.autoSaved).toBe(false);
      } finally {
        Date.now = origNow;
      }

      const stRetry = new MemoryStorage();
      await enrollL1Cohort({
        spec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stRetry },
        snapshotEntry: snap1,
        sender: async () => ({ confirmed: false }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      const retryRes = await enrollL1Cohort({
        spec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stRetry },
        snapshotEntry: snap2,
        sender: async () => ({ confirmed: true }),
        nowMs: t0 + 20_000,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      expect(retryRes.status).toBe('confirmed');
      expect(retryRes.autoSaved).toBe(false);
      expect(readAutoBaseline({ storage: stRetry })).toBeNull();

      const stGuard = new MemoryStorage();
      await enrollL1Cohort({
        spec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stGuard },
        snapshotEntry: snap1,
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      await markPromoViewAfterEnrollment({ spec, viewDedupKey: 'k-mid-optout', nowMs: t0 + 1000, storage: stGuard, lockRunner: lock });
      const calledWins: string[] = [];
      const outWins = await recordL1GuardrailEvent({
        spec,
        kind: 'promo_click',
        viewDedupKey: 'k-mid-optout',
        nowMs: t0 + 2000,
        optedOut: false,
        storage: stGuard,
        lockRunner: lock,
        sender: async (_n, d) => {
          calledWins.push(String(d.guardrail_window));
          handleOptOutForRetention(stGuard);
          return { confirmed: true };
        },
      });
      expect(calledWins).toEqual(['60m']);
      expect(outWins).toEqual([]);

      const stDeny = new MemoryStorage();
      await enrollL1Cohort({
        spec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stDeny },
        snapshotEntry: snap1,
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      const origSet = stDeny.setItem.bind(stDeny);
      stDeny.setItem = (k: string, v: string) => {
        if (k === RETENTION_BLOCKED_EXPS_KEY) throw new Error('quota');
        origSet(k, v);
      };
      const optRes = handleOptOutForRetention(stDeny);
      expect(optRes).toBe(true);
      expect(readRetentionCohort(stDeny)?.tombstoned).toBe(true);
      stDeny.setItem = origSet;
      const reenrollRes = await enrollL1Cohort({
        spec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stDeny },
        snapshotEntry: snap1,
        sender: async () => ({ confirmed: true }),
        nowMs: t0 + 5000,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      expect(reenrollRes.status).toBe('blocked_reentry');
      expect(reenrollRes.autoSaved).toBe(false);

      const stRace = new MemoryStorage();
      await enrollL1Cohort({
        spec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stRace },
        snapshotEntry: snap1,
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      const preTabSettled = await recordFirstPostEnrollSelfOutcome({
        spec,
        outcome: 'succeeded',
        roundId: 'tab-old',
        startedAtMs: t0 - 5000,
        nowMs: t0 + 3000,
        optedOut: false,
        storage: stRace,
        sender: async () => ({ confirmed: true }),
        lockRunner: lock,
      });
      expect(preTabSettled).toBe(false);
      await registerFirstPostEnrollSelfStart({ spec, roundId: 'tab-new', startedAtMs: t0 + 10_000, storage: stRace, lockRunner: lock });
      const failSent: string[] = [];
      const postTabSettled = await recordFirstPostEnrollSelfOutcome({
        spec,
        outcome: 'failed',
        roundId: 'tab-new',
        startedAtMs: t0 + 10_000,
        nowMs: t0 + 12_000,
        optedOut: false,
        storage: stRace,
        sender: async (_n, d) => {
          failSent.push(String(d.guardrail_kind));
          return { confirmed: true };
        },
        lockRunner: lock,
      });
      expect(postTabSettled).toBe(true);
      expect(failSent).toEqual(['next_scan_fail']);

      const stOffline = new MemoryStorage();
      await enrollL1Cohort({
        spec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stOffline },
        snapshotEntry: snap1,
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      const d1Ms = t0 + 26 * 3600_000;
      const revPending = await checkAndReportL1Revisit({
        spec,
        surface: 'home',
        scanStartMs: d1Ms - 5000,
        scanCompleteMs: d1Ms,
        restoredFromCache: false,
        phase: 'complete',
        error: null,
        degraded: false,
        optedOut: false,
        storage: stOffline,
        sender: async () => ({ confirmed: false }),
        nowMs: d1Ms,
        lockRunner: lock,
      });
      expect(revPending.status).toBe('pending');
      const reconcilingSpec = { ...spec, phase: 'reconciling' as const };
      const diagSent: string[] = [];
      const recRes = await reconcilePendingRetentionTasks({
        storage: stOffline,
        getLatestSpec: () => reconcilingSpec,
        isCurrentlyOptedOut: () => false,
        sender: async () => ({ confirmed: true }),
        diagSender: async (p) => {
          diagSent.push(`${p.event_type}:${p.outcome}`);
          return true;
        },
        nowMs: d1Ms + 60_000,
        lockRunner: lock,
      });
      expect(recRes.retried).toBe(1);
      expect(readRetentionCohort(stOffline)?.revisit.state).toBe('confirmed');
      // 闭环 P0-3：26 小时前的 enroll:attempted 诊断已超 5m 总截止被自动丢弃，仅 1 分钟内的 revisit:attempted 正常冲洗！
      expect(diagSent).not.toContain('enroll:attempted');
      expect(diagSent).toContain('revisit:attempted');
      expect(await flushRetentionDiagnostics(stOffline, async () => true, { lockRunner: lock, nowMs: d1Ms + 60_000 })).toBe(0);
    });
  });

  describe('Gate B R3 全部 6 项 P0 与 3 项 P1 专项回归（逐项证据/按日分层/并发诊断/进程崩溃/调度唤醒/退出保留快照/小样本联动）', () => {
    it('P0-1 + P0-2 + P0-3 + P1-1 + P1-2：单条点击拒 WIN、首日未成熟 OBSERVING、50% 回访过期拒 WIN、3h 错位失败不误报、按日 400:0/0:400 判 AA_FAIL、SRM 联动抑制防 3781-3780=1', () => {
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      runtimeV2.experiments.home_baseline.phase = 'reconciling';
      const spec = {
        id: 'home_baseline',
        name: 'L1 自动留作对照',
        runId: 'r002',
        runType: 'confirmatory',
        experimentKey: 'home_baseline_ab_r002',
        metricMode: 'cohort_day_retention',
        t0Iso: '2026-12-26T00:00:00+08:00',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cohortScope: 'l1-r002',
        aaGatePassed: true,
        retentionWindowDays: 7,
        recruitWindowHours: 168,
        minDurationHours: 168,
        maxDurationHours: 360,
        cacheRetentionDays: 35,
        assignmentTtlHours: 672,
        earliestAssignmentAtIso: '2026-12-26T00:00:00+08:00',
        targetSamplePerArm: 3780,
        primary: { minimumBusinessLift: 0.01 },
        guardrails: CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline.map((id) => ({
          id,
          nonInferiorityMargin: 0.01,
          direction: id.includes('fail') || id.includes('disable') ? 'lower_is_better' : 'higher_is_better',
        })),
      };
      const tFrozen = Date.parse('2027-01-10T03:55:00+08:00');
      const enrollTs = Date.parse('2026-12-26T00:05:00+08:00');
      const revTs = Date.parse('2026-12-27T01:00:00+08:00');

      const baseEnrolls: Array<Record<string, unknown>> = [];
      const baseRevisits: Array<Record<string, unknown>> = [];
      const baseDiags: Array<Record<string, unknown>> = [];
      for (const arm of ['control', 'variant']) {
        for (let i = 0; i < 3780; i += 1) {
          baseEnrolls.push({ ts: enrollTs, props: { arm, experiment: spec.experimentKey, browser_group: 'chromium', cohort_day: '2026-12-26', cohort_hour: '00' } });
          baseDiags.push({ ts: enrollTs, props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' } });
        }
        const revN = arm === 'control' ? 189 : 300;
        for (let i = 0; i < revN; i += 1) {
          baseRevisits.push({ ts: revTs, props: { arm, experiment: spec.experimentKey, browser_group: 'chromium', cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home' } });
        }
      }

      // 1) P0-1：仅 1 条 A 臂 promo_click -> 其余 6 项绝不可 PASS，必须 DATA_INVALID / GATE_FAIL（绝非 WIN）
      const sparseRep = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: baseEnrolls,
          retention_revisit: baseRevisits,
          retention_guardrail: [
            { ts: enrollTs + 60_000, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', browser_group: 'chromium', guardrail_kind: 'promo_click', guardrail_window: '60m' } },
          ],
          retention_diag: baseDiags,
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(sparseRep.cohortRetention.verdict).toBe('DATA_INVALID');
      expect(sparseRep.decisionState).toBe('GATE_FAIL');
      expect(sparseRep.cohortRetention.guardrails.filter((g: { status: string }) => g.status === 'PASS').length).toBe(0);

      // 2) P0-1：招募首日（无 D8 成熟队列）+ 平衡入组 + 正常入组诊断 -> OBSERVING（不再误判 DATA_INVALID）
      const day0Cfg = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      const day0Rep = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: baseEnrolls, retention_revisit: [], retention_guardrail: [], retention_diag: baseDiags },
        { scheduledRunMs: Date.parse('2026-12-26T20:00:00+08:00'), runtimeConfig: day0Cfg },
      );
      expect(day0Rep.cohortRetention.verdict).toBe('OBSERVING');
      expect(day0Rep.decisionState).toBe('OBSERVING');

      // 3) P0-3：50% 回访过期（1000 尝试 / 500 过期）-> 必须 DATA_INVALID / GATE_FAIL（绝非 WIN）
      const all7Guardrails = ['promo_click', 'next_scan_fail', 'adjacent_task', 'adjacent_network_boost', 'adjacent_residential', 'adjacent_outbound', 'auto_disable'].flatMap((kind) => [
        ...Array.from({ length: kind === 'auto_disable' ? 0 : 30 }, () => ({
          ts: enrollTs + 60_000,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
        ...Array.from({ length: kind === 'auto_disable' ? 10 : 30 }, () => ({
          ts: enrollTs + 60_000,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
      ]);
      const revisitExpiredDiags = [
        ...baseDiags,
        ...Array.from({ length: 1000 }, () => ({
          ts: revTs,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
        })),
        ...Array.from({ length: 500 }, () => ({
          ts: revTs,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'expired_unknown' },
        })),
      ];
      const badRevisitDiagRep = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: baseEnrolls, retention_revisit: baseRevisits, retention_guardrail: all7Guardrails, retention_diag: revisitExpiredDiags },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(badRevisitDiagRep.cohortRetention.verdict).toBe('DATA_INVALID');
      expect(badRevisitDiagRep.decisionState).toBe('GATE_FAIL');

      // 4) P0-2：3h 窗口初 20 个 B 臂失败 + 窗口末才出现 200/臂新入组 -> 绝不错误归因触发实时事故！
      const wMs = Date.parse('2026-12-26T15:50:00+08:00');
      const misalignedRep = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: ['control', 'variant'].flatMap((arm) =>
            Array.from({ length: 200 }, () => ({
              ts: wMs - 10 * 60_000,
              props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', browser_group: 'chromium' },
            })),
          ),
          retention_revisit: [],
          retention_guardrail: Array.from({ length: 20 }, () => ({
            ts: wMs - 170 * 60_000,
            props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', browser_group: 'chromium', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' },
          })),
          retention_diag: [],
        },
        { reliableCutoffMs: wMs, runtimeConfig: day0Cfg },
      );
      expect(misalignedRep.realtimeSafety.triggered).toBe(false);

      // 5) P1-1：3780 成熟 + 1 未成熟（A 臂 3781 vs B 臂 3780）-> 公开报告联动抑制 SRM 与诊断计数，防止 3781-3780=1 还原！
      const immature1Enroll = {
        ts: Date.parse('2027-01-01T10:00:00+08:00'),
        props: { arm: 'control', experiment: spec.experimentKey, browser_group: 'chromium', cohort_day: '2027-01-01' },
      };
      const partialRep = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: [...baseEnrolls, immature1Enroll], retention_revisit: baseRevisits, retention_guardrail: all7Guardrails, retention_diag: baseDiags },
        { reliableCutoffMs: Date.parse('2027-01-05T03:50:00+08:00'), runtimeConfig: day0Cfg },
      );
      const pubPartial = buildSanitizedPublicReport({
        schemaVersion: SCHEMA_VERSION,
        demo: false,
        mode: 'incremental',
        runStatus: 'OK',
        scheduledWindowKey: '2027-01-05-0355',
        revision: 1,
        scheduledRunMs: Date.parse('2027-01-05T03:55:00+08:00'),
        actualRunMs: Date.parse('2027-01-05T03:55:00+08:00'),
        windows: computeWindows(Date.parse('2027-01-05T03:55:00+08:00'), Date.parse(spec.t0Iso), 5, 3),
        experiments: [partialRep],
      });
      expect(pubPartial.experiments[0].sample.cumulativeEnrolled.control).toBe('已抑制');
      expect(pubPartial.experiments[0].gate0.srm.controlN).toBe('已抑制');
      expect(pubPartial.experiments[0].gate0.srm.pValue).toBeNull();
      expect(pubPartial.experiments[0].gate0.diagnostics.controlAttempted).toBe('已抑制');

      // 6) P1-2：A/A 按日 400:0 (D0) + 0:400 (D1) 整体 400:400 -> 按日分层必判 AA_FAIL！
      const aaCfg = { ...makeValidActiveL1V2('aa', 'r001'), sourceSchemaVersion: 'v2' };
      aaCfg.experiments.home_baseline.phase = 'reconciling';
      const aaSpec = {
        ...spec,
        runType: 'aa_validation',
        runId: 'r001',
        experimentKey: 'home_baseline_aa_r001',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2026-12-28',
        recruitWindowHours: 72,
        minDurationHours: 72,
        assignmentTtlHours: 504,
      };
      const aaDaySkewEnrolls = [
        ...Array.from({ length: 400 }, () => ({ ts: Date.parse('2026-12-26T10:00:00+08:00'), props: { arm: 'control', experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '10', browser_group: 'chromium' } })),
        ...Array.from({ length: 400 }, () => ({ ts: Date.parse('2026-12-27T10:00:00+08:00'), props: { arm: 'variant', experiment: aaSpec.experimentKey, cohort_day: '2026-12-27', cohort_hour: '10', browser_group: 'chromium' } })),
      ];
      const aaDaySkewRevisits = [
        ...Array.from({ length: 20 }, () => ({ ts: Date.parse('2026-12-27T10:00:00+08:00'), props: { arm: 'control', experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' } })),
        ...Array.from({ length: 20 }, () => ({ ts: Date.parse('2026-12-28T10:00:00+08:00'), props: { arm: 'variant', experiment: aaSpec.experimentKey, cohort_day: '2026-12-27', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' } })),
      ];
      const aaDaySkewGuardrails = ['promo_click', 'next_scan_fail', 'adjacent_task', 'adjacent_network_boost', 'adjacent_residential', 'adjacent_outbound'].flatMap((kind) => [
        ...Array.from({ length: 10 }, () => ({ ts: Date.parse('2026-12-26T10:05:00+08:00'), props: { arm: 'control', experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '10', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' } })),
        ...Array.from({ length: 10 }, () => ({ ts: Date.parse('2026-12-27T10:05:00+08:00'), props: { arm: 'variant', experiment: aaSpec.experimentKey, cohort_day: '2026-12-27', cohort_hour: '10', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' } })),
      ]);
      const aaDaySkewDiags = [
        ...Array.from({ length: 400 }, () => ({ ts: Date.parse('2026-12-26T10:00:00+08:00'), props: { arm: 'control', experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' } })),
        ...Array.from({ length: 400 }, () => ({ ts: Date.parse('2026-12-27T10:00:00+08:00'), props: { arm: 'variant', experiment: aaSpec.experimentKey, cohort_day: '2026-12-27', event_type: 'enroll', outcome: 'attempted' } })),
        ...Array.from({ length: 20 }, () => ({ ts: Date.parse('2026-12-27T10:00:00+08:00'), props: { arm: 'control', experiment: aaSpec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' } })),
        ...Array.from({ length: 20 }, () => ({ ts: Date.parse('2026-12-28T10:00:00+08:00'), props: { arm: 'variant', experiment: aaSpec.experimentKey, cohort_day: '2026-12-27', event_type: 'revisit', outcome: 'attempted' } })),
        ...aaDaySkewGuardrails.map((g) => ({
          ts: g.ts,
          props: { arm: g.props.arm, experiment: aaSpec.experimentKey, cohort_day: g.props.cohort_day, event_type: 'guardrail', outcome: 'attempted', guardrail_kind: g.props.guardrail_kind, guardrail_window: g.props.guardrail_window },
        })),
      ];
      const aaSkewRep = evaluateCohortRetentionForReport(
        aaSpec,
        { retention_enroll: aaDaySkewEnrolls, retention_revisit: aaDaySkewRevisits, retention_guardrail: aaDaySkewGuardrails, retention_diag: aaDaySkewDiags },
        { scheduledRunMs: tFrozen, runtimeConfig: aaCfg },
      );
      expect(aaSkewRep.cohortRetention.stratumChecks.anyAnomaly).toBe(true);
      expect(aaSkewRep.cohortRetention.verdict).toBe('AA_FAIL');

      // 7) P1-2：预注册日期/小时/T0 错位拒检
      expect(validatePreRegistration({ ...spec, recruitWindowHours: 72 }).valid).toBe(false);
      expect(validatePreRegistration({ ...spec, t0Iso: '2026-12-25T00:00:00+08:00' }).valid).toBe(false);
    });

    it('P0-4：真实子进程崩溃（上游已写、本机确认前 process.exit(77)）后 +5s / +16s / +20s 重试均 uncertain 且上游写入严格=1', { timeout: 30_000 }, () => {
      const dir = makeTempCache();
      const countFile = path.join(dir, 'upstream-writes.txt');
      const helperScript = path.join(dir, 'crash-worker.mjs');
      fs.writeFileSync(
        helperScript,
        `import fs from 'node:fs';
import { executeIdempotentRelay } from '${path.resolve(process.cwd(), 'src/lib/analytics/idempotency.ts')}';
const [dir, countFile, delayStr] = process.argv.slice(2);
const baseTime = Date.parse('2026-12-26T10:00:00Z');
const delay = Number(delayStr);
const res = await executeIdempotentRelay('crash_test_key_0001', async () => {
  fs.appendFileSync(countFile, '1\\n');
  if (delay === 0) process.exit(77);
  return { confirmed: true };
}, baseTime + delay, { dir });
console.log(JSON.stringify(res));
`,
      );
      const r0 = spawnSync(process.execPath, ['--import', 'tsx', helperScript, dir, countFile, '0'], { encoding: 'utf8' });
      expect(r0.status).toBe(77);
      for (const delay of ['5000', '16000', '20000']) {
        const rx = spawnSync(process.execPath, ['--import', 'tsx', helperScript, dir, countFile, delay], { encoding: 'utf8' });
        expect(rx.status).toBe(0);
        const parsed = JSON.parse(rx.stdout.trim());
        expect(parsed.status).toBe('uncertain');
        expect(parsed.deduplicated).toBe(true);
      }
      const writes = fs.readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean);
      expect(writes.length).toBe(1);
    });

    it('P0-2 + P0-3 + P0-5 + P0-6 + P1-3：统一轮次 ID 封账、并发诊断防双发、退出统计保留本地快照、调度器空闲唤醒与重启', async () => {
      const spec = makeValidActiveL1V2('ab', 'r002').experiments.home_baseline;
      const t0 = Date.parse('2026-12-26T11:00:00+08:00');
      const lock = makeSerializedLockRunner();
      const snap = { ...makeSnapshotEntry('2026-12-26T11:00:00+08:00'), id: 'scan_1798167615000_e57so2' };
      const st = new MemoryStorage();

      await enrollL1Cohort({
        spec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: st },
        snapshotEntry: snap,
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });

      // 1) P0-2：启动/成功使用同一 home:<startedMs> 轮次 ID 成功封账，后续失败不再误发 next_scan_fail
      const rStart = t0 + 10_000;
      const roundId = `home:${rStart}`;
      expect(await registerFirstPostEnrollSelfStart({ spec, roundId, startedAtMs: rStart, storage: st, lockRunner: lock })).toBe(true);
      expect(
        await recordFirstPostEnrollSelfOutcome({
          spec,
          outcome: 'succeeded',
          roundId,
          startedAtMs: rStart,
          nowMs: rStart + 5000,
          optedOut: false,
          storage: st,
          sender: async () => ({ confirmed: true }),
          lockRunner: lock,
        }),
      ).toBe(true);
      expect(readRetentionCohort(st)?.firstPostEnrollSelfRound).toBe('succeeded');
      expect(
        await recordFirstPostEnrollSelfOutcome({
          spec,
          outcome: 'failed',
          roundId: `home:${rStart + 20_000}`,
          startedAtMs: rStart + 20_000,
          nowMs: rStart + 25_000,
          optedOut: false,
          storage: st,
          sender: async () => ({ confirmed: true }),
          lockRunner: lock,
        }),
      ).toBe(false);

      // 2) P0-3：并发 flushRetentionDiagnostics 对同一待发诊断只发送 1 次（锁内领取 inFlightUntilMs）
      const sentOutcomes: string[] = [];
      const slowDiagSender = async (p: { outcome: string }) => {
        sentOutcomes.push(p.outcome);
        await new Promise((r) => setTimeout(r, 10));
        return true;
      };
      await Promise.all([
        flushRetentionDiagnostics(st, slowDiagSender, { lockRunner: lock, nowMs: t0 + 1000 }),
        flushRetentionDiagnostics(st, slowDiagSender, { lockRunner: lock, nowMs: t0 + 1000 }),
      ]);
      expect(sentOutcomes).toEqual(['attempted']);

      // 3) P0-6：?aoff=1 退出统计必须保留用户可控的本地自动对照快照（ipqc:auto-baseline:v1），仅清匿名队列与待发诊断！
      expect(st.getItem(AUTO_BASELINE_STORAGE_KEY)).not.toBeNull();
      handleOptOutForRetention(st);
      expect(st.getItem(AUTO_BASELINE_STORAGE_KEY)).not.toBeNull();
      expect(readRetentionCohort(st)).toBeNull();

      // 4) P0-5：调度器空闲后新增 pending 可唤醒排程，stop 后可重启
      const origWindow = (globalThis as { window?: unknown }).window;
      const origSetTimeout = globalThis.setTimeout;
      const scheduledTimers: Array<() => void> = [];
      try {
        (globalThis as { window?: unknown }).window = {
          addEventListener() {},
          removeEventListener() {},
          localStorage: st,
        };
        (globalThis as unknown as { setTimeout: unknown }).setTimeout = (fn: () => void) => {
          scheduledTimers.push(fn);
          return { unref() {} };
        };
        const stSched = new MemoryStorage();
        startRetentionPendingScheduler({
          storage: stSched,
          getLatestSpec: () => spec,
          isCurrentlyOptedOut: () => false,
          sender: async () => ({ confirmed: false }),
          lockRunner: lock,
        });
        expect(isRetentionPendingSchedulerActive()).toBe(true);
        expect(scheduledTimers.length).toBe(1);
        scheduledTimers.shift()!();
        await new Promise((r) => origSetTimeout(r, 10));
        expect(scheduledTimers.length).toBe(0);
        await enrollL1Cohort({
          spec,
          eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stSched },
          snapshotEntry: snap,
          sender: async () => ({ confirmed: false }),
          nowMs: t0,
          randomFn: () => 0.8,
          lockRunner: lock,
        });
        wakeRetentionPendingScheduler();
        expect(scheduledTimers.length).toBeGreaterThanOrEqual(1);
        stopRetentionPendingScheduler();
        expect(isRetentionPendingSchedulerActive()).toBe(false);
        scheduledTimers.length = 0;
        startRetentionPendingScheduler({
          storage: stSched,
          getLatestSpec: () => spec,
          isCurrentlyOptedOut: () => false,
          sender: async () => ({ confirmed: false }),
          lockRunner: lock,
        });
        expect(isRetentionPendingSchedulerActive()).toBe(true);
        expect(scheduledTimers.length).toBe(1);
        stopRetentionPendingScheduler();
      } finally {
        globalThis.setTimeout = origSetTimeout;
        (globalThis as { window?: unknown }).window = origWindow;
      }

      // 5) P1-3：resolveComparisonReference 统一优先不同出口回退
      const cur = makeSnapshotEntry('2026-12-27T12:00:00+08:00');
      const sameIp = { ...makeSnapshotEntry('2026-12-27T11:00:00+08:00'), id: 'same', ip: cur.ip };
      const diffIp = { ...makeSnapshotEntry('2026-12-27T10:00:00+08:00'), id: 'diff', ip: '198.51.100.7' };
      const resolved = resolveComparisonReference({
        current: cur,
        effectiveBaseline: { kind: 'none', entry: null },
        historyList: [sameIp, diffIp],
      });
      expect(resolved.kind).toBe('history');
      expect(resolved.entry?.id).toBe('diff');
    });
  });

  describe('Gate B R4 全部 4 项 P0 与 P1 专项回归（真实 Pivot 1..7、同日双队列小时桶防串窗、护栏过期诊断、5m 诊断总截止、零尝试有过期、残缺 v2 与损坏配置隔离）', () => {
    it('P0-1：normalizePivotRow -> sanitizeEventForCache 完整保留 complete_day_delta 1..7 与 cohort_hour 00..23，拒绝 0/8/小数；非空 Pivot 真实 CLI 磁盘桶与成熟分子全通', { timeout: 30_000 }, () => {
      const hmacKey = Buffer.alloc(32, 7);
      for (let d = 1; d <= 7; d += 1) {
        const pivoted = normalizePivotRow({
          eventId: `ev-${d}`,
          sessionId: 'sess-1',
          eventName: 'retention_revisit',
          urlPath: '/',
          ts: Date.parse('2026-12-27T01:00:00+08:00'),
          propertyKeys: [
            'experiment',
            'arm',
            'cohort_day',
            'day_bucket',
            'complete_day_delta',
            'revisit_surface',
            'browser_group',
          ],
          propertyValues: [
            'home_baseline_ab_r002',
            'variant',
            '2026-12-26',
            d === 1 ? 'd1' : d <= 3 ? 'd2_3' : 'd4_7',
            String(d),
            'home',
            'chromium',
          ],
        });
        expect(typeof (pivoted.props as Record<string, unknown>).complete_day_delta).toBe('number');
        const cleaned = sanitizeEventForCache(pivoted, hmacKey, 'site-1', 'l1-r002');
        expect(cleaned.props.complete_day_delta).toBe(String(d));
      }
      // 非法值 0 / 8 / 1.5 仍严格脱敏为 [redacted]
      for (const bad of ['0', '8', '1.5', 'abc']) {
        const cleanedBad = sanitizeEventForCache(
          { eventName: 'retention_revisit', sessionKey: 's', ts: Date.parse('2026-12-27T01:00:00+08:00'), urlPath: '/', props: { complete_day_delta: bad } },
          hmacKey,
          'site-1',
          'l1-r002',
        );
        expect(cleanedBad.props.complete_day_delta).toBe('[redacted]');
      }
      // cohort_hour 兼容 Pivot 转出的数字 9 与字符串 '09'
      const cleanedHour = sanitizeEventForCache(
        { eventName: 'retention_enroll', sessionKey: 's', ts: Date.parse('2026-12-26T09:05:00+08:00'), urlPath: '/', props: { cohort_hour: 9 } },
        hmacKey,
        'site-1',
        'l1-r002',
      );
      expect(cleanedHour.props.cohort_hour).toBe('09');

      // 真实非空 Pivot 增量 CLI：mock fetch 返回标准 Umami event-data/events Pivot 行，校验磁盘桶与成熟分子！
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      runtimeV2.experiments.home_baseline.phase = 'reconciling';
      const spec = {
        id: 'home_baseline',
        name: 'L1 自动留作对照',
        runId: 'r002',
        runType: 'confirmatory',
        experimentKey: 'home_baseline_ab_r002',
        metricMode: 'cohort_day_retention',
        t0Iso: '2026-12-26T00:00:00+08:00',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cohortScope: 'l1-pivot-test',
        aaGatePassed: true,
        retentionWindowDays: 7,
        recruitWindowHours: 168,
        minDurationHours: 168,
        maxDurationHours: 360,
        cacheRetentionDays: 35,
        assignmentTtlHours: 672,
        earliestAssignmentAtIso: '2026-12-26T00:00:00+08:00',
        targetSamplePerArm: 3780,
        primary: { minimumBusinessLift: 0.01 },
        guardrails: CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline.map((id) => ({
          id,
          nonInferiorityMargin: 0.01,
          direction: id.includes('fail') || id.includes('disable') ? 'lower_is_better' : 'higher_is_better',
        })),
      };
      const cliDir = makeTempCache();
      const homeDir = path.join(cliDir, 'home');
      const reportsDir = path.join(cliDir, 'reports');
      const registryPath = path.join(cliDir, 'registry.json');
      const runtimePath = path.join(cliDir, 'runtime.json');
      const mockPivotPath = path.join(cliDir, 'mock-pivot.cjs');
      fs.mkdirSync(homeDir, { recursive: true });
      fs.writeFileSync(registryPath, JSON.stringify({ experiments: [spec], snapshots: [] }));
      fs.writeFileSync(runtimePath, JSON.stringify(runtimeV2));
      fs.writeFileSync(
        mockPivotPath,
        `Date.now = () => Date.parse('2026-12-27T04:00:00+08:00');
        const allRows = [];
        const enrollAt = Date.parse('2026-12-26T00:10:00+08:00');
        const revAt = Date.parse('2026-12-27T01:10:00+08:00');
        for (const [idx, arm] of ['control', 'variant'].entries()) {
          for (let k = 0; k < 5; k += 1) {
            const t = enrollAt + idx * 1000 + k;
            allRows.push({
              eventId: 'en-' + arm + '-' + k,
              sessionId: 's-' + arm + '-' + k,
              eventName: 'retention_enroll',
              urlPath: '/',
              ts: t,
              createdAt: new Date(t).toISOString(),
              propertyKeys: ['experiment', 'arm', 'cohort_day', 'cohort_hour', 'browser_group'],
              propertyValues: ['home_baseline_ab_r002', arm, '2026-12-26', '00', 'chromium'],
            });
          }
        }
        for (let k = 0; k < 5; k += 1) {
          const t = revAt + k;
          allRows.push({
            eventId: 'rv-v-' + k,
            sessionId: 's-v-' + k,
            eventName: 'retention_revisit',
            urlPath: '/',
            ts: t,
            createdAt: new Date(t).toISOString(),
            propertyKeys: ['experiment', 'arm', 'cohort_day', 'day_bucket', 'complete_day_delta', 'revisit_surface', 'browser_group'],
            propertyValues: ['home_baseline_ab_r002', 'variant', '2026-12-26', 'd1', '1', 'home', 'chromium'],
          });
        }
        globalThis.fetch = async (url) => {
          const u = new URL(String(url));
          const p = u.searchParams;
          const ev = p.get('eventName') || (p.get('event') ? p.get('event').slice(3) : '');
          const startAt = Number(p.get('startAt') || 0);
          const endAt = Number(p.get('endAt') || 0);
          const data = allRows.filter((r) => r.eventName === ev && r.ts >= startAt && r.ts <= endAt);
          return Response.json({ page: 1, count: data.length, data, isCapped: false, visits: { value: 20 }, visitors: { value: 20 }, pageviews: { value: 40 } });
        };`,
      );
      const pivotCli = spawnSync(
        'node',
        [
          '-r',
          mockPivotPath,
          'scripts/ab-report.mjs',
          '--mode',
          'incremental',
          '--window-end',
          '2026-12-27T03:55:00+08:00',
          '--revise',
          '--auto-backfill',
          '--write',
          '--runtime-config',
          runtimePath,
        ],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: homeDir,
            UMAMI_API_TOKEN: 'dummy-offline-token',
            IPQC_AB_REGISTRY_PATH: registryPath,
            IPQC_AB_REPORTS_DIR: reportsDir,
          },
        },
      );
      expect(pivotCli.status).toBe(0);
      const enrollBucketDir = path.join(homeDir, '.cache', 'ipqc-ab', 'buckets', 'l1-pivot-test', 'retention_enroll');
      const revBucketDir = path.join(homeDir, '.cache', 'ipqc-ab', 'buckets', 'l1-pivot-test', 'retention_revisit');
      const allCachedEnrolls = fs
        .readdirSync(enrollBucketDir)
        .filter((f) => f.endsWith('.json'))
        .flatMap((f) => JSON.parse(fs.readFileSync(path.join(enrollBucketDir, f), 'utf8')).events ?? []);
      const allCachedRevs = fs
        .readdirSync(revBucketDir)
        .filter((f) => f.endsWith('.json'))
        .flatMap((f) => JSON.parse(fs.readFileSync(path.join(revBucketDir, f), 'utf8')).events ?? []);
      expect(allCachedEnrolls.length).toBe(10);
      expect(allCachedEnrolls.every((e: { props: { cohort_hour: string } }) => e.props.cohort_hour === '00')).toBe(true);
      expect(allCachedRevs.length).toBe(5);
      expect(allCachedRevs.every((e: { props: { complete_day_delta: string } }) => e.props.complete_day_delta === '1')).toBe(true);
      // 用磁盘真实缓存桶送入 D8 成熟统计，核验分子准确计 5、零 [redacted] 拒收！
      const maturedFromDisk = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: allCachedEnrolls, retention_revisit: allCachedRevs, retention_guardrail: [], retention_diag: [] },
        { reliableCutoffMs: Date.parse('2027-01-03T03:50:00+08:00'), runtimeConfig: runtimeV2 },
      );
      expect(maturedFromDisk.cohortRetention.rejectedEvents.redactedProp).toBe(0);
      expect(maturedFromDisk.cohortRetention.matureTotals.variantRevisit).toBe(5);
    });

    it('P0-2 + P0-3 + P0-4 + P1-2：同日早晚双队列小时桶防串窗、护栏过期记诊断、诊断 5m 总截止不跨 11m 双写、零尝试有过期/缺覆盖/全局开关/残缺 v2/截断 JSON 全拦截', async () => {
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      runtimeV2.experiments.home_baseline.phase = 'reconciling';
      const spec = {
        id: 'home_baseline',
        name: 'L1 自动留作对照',
        runId: 'r002',
        runType: 'confirmatory',
        experimentKey: 'home_baseline_ab_r002',
        metricMode: 'cohort_day_retention',
        t0Iso: '2026-12-26T00:00:00+08:00',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cohortScope: 'l1-r002',
        aaGatePassed: true,
        retentionWindowDays: 7,
        recruitWindowHours: 168,
        minDurationHours: 168,
        maxDurationHours: 360,
        cacheRetentionDays: 35,
        assignmentTtlHours: 672,
        earliestAssignmentAtIso: '2026-12-26T00:00:00+08:00',
        targetSamplePerArm: 3780,
        primary: { minimumBusinessLift: 0.01 },
        guardrails: CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline.map((id) => ({
          id,
          nonInferiorityMargin: 0.01,
          direction: id.includes('fail') || id.includes('disable') ? 'lower_is_better' : 'higher_is_better',
        })),
      };

      // 1) P0-2：同日双队列跨窗反例（09:00 早批 200/臂 0 失败；11:30 晚批 40/臂，11:40 B 臂 20 失败）
      const W12 = Date.parse('2026-12-26T12:00:00+08:00');
      const W15 = Date.parse('2026-12-26T15:00:00+08:00');
      const H = 3_600_000;
      const M = 60_000;
      const liveTwoBatches = {
        retention_enroll: [
          ...['control', 'variant'].flatMap((arm) =>
            Array.from({ length: 200 }, () => ({
              ts: W12 - 3 * H, // 09:00
              props: { experiment: spec.experimentKey, arm, cohort_day: '2026-12-26', cohort_hour: '09', browser_group: 'chromium' },
            })),
          ),
          ...['control', 'variant'].flatMap((arm) =>
            Array.from({ length: 40 }, () => ({
              ts: W12 - 30 * M, // 11:30
              props: { experiment: spec.experimentKey, arm, cohort_day: '2026-12-26', cohort_hour: '11', browser_group: 'chromium' },
            })),
          ),
        ],
        retention_guardrail: Array.from({ length: 20 }, () => ({
          ts: W12 - 20 * M, // 11:40，冻结 cohort_hour='11' 归属晚批
          props: { experiment: spec.experimentKey, arm: 'variant', cohort_day: '2026-12-26', cohort_hour: '11', browser_group: 'chromium', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' },
        })),
      };
      const m12 = buildRealtimeSafetyMetricsFromEvents(spec, liveTwoBatches, W12);
      expect(m12?.scanError).toEqual({ controlHits: 0, controlTotal: 200, variantHits: 0, variantTotal: 200 });
      expect(evaluateRealtimeSafetyIncident(m12).triggered).toBe(false);
      const m15 = buildRealtimeSafetyMetricsFromEvents(spec, liveTwoBatches, W15);
      expect(m15?.scanError).toEqual({ controlHits: 0, controlTotal: 40, variantHits: 20, variantTotal: 40 });
      expect(evaluateRealtimeSafetyIncident(m15).triggered).toBe(false);

      // 2) P0-3：护栏后台超时 301s 后必记录 ['guardrail', 'expired_unknown']；诊断超 5m 总截止永不跨 11m 双写！
      const st = new MemoryStorage();
      const lock = makeSerializedLockRunner();
      const t0 = Date.parse('2026-12-26T11:00:00+08:00');
      const hbSpec = runtimeV2.experiments.home_baseline;
      const recSpec = { ...hbSpec, phase: 'recruiting' as const };
      await enrollL1Cohort({
        spec: recSpec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: st },
        snapshotEntry: makeSnapshotEntry('2026-12-26T11:00:00+08:00'),
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      await recordL1GuardrailEvent({
        spec: recSpec,
        kind: 'adjacent_task',
        nowMs: t0 + 5000,
        optedOut: false,
        storage: st,
        sender: async () => ({ confirmed: false }),
        lockRunner: lock,
      });
      await reconcilePendingRetentionTasks({
        storage: st,
        getLatestSpec: () => recSpec,
        isCurrentlyOptedOut: () => false,
        sender: async () => ({ confirmed: true }),
        nowMs: t0 + 306_000,
        lockRunner: lock,
      });
      const flushedPairs: Array<[string, string]> = [];
      await flushRetentionDiagnostics(
        st,
        async (p) => {
          flushedPairs.push([p.event_type, p.outcome]);
          return true;
        },
        { nowMs: t0 + 307_000, lockRunner: lock },
      );
      expect(flushedPairs).toContainEqual(['guardrail', 'expired_unknown']);

      // 诊断 5m 总截止测试（模拟 0ms / 30s / 11min，第 11 分钟绝不再次转发上游！）
      const stTtl = new MemoryStorage();
      const diagIdemDir = makeTempCache();
      await enrollL1Cohort({
        spec: recSpec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stTtl },
        snapshotEntry: makeSnapshotEntry('2026-12-26T11:00:00+08:00'),
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      let upstreamDiagWrites = 0;
      for (const delta of [0, 30_000, 660_000]) {
        await flushRetentionDiagnostics(
          stTtl,
          async (_payload, key) => {
            await executeIdempotentRelay(
              key,
              async () => {
                upstreamDiagWrites += 1;
                return { confirmed: true };
              },
              t0 + delta,
              { dir: diagIdemDir },
            );
            return false; // 模拟客户端丢失确认回执
          },
          { nowMs: t0 + delta, lockRunner: lock },
        );
      }
      expect(upstreamDiagWrites).toBe(1);

      // 3) P0-3 + P0-4 + P1-2：零尝试有过期、1 条入组诊断、全局健康开关、残缺 v2（70/30 且缺两项）、分类诊断摘要
      const tFrozen = Date.parse('2027-01-10T03:55:00+08:00');
      const enTs = Date.parse('2026-12-26T00:05:00+08:00');
      const rvTs = Date.parse('2026-12-27T01:00:00+08:00');
      const enrolls = ['control', 'variant'].flatMap((arm) =>
        Array.from({ length: 3780 }, () => ({ ts: enTs, props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium' } })),
      );
      const revisits = [
        ...Array.from({ length: 189 }, () => ({ ts: rvTs, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' } })),
        ...Array.from({ length: 300 }, () => ({ ts: rvTs, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' } })),
      ];
      const all7 = ['promo_click', 'next_scan_fail', 'adjacent_task', 'adjacent_network_boost', 'adjacent_residential', 'adjacent_outbound', 'auto_disable'].flatMap((kind) => [
        ...Array.from({ length: kind === 'auto_disable' ? 0 : 10 }, () => ({ ts: enTs + 60_000, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' } })),
        ...Array.from({ length: 10 }, () => ({ ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' } })),
      ]);
      const baseDiags = [
        ...['control', 'variant'].flatMap((arm) => Array.from({ length: 3780 }, () => ({ ts: enTs, props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' } }))),
        ...Array.from({ length: 60 }, () => ({ ts: enTs + 60_000, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted' } })),
        ...Array.from({ length: 70 }, () => ({ ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted' } })),
      ];

      // 3a) 仅 500 条回访过期、0 条回访尝试 -> 必判 DATA_INVALID，且公共报告分类摘要标 revisit=OUT_OF_BOUNDS
      const onlyExp = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: revisits,
          retention_guardrail: all7,
          retention_diag: [
            ...baseDiags,
            ...Array.from({ length: 500 }, () => ({ ts: rvTs, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'expired_unknown' } })),
          ],
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(onlyExp.cohortRetention.verdict).toBe('DATA_INVALID');
      const onlyExpPub = buildSanitizedPublicReport({
        schemaVersion: SCHEMA_VERSION,
        demo: false,
        mode: 'incremental',
        runStatus: 'GATE_FAIL',
        scheduledWindowKey: '2027-01-10-0355',
        revision: 1,
        scheduledRunMs: tFrozen,
        actualRunMs: tFrozen,
        windows: computeWindows(tFrozen, Date.parse(spec.t0Iso), 5, 3),
        experiments: [onlyExp],
      });
      expect(onlyExpPub.experiments[0].gate0.diagnostics.byEventType.revisit.status).toBe('OUT_OF_BOUNDS');

      // 3b) 全局开关 guardrailCollectionHealthy:true 已被删除，0 护栏命中不可放行
      const noGlobalBypass = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: revisits,
          retention_guardrail: [],
          retention_diag: [
            ...baseDiags,
            ...Array.from({ length: 189 }, () => ({ ts: rvTs, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' } })),
            ...Array.from({ length: 300 }, () => ({ ts: rvTs, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' } })),
          ],
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2, guardrailCollectionHealthy: true },
      );
      expect(noGlobalBypass.cohortRetention.verdict).toBe('DATA_INVALID');

      // 3c) 残缺 v2（仅两项且 70/30）被 assertNativeV2ConfigForManagement 拒绝
      expect(() =>
        assertNativeV2ConfigForManagement(
          {
            sourceSchemaVersion: 'v2',
            version: 12,
            updatedAt: '2026-12-26T00:00:00Z',
            experiments: {
              ipsteady_promo: runtimeV2.experiments.ipsteady_promo,
              home_baseline: { ...runtimeV2.experiments.home_baseline, variantRatio: 0.7 },
            },
          },
          { expectedExperimentKey: spec.experimentKey },
        ),
      ).toThrow();

      // 4) P0-4：截断/损坏的 --runtime-config 文件不阻断独立安全通道（CLI 退出 0 输出 GATE_FAIL + 安全状态）
      const badCfgDir = makeTempCache();
      const badHome = path.join(badCfgDir, 'home');
      const badReg = path.join(badCfgDir, 'reg.json');
      const badRt = path.join(badCfgDir, 'truncated.json');
      const badMock = path.join(badCfgDir, 'mock.cjs');
      fs.mkdirSync(badHome, { recursive: true });
      fs.writeFileSync(badReg, JSON.stringify({ experiments: [spec], snapshots: [] }));
      fs.writeFileSync(badRt, '{"sourceSchemaVersion":"v2",'); // 截断损坏 JSON
      fs.writeFileSync(
        badMock,
        'globalThis.fetch = async () => Response.json({ page: 1, count: 0, data: [], isCapped: false, visits: { value: 0 }, visitors: { value: 0 }, pageviews: { value: 0 } });',
      );
      const badCli = spawnSync(
        'node',
        ['-r', badMock, 'scripts/ab-report.mjs', '--mode', 'incremental', '--window-end', '2026-12-26T03:55:00+08:00', '--revise', '--runtime-config', badRt],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          env: { ...process.env, HOME: badHome, UMAMI_API_TOKEN: 'dummy-offline-token', IPQC_AB_REGISTRY_PATH: badReg },
        },
      );
      expect(badCli.status).toBe(0);
      expect(badCli.stdout).toContain('独立 3h 实时事故安全通道');
      expect(badCli.stdout).toContain('GATE_FAIL');

      // 5) P0-4 / P1-3：真实零命中护栏的逐项逐臂采集健康证明（无证明拒判、跨批/损坏失败闭环且不中断安全通道、合法证明放行零报错正常护栏）
      const zeroFail5Guardrails = ['promo_click', 'adjacent_task', 'adjacent_network_boost', 'adjacent_residential', 'adjacent_outbound'].flatMap((kind) => [
        ...Array.from({ length: 10 }, () => ({ ts: enTs + 60_000, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' } })),
        ...Array.from({ length: 10 }, () => ({ ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' } })),
      ]);
      const fullDiags = [
        ...['control', 'variant'].flatMap((arm) => Array.from({ length: 3780 }, () => ({ ts: enTs, props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' } }))),
        ...Array.from({ length: 189 }, () => ({ ts: rvTs, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' } })),
        ...Array.from({ length: 300 }, () => ({ ts: rvTs, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' } })),
        ...zeroFail5Guardrails.map((g) => ({
          ts: g.ts,
          props: {
            arm: g.props.arm,
            experiment: spec.experimentKey,
            cohort_day: '2026-12-26',
            event_type: 'guardrail',
            outcome: 'attempted',
            guardrail_kind: g.props.guardrail_kind,
            guardrail_window: g.props.guardrail_window,
          },
        })),
      ];

      // 5a) 零报错且无证明 -> l1_next_scan_fail_60m / l1_auto_disable_60m 报 MISSING_TELEMETRY -> DATA_INVALID
      const noProofRes = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: enrolls, retention_revisit: revisits, retention_guardrail: zeroFail5Guardrails, retention_diag: fullDiags },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(noProofRes.cohortRetention.verdict).toBe('DATA_INVALID');
      expect(noProofRes.guardrails.find((g: { id: string }) => g.id === 'l1_next_scan_fail_60m')?.status).toBe('MISSING_TELEMETRY');
      expect(noProofRes.guardrails.find((g: { id: string }) => g.id === 'l1_auto_disable_60m')?.status).toBe('MISSING_TELEMETRY');

      // 5b) 跨批次证明文件被严格拒绝
      const rawProof = {
        experimentKey: spec.experimentKey,
        runId: spec.runId,
        guardrails: {
          l1_next_scan_fail_60m: {
            control: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'canary-control-next-scan-fail-200' },
            variant: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'canary-variant-next-scan-fail-200' },
          },
          l1_auto_disable_60m: {
            variant: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'canary-variant-auto-disable-200' },
          },
        },
      };
      expect(() =>
        validateGuardrailHealthProof({ ...rawProof, runId: 'r999' }, { expectedExperimentKey: spec.experimentKey, expectedRunId: spec.runId }),
      ).toThrow();

      // 5c) 合法逐项逐臂结构化采集证明在裁决边界自动校验并放行正常零失败护栏（严禁裸布尔值，且保持 canShip: false）
      const withProofRes = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: enrolls, retention_revisit: revisits, retention_guardrail: zeroFail5Guardrails, retention_diag: fullDiags },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2, guardrailHealthProof: rawProof },
      );
      expect(withProofRes.cohortRetention.verdict).toBe('WIN');
      expect(withProofRes.decisionState).toBe('READY_FOR_MANUAL_REVIEW');
      expect(withProofRes.canShip).toBe(false);
      expect(withProofRes.guardrails.find((g: { id: string }) => g.id === 'l1_next_scan_fail_60m')?.status).toBe('PASS');
      expect(withProofRes.guardrails.find((g: { id: string }) => g.id === 'l1_auto_disable_60m')?.status).toBe('PASS');

      // 5d) 真实 CLI 传入损坏 --guardrail-health-proof JSON 不阻断 3h 安全通道
      const badProofPath = path.join(badCfgDir, 'bad-proof.json');
      const goodRtPath = path.join(badCfgDir, 'good-v2.json');
      fs.writeFileSync(badProofPath, '{broken');
      fs.writeFileSync(goodRtPath, JSON.stringify(runtimeV2));
      const badProofCli = spawnSync(
        'node',
        [
          '-r',
          badMock,
          'scripts/ab-report.mjs',
          '--mode',
          'incremental',
          '--window-end',
          '2026-12-26T03:55:00+08:00',
          '--revise',
          '--runtime-config',
          goodRtPath,
          '--guardrail-health-proof',
          badProofPath,
        ],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          env: { ...process.env, HOME: badHome, UMAMI_API_TOKEN: 'dummy-offline-token', IPQC_AB_REGISTRY_PATH: badReg },
        },
      );
      expect(badProofCli.status).toBe(0);
      expect(badProofCli.stdout).toContain('独立 3h 实时事故安全通道');
    });
  });

  describe('Gate B R5 全部 4 项 P0 与 2 项 P1 专项回归（脱敏禁反转 HARM->WIN、单臂静默回访与护栏诊断隔离、批量诊断挂起跨截止、曝光双顺序、完整 v2 Schema 与真 CLI 三档案证明）', () => {
    it('R5 P0-1 + P0-2 + P1-1 + P1-2：同组 300 失败合法 HARM vs 脱敏 DATA_INVALID（且不可被证明豁免）、单臂零回访/无基线 AA 禁放行、promo_view/24h 禁稀释 60m 护栏、残缺 v2 与 TTL 错配拒判、裸布尔证明拒判 + 真 CLI 有效/跨批/过期三档案与成对脱敏回归', { timeout: 30_000 }, () => {
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      runtimeV2.experiments.home_baseline.phase = 'reconciling';
      const spec = {
        id: 'home_baseline',
        name: 'L1 自动留作对照',
        runId: 'r002',
        runType: 'confirmatory',
        experimentKey: 'home_baseline_ab_r002',
        metricMode: 'cohort_day_retention',
        t0Iso: '2026-12-26T00:00:00+08:00',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cohortScope: 'l1-r5-cli',
        aaGatePassed: true,
        retentionWindowDays: 7,
        recruitWindowHours: 168,
        minDurationHours: 168,
        maxDurationHours: 360,
        cacheRetentionDays: 35,
        assignmentTtlHours: 672,
        earliestAssignmentAtIso: '2026-12-26T00:00:00+08:00',
        targetSamplePerArm: 3780,
        primary: { minimumBusinessLift: 0.01 },
        guardrails: CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline.map((id) => ({
          id,
          nonInferiorityMargin: 0.01,
          direction: id.includes('fail') || id.includes('disable') ? 'lower_is_better' : 'higher_is_better',
        })),
      };

      const tFrozen = Date.parse('2027-01-10T03:55:00+08:00');
      const enTs = Date.parse('2026-12-26T00:05:00+08:00');
      const rvTs = Date.parse('2026-12-27T01:00:00+08:00');

      const enrolls = ['control', 'variant'].flatMap((arm) =>
        Array.from({ length: 3780 }, (_, idx) => ({
          eventId: `en-${arm}-${idx}`,
          sessionKey: `sk-${arm}-${idx}`,
          ts: enTs,
          props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium' },
        })),
      );
      const revisits = [
        ...Array.from({ length: 189 }, (_, idx) => ({
          eventId: `rv-c-${idx}`,
          sessionKey: `sk-control-${idx}`,
          ts: rvTs,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
        })),
        ...Array.from({ length: 300 }, (_, idx) => ({
          eventId: `rv-v-${idx}`,
          sessionKey: `sk-variant-${idx}`,
          ts: rvTs,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
        })),
      ];
      const baseGuardrails = ['promo_click', 'next_scan_fail', 'adjacent_task', 'adjacent_network_boost', 'adjacent_residential', 'adjacent_outbound', 'auto_disable'].flatMap((kind) => [
        ...Array.from({ length: kind === 'auto_disable' ? 0 : 10 }, (_, idx) => ({
          eventId: `g-${kind}-c-${idx}`,
          sessionKey: `sk-c-${idx}`,
          ts: enTs + 60_000,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
        ...Array.from({ length: 10 }, (_, idx) => ({
          eventId: `g-${kind}-v-${idx}`,
          sessionKey: `sk-v-${idx}`,
          ts: enTs + 60_000,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
      ]);
      const makeDiagsFor = (guardrailList: Array<{ ts: number; props: Record<string, unknown> }>, revC = 189, revV = 300) => [
        ...['control', 'variant'].flatMap((arm) =>
          Array.from({ length: 3780 }, (_, idx) => ({
            eventId: `de-${arm}-${idx}`,
            sessionKey: `sk-${arm}-${idx}`,
            ts: enTs,
            props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' },
          })),
        ),
        ...Array.from({ length: revC }, (_, idx) => ({
          eventId: `dr-c-${idx}`,
          sessionKey: `sk-c-${idx}`,
          ts: rvTs,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
        })),
        ...Array.from({ length: revV }, (_, idx) => ({
          eventId: `dr-v-${idx}`,
          sessionKey: `sk-v-${idx}`,
          ts: rvTs,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
        })),
        ...guardrailList.map((g, idx) => ({
          eventId: `dg-${idx}`,
          sessionKey: `sk-dg-${idx}`,
          ts: g.ts,
          props: {
            arm: g.props.arm,
            experiment: spec.experimentKey,
            cohort_day: '2026-12-26',
            event_type: 'guardrail',
            outcome: 'attempted',
            guardrail_kind: g.props.guardrail_kind,
            guardrail_window: g.props.guardrail_window,
          },
        })),
      ];

      // 1) R5 P0-1 成对反例：同一组 B 臂 300 条 next_scan_fail，合法 cohort_hour='00' -> HARM；
      // 仅把 cohort_hour 改为非法值经 normalizePivotRow + sanitizeEventForCache 脱敏为 [redacted] -> 必须 DATA_INVALID（绝不可反转 WIN！）
      const hmacKey = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
      const make300Fails = (hourVal: string) =>
        Array.from({ length: 300 }, (_, idx) => {
          const norm = normalizePivotRow({
              eventId: `harm-v-${idx}`,
              sessionId: `sess-harm-${idx}`,
              eventName: 'retention_guardrail',
              urlPath: '/',
              createdAt: new Date(enTs + 120_000).toISOString(),
              propertyKeys: ['experiment', 'arm', 'cohort_day', 'cohort_hour', 'browser_group', 'guardrail_kind', 'guardrail_window'],
              propertyValues: [spec.experimentKey, 'variant', '2026-12-26', hourVal, 'chromium', 'next_scan_fail', '60m'],
            });
          return sanitizeEventForCache(norm, hmacKey, DEFAULT_UMAMI_WEBSITE_ID, spec.cohortScope);
        });

      const valid300 = make300Fails('00');
      const bad300 = make300Fails('99');
      expect(bad300[0].props.cohort_hour).toBe('[redacted]');

      const harmRes = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: revisits,
          retention_guardrail: [...baseGuardrails, ...valid300],
          retention_diag: makeDiagsFor([...baseGuardrails, ...valid300]),
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(harmRes.cohortRetention.verdict).toBe('HARM');

      const redactedRes = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: revisits,
          retention_guardrail: [...baseGuardrails, ...bad300],
          retention_diag: makeDiagsFor([...baseGuardrails, ...valid300]),
        },
        {
          scheduledRunMs: tFrozen,
          runtimeConfig: runtimeV2,
          guardrailHealthProof: {
            experimentKey: spec.experimentKey,
            runId: spec.runId,
            guardrails: {
              l1_next_scan_fail_60m: {
                control: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'canary-c-ok' },
                variant: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'canary-v-ok' },
              },
            },
          },
        },
      );
      expect(redactedRes.cohortRetention.verdict).toBe('DATA_INVALID');
      expect(redactedRes.decisionState).toBe('GATE_FAIL');
      expect(redactedRes.cohortRetention.rejectedEvents.redactedProp).toBeGreaterThanOrEqual(300);

      // 2) R5 P0-2：单臂零回访（A 臂回访与诊断全漏）-> DATA_INVALID（绝非 WIN）；双臂零回访 A/A -> 绝非 AA_PASS；promo_view/24h 诊断不可补足缺口
      const silentControlRev = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: revisits.filter((r) => r.props.arm === 'variant'),
          retention_guardrail: baseGuardrails,
          retention_diag: makeDiagsFor(baseGuardrails, 0, 300),
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(silentControlRev.cohortRetention.verdict).toBe('DATA_INVALID');
      expect(silentControlRev.cohortRetention.diagnosticsSummary.revisit.status).toBe('MISSING_TELEMETRY');

      const aaRuntimeV2 = { ...makeValidActiveL1V2('aa', 'r001'), sourceSchemaVersion: 'v2' };
      aaRuntimeV2.experiments.home_baseline.phase = 'reconciling';
      const aaSpec = {
        ...spec,
        runId: 'r001',
        runType: 'aa_validation',
        experimentKey: 'home_baseline_aa_r001',
        recruitEndDay: '2026-12-28',
        recruitWindowHours: 72,
        minDurationHours: 72,
        assignmentTtlHours: 504,
      };
      const aaEnrolls = enrolls.map((e) => ({ ...e, props: { ...e.props, experiment: aaSpec.experimentKey } }));
      const aaGuardrails = baseGuardrails
        .filter((g) => g.props.guardrail_kind !== 'auto_disable')
        .map((g) => ({ ...g, props: { ...g.props, experiment: aaSpec.experimentKey } }));
      const aaDiagsNoRev = makeDiagsFor(aaGuardrails, 0, 0).map((d) => ({
        ...d,
        props: { ...d.props, experiment: aaSpec.experimentKey },
      }));
      const aaZeroNoProof = evaluateCohortRetentionForReport(
        aaSpec,
        { retention_enroll: aaEnrolls, retention_revisit: [], retention_guardrail: aaGuardrails, retention_diag: aaDiagsNoRev },
        { scheduledRunMs: tFrozen, runtimeConfig: aaRuntimeV2 },
      );
      expect(aaZeroNoProof.cohortRetention.verdict).toBe('DATA_INVALID');
      // 即使给出双臂零回访健康证明，A/A 缺乏可观测基线也不得 AA_PASS（必须 AA_FAIL）
      const aaZeroWithProof = evaluateCohortRetentionForReport(
        aaSpec,
        { retention_enroll: aaEnrolls, retention_revisit: [], retention_guardrail: aaGuardrails, retention_diag: aaDiagsNoRev },
        {
          scheduledRunMs: tFrozen,
          runtimeConfig: aaRuntimeV2,
          guardrailHealthProof: {
            experimentKey: aaSpec.experimentKey,
            runId: aaSpec.runId,
            revisit: {
              control: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'aa-rev-c-zero-verified' },
              variant: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'aa-rev-v-zero-verified' },
            },
          },
        },
      );
      expect(aaZeroWithProof.cohortRetention.verdict).toBe('AA_FAIL');

      // 护栏诊断隔离：删掉 next_scan_fail 60m 诊断，用大量 promo_view + promo_click:24h 诊断企图补足 -> 仍判 DATA_INVALID
      const dilutedDiags = [
        ...makeDiagsFor(baseGuardrails.filter((g) => g.props.guardrail_kind !== 'next_scan_fail')),
        ...Array.from({ length: 200 }, (_, idx) => ({
          eventId: `pv-diag-${idx}`,
          sessionKey: `sk-pv-${idx}`,
          ts: enTs + 60_000,
          props: { arm: idx % 2 === 0 ? 'control' : 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'promo_view', guardrail_window: '60m' },
        })),
        ...Array.from({ length: 200 }, (_, idx) => ({
          eventId: `p24-diag-${idx}`,
          sessionKey: `sk-p24-${idx}`,
          ts: enTs + 60_000,
          props: { arm: idx % 2 === 0 ? 'control' : 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'promo_click', guardrail_window: '24h' },
        })),
      ];
      const dilutedRes = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: enrolls, retention_revisit: revisits, retention_guardrail: baseGuardrails, retention_diag: dilutedDiags },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(dilutedRes.cohortRetention.verdict).toBe('DATA_INVALID');
      const guardrailDiagSummary = dilutedRes.cohortRetention.diagnosticsSummary.guardrail as unknown as {
        byGuardrailId: Record<string, { status: string }>;
      };
      expect(guardrailDiagSummary.byGuardrailId.l1_next_scan_fail_60m.status).toBe('MISSING');

      // 3) R5 P1-1：残缺 home_mobile、缺 promo.control.href、TTL 与预注册 672h 错配（16d=384h）全拒绝
      const strippedHm = structuredClone(runtimeV2);
      strippedHm.experiments.home_mobile = { mode: 'off' } as unknown as typeof strippedHm.experiments.home_mobile;
      expect(() => assertNativeV2ConfigForManagement(strippedHm, { expectedExperimentKey: spec.experimentKey })).toThrow();

      const missingHref = structuredClone(runtimeV2);
      delete (missingHref.experiments.ipsteady_promo.control as Record<string, unknown>).href;
      expect(() => assertNativeV2ConfigForManagement(missingHref, { expectedExperimentKey: spec.experimentKey })).toThrow();

      const ttlMismatch = structuredClone(runtimeV2);
      ttlMismatch.experiments.home_baseline.ttlDays = 16;
      expect(() =>
        assertNativeV2ConfigForManagement(ttlMismatch, {
          expectedExperimentKey: spec.experimentKey,
          expectedAssignmentTtlHours: 672,
        }),
      ).toThrow();

      // 4) R5 P1-2：裸布尔值证明在函数调用边界被彻底拒绝
      const zeroFail5 = baseGuardrails.filter((g) => g.props.guardrail_kind !== 'next_scan_fail' && g.props.guardrail_kind !== 'auto_disable');
      const bareBoolRes = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: enrolls, retention_revisit: revisits, retention_guardrail: zeroFail5, retention_diag: makeDiagsFor(zeroFail5) },
        {
          scheduledRunMs: tFrozen,
          runtimeConfig: runtimeV2,
          guardrailHealthProof: {
            experimentKey: spec.experimentKey,
            runId: spec.runId,
            guardrails: { l1_next_scan_fail_60m: { control: true, variant: true }, l1_auto_disable_60m: { variant: true } },
          },
        },
      );
      expect(bareBoolRes.cohortRetention.verdict).toBe('DATA_INVALID');

      // 5) R5 P1-2 + P0-1 真实 CLI 集成测试：写入封口缓存桶，跑真实 ab-report.mjs 核验有效/跨批/过期三份证明档案 + 300 条脱敏拒 WIN
      const cliRoot = makeTempCache();
      const cliHome = path.join(cliRoot, 'home');
      const cliCache = path.join(cliHome, '.cache', 'ipqc-ab');
      const cliReports = path.join(cliRoot, 'reports');
      const cliReg = path.join(cliRoot, 'registry.json');
      const cliRt = path.join(cliRoot, 'runtime-v2.json');
      const cliMock = path.join(cliRoot, 'mock-empty.cjs');
      fs.mkdirSync(cliCache, { recursive: true });
      fs.mkdirSync(cliReports, { recursive: true });
      fs.writeFileSync(cliReg, JSON.stringify({ experiments: [spec], snapshots: [] }));
      fs.writeFileSync(cliRt, JSON.stringify(runtimeV2));
      fs.writeFileSync(
        cliMock,
        `const fixedNow = ${tFrozen};
Date.now = () => fixedNow;
globalThis.fetch = async () => Response.json({ page: 1, count: 0, data: [], isCapped: false, visits: { value: 0 }, visitors: { value: 0 }, pageviews: { value: 0 } });`,
      );

      const cutoffExclusiveMs = tFrozen - 5 * 60_000;
      const allBuckets = buildHourlyBuckets(Date.parse(spec.t0Iso), cutoffExclusiveMs);
      const requiredEvNames = collectRequiredEventsForSpecs([spec]);
      const seedBuckets = (byEvent: Record<string, Array<{ ts: number }>>) => {
        atomicWriteJson(path.join(cliCache, `drift-state-${spec.cohortScope}.json`), {
          lastDriftCheckAt: tFrozen,
          driftInvalidated: false,
          invalidatedEvents: [],
          repairEpochs: {},
          lastDriftAlerts: [],
        });
        for (const evName of requiredEvNames) {
          const list = byEvent[evName] ?? [];
          for (const b of allBuckets) {
            const slice = list.filter((e) => e.ts >= b.effectiveStartMs && e.ts < b.fullBucketEndMs);
            const fp = bucketCacheFilePath(cliCache, {
              websiteId: DEFAULT_UMAMI_WEBSITE_ID,
              cohortScope: spec.cohortScope,
              eventName: evName,
              effectiveStartMs: b.effectiveStartMs,
              fullBucketEndMs: b.fullBucketEndMs,
            });
            atomicWriteJson(fp, {
              state: 'sealed',
              repairedEpoch: 0,
              queryVersion: QUERY_VERSION,
              schemaVersion: SCHEMA_VERSION,
              effectiveStartMs: b.effectiveStartMs,
              fullBucketEndMs: b.fullBucketEndMs,
              cohortScope: spec.cohortScope,
              events: slice,
              reconciledCount: slice.length,
            });
          }
        }
      };

      seedBuckets({
        retention_enroll: enrolls,
        retention_revisit: revisits,
        retention_guardrail: zeroFail5,
        retention_diag: makeDiagsFor(zeroFail5),
      });

      const runCliWithProof = (proofObj: Record<string, unknown> | null, name: string) => {
        const args = [
          '-r',
          cliMock,
          'scripts/ab-report.mjs',
          '--mode',
          'incremental',
          '--window-end',
          '2027-01-10T03:55:00+08:00',
          '--revise',
          '--runtime-config',
          cliRt,
        ];
        if (proofObj) {
          const pp = path.join(cliRoot, `${name}.json`);
          fs.writeFileSync(pp, JSON.stringify(proofObj));
          args.push('--guardrail-health-proof', pp);
        }
        return spawnSync('node', args, {
          cwd: process.cwd(),
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: cliHome,
            UMAMI_API_TOKEN: 'dummy-offline-token',
            IPQC_AB_REGISTRY_PATH: cliReg,
            IPQC_AB_REPORTS_DIR: cliReports,
          },
        });
      };

      const validProofFile = {
        experimentKey: spec.experimentKey,
        runId: spec.runId,
        guardrails: {
          l1_next_scan_fail_60m: {
            control: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'cli-canary-c-next-scan-fail' },
            variant: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'cli-canary-v-next-scan-fail' },
          },
          l1_auto_disable_60m: {
            variant: { verified: true, method: 'e2e_canary', verifiedAt: '2026-12-26T00:00:00+08:00', evidence: 'cli-canary-v-auto-disable' },
          },
        },
      };

      // 5a) 有效证明档案 -> READY_FOR_MANUAL_REVIEW
      const cliValid = runCliWithProof(validProofFile, 'valid-proof');
      expect(cliValid.status).toBe(0);
      expect(cliValid.stdout).toContain('READY_FOR_MANUAL_REVIEW');

      // 5b) 跨批次证明档案（runId=r999）-> GATE_FAIL
      const cliWrongBatch = runCliWithProof({ ...validProofFile, runId: 'r999' }, 'wrong-batch-proof');
      expect(cliWrongBatch.status).toBe(0);
      expect(cliWrongBatch.stdout).toContain('GATE_FAIL');

      // 5c) 过期证明档案（verifiedAt 早于 t0 30 天）-> GATE_FAIL
      const expiredProofFile = structuredClone(validProofFile);
      expiredProofFile.guardrails.l1_next_scan_fail_60m.control.verifiedAt = '2026-11-01T00:00:00+08:00';
      const cliExpired = runCliWithProof(expiredProofFile, 'expired-proof');
      expect(cliExpired.status).toBe(0);
      expect(cliExpired.stdout).toContain('GATE_FAIL');

      // 5d) 真实 CLI 写入 300 条脱敏失败事件即使带有效证明也必须 GATE_FAIL（绝不可 WIN）
      seedBuckets({
        retention_enroll: enrolls,
        retention_revisit: revisits,
        retention_guardrail: [...zeroFail5, ...bad300],
        retention_diag: makeDiagsFor([...zeroFail5, ...valid300]),
      });
      const cliRedactedHarm = runCliWithProof(validProofFile, 'valid-proof-vs-redacted');
      expect(cliRedactedHarm.status).toBe(0);
      expect(cliRedactedHarm.stdout).toContain('GATE_FAIL');
      expect(cliRedactedHarm.stdout).not.toContain('READY_FOR_MANUAL_REVIEW');
    });

    it('R5 P0-3：批量诊断冲洗中第 1 条挂起并将时钟推进到第 11 分钟，第 2 条立即终止绝不再调 executeIdempotentRelay 双写', async () => {
      const st = new MemoryStorage();
      const lock = makeSerializedLockRunner();
      const idemDir = makeTempCache();
      const hbSpec = makeValidActiveL1V2('ab', 'r002').experiments.home_baseline;
      const t0 = Date.parse('2026-12-26T11:00:00+08:00');

      // 1) 入组 + 触发 1 条护栏，在待发诊断队列中同时积压 enroll:attempted 与 guardrail:attempted 两条诊断
      await enrollL1Cohort({
        spec: hbSpec,
        eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: st },
        snapshotEntry: makeSnapshotEntry('2026-12-26T11:00:00+08:00'),
        sender: async () => ({ confirmed: true }),
        nowMs: t0,
        randomFn: () => 0.8,
        lockRunner: lock,
      });
      await recordL1GuardrailEvent({
        spec: hbSpec,
        kind: 'adjacent_task',
        nowMs: t0 + 1000,
        optedOut: false,
        storage: st,
        sender: async () => ({ confirmed: true }),
        lockRunner: lock,
      });

      const upstreamWrites: string[] = [];
      let clockNow = t0;
      // 首次冲洗（t=0）：两条均上游成功但回执丢失
      await flushRetentionDiagnostics(
        st,
        async (payload, key) => {
          await executeIdempotentRelay(
            key,
            async () => {
              upstreamWrites.push(`${payload.event_type}@${clockNow - t0}`);
              return { confirmed: true };
            },
            clockNow,
            { dir: idemDir },
          );
          return false;
        },
        { getNowMs: () => clockNow, lockRunner: lock },
      );
      expect(upstreamWrites).toEqual(['enroll@0', 'guardrail@0']);

      // 第 2 次冲洗（t=30s）：处理第 1 条（enroll）时挂起并把时钟推进到第 11 分钟（660_000ms），第 2 条（guardrail）必须被锁内实时时钟拦截，严禁再次调用上游！
      clockNow = t0 + 30_000;
      let secondFlushCalls = 0;
      await flushRetentionDiagnostics(
        st,
        async (payload, key) => {
          secondFlushCalls += 1;
          await executeIdempotentRelay(
            key,
            async () => {
              upstreamWrites.push(`${payload.event_type}@${clockNow - t0}`);
              return { confirmed: true };
            },
            clockNow,
            { dir: idemDir },
          );
          // 模拟第 1 条发送挂起直到第 11 分钟
          clockNow = t0 + 660_000;
          return false;
        },
        { getNowMs: () => clockNow, lockRunner: lock },
      );

      expect(secondFlushCalls).toBe(1);
      expect(upstreamWrites).toEqual(['enroll@0', 'guardrail@0']);
    });

    it('R5 P0-4：冻结原曝光时点（入组前已曝光并消失严禁事后追认）+ 后台重试确认入组必通知并补记真实曝光', async () => {
      vi.useFakeTimers();
      try {
        const t0 = Date.parse('2026-12-26T11:00:00+08:00');
        vi.setSystemTime(t0);
        const v2 = makeValidActiveL1V2('ab', 'r002');
        const hbSpec = v2.experiments.home_baseline;
        setActiveRuntimeConfig(v2);

        const st = new MemoryStorage();
        const lock = makeSerializedLockRunner();
        const origWindow = globalThis.window;
        const origDoc = globalThis.document;
        const origIO = globalThis.IntersectionObserver;
        const origNav = globalThis.navigator;

        const ioRef: { cb: ((entries: Array<{ intersectionRatio: number }>) => void) | null } = { cb: null };
        class MockIO {
          constructor(cb: (entries: Array<{ intersectionRatio: number }>) => void) {
            ioRef.cb = cb;
          }
          observe() {}
          disconnect() {}
        }

        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            userAgent: 'Mozilla/5.0 Chrome/130.0.0.0',
            locks: {
              request: async (
                _name: string,
                optsOrCb: unknown,
                maybeCb?: (l: unknown) => Promise<unknown>,
              ) => {
                const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as (l: unknown) => Promise<unknown>;
                const r = await lock(_name, () => cb({}));
                return r.acquired ? r.value : undefined;
              },
            },
          },
        });

        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: {
            localStorage: st,
            scrollY: 600,
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
          },
        });
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          value: {
            hidden: false,
            addEventListener() {},
            removeEventListener() {},
          },
        });
        Object.defineProperty(globalThis, 'IntersectionObserver', {
          configurable: true,
          value: MockIO,
        });

        try {
          // 场景 A：广告在尚无队列时达到 1s 可见阈值 -> 滚走不可见 -> 随后才发生入组 -> 严禁追认旧曝光到冻结臂！
          const fakeElA = { isConnected: true } as unknown as HTMLElement;
          const cleanupA = createPromoViewTracker({
            element: fakeElA,
            page: 'home',
            placement: 'after_card',
            effectiveStyle: 'compact',
            scenarioId: 'general_risk',
            mode: 'self',
            trigger: 'risk_score',
            creative: 'v4',
            destination: 'home',
            viewDedupKey: 'promo-pre-enroll-key',
            sendEvent: () => {},
          });
          ioRef.cb?.([{ intersectionRatio: 0.8 }]);
          await vi.advanceTimersByTimeAsync(1100);
          ioRef.cb?.([{ intersectionRatio: 0 }]);

          // 5 秒后才入组
          await vi.advanceTimersByTimeAsync(5000);
          await enrollL1Cohort({
            spec: hbSpec,
            eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: st },
            snapshotEntry: makeSnapshotEntry(new Date(Date.now()).toISOString()),
            sender: async () => ({ confirmed: true }),
            nowMs: Date.now(),
            randomFn: () => 0.8,
            lockRunner: lock,
          });
          await vi.advanceTimersByTimeAsync(50);

          const cohortA = readRetentionCohort(st);
          expect(cohortA?.postEnrollPromoViewKeys ?? []).not.toContain('promo-pre-enroll-key');
          // 后续点击同一旧 key 也不得计入冻结臂
          const clickSentA = await recordL1GuardrailEvent({
            spec: hbSpec,
            kind: 'promo_click',
            viewDedupKey: 'promo-pre-enroll-key',
            nowMs: Date.now(),
            optedOut: false,
            storage: st,
            sender: async () => ({ confirmed: true }),
            lockRunner: lock,
          });
          expect(clickSentA).toEqual([]);
          cleanupA();

          // 场景 B：队列先入组占位（pending，首次回执失败）-> 广告在入组时刻之后真实可见 -> 后台 reconcilePendingRetentionTasks 确认入组 -> 必触发通知并按原曝光时点记账！
          const stB = new MemoryStorage();
          Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
              localStorage: stB,
              scrollY: 600,
              setTimeout: globalThis.setTimeout.bind(globalThis),
              clearTimeout: globalThis.clearTimeout.bind(globalThis),
            },
          });
          await enrollL1Cohort({
            spec: hbSpec,
            eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: stB },
            snapshotEntry: makeSnapshotEntry(new Date(Date.now()).toISOString()),
            sender: async () => ({ confirmed: false }), // pending
            nowMs: Date.now(),
            randomFn: () => 0.8,
            lockRunner: lock,
          });
          expect(readRetentionCohort(stB)?.enroll.state).toBe('pending');

          await vi.advanceTimersByTimeAsync(2000);
          const fakeElB = { isConnected: true } as unknown as HTMLElement;
          const cleanupB = createPromoViewTracker({
            element: fakeElB,
            page: 'home',
            placement: 'after_card',
            effectiveStyle: 'compact',
            scenarioId: 'general_risk',
            mode: 'self',
            trigger: 'risk_score',
            creative: 'v4',
            destination: 'home',
            viewDedupKey: 'promo-post-pending-key',
            sendEvent: () => {},
          });
          ioRef.cb?.([{ intersectionRatio: 0.8 }]);
          await vi.advanceTimersByTimeAsync(1100);
          // 此时队列仍 pending，尚未落入 postEnrollPromoViewKeys
          expect(readRetentionCohort(stB)?.postEnrollPromoViewKeys ?? []).not.toContain('promo-post-pending-key');

          // 15 秒后后台重试确认入组 -> 必须通过统一写后通知唤醒观察器并记录 promo-post-pending-key！
          await vi.advanceTimersByTimeAsync(15_000);
          await reconcilePendingRetentionTasks({
            storage: stB,
            getLatestSpec: () => hbSpec,
            isCurrentlyOptedOut: () => false,
            sender: async () => ({ confirmed: true }),
            nowMs: Date.now(),
            lockRunner: lock,
          });
          await vi.advanceTimersByTimeAsync(50);

          expect(readRetentionCohort(stB)?.enroll.state).toBe('confirmed');
          expect(readRetentionCohort(stB)?.postEnrollPromoViewKeys ?? []).toContain('promo-post-pending-key');
          const clickSentB = await recordL1GuardrailEvent({
            spec: hbSpec,
            kind: 'promo_click',
            viewDedupKey: 'promo-post-pending-key',
            nowMs: Date.now(),
            optedOut: false,
            storage: stB,
            sender: async () => ({ confirmed: true }),
            lockRunner: lock,
          });
          expect(clickSentB).toEqual(['60m', '24h']);
          cleanupB();
        } finally {
          Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
          Object.defineProperty(globalThis, 'document', { configurable: true, value: origDoc });
          Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: origIO });
          Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
          setActiveRuntimeConfig(null);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('Gate B R6 全部 2 项 P0 与 3 项 P1 专项回归（反向对账下界、四桶缺列必拒、跨标签曝光确认、24h 首次曝光与边界、v2 与服务端 schema 差分契约）', () => {
    it('R6 P0-1 + P0-2：真实 CLI 四行成对反向对账（310 尝试缺 300 失败禁反转 WIN、A 臂 189 回访尝试入账 0/1 禁 WIN）+ 三种 Pivot 缺列与单行缺列必判 DATA_INVALID 且隔离合法他批', { timeout: 30_000 }, () => {
      const runtimeV2 = { ...makeValidActiveL1V2('ab', 'r002'), sourceSchemaVersion: 'v2' };
      runtimeV2.experiments.home_baseline.phase = 'reconciling';
      const spec = {
        id: 'home_baseline',
        name: 'L1 自动留作对照',
        runId: 'r002',
        runType: 'confirmatory',
        experimentKey: 'home_baseline_ab_r002',
        metricMode: 'cohort_day_retention',
        t0Iso: '2026-12-26T00:00:00+08:00',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cohortScope: 'l1-r6-cli',
        aaGatePassed: true,
        retentionWindowDays: 7,
        recruitWindowHours: 168,
        minDurationHours: 168,
        maxDurationHours: 360,
        cacheRetentionDays: 35,
        assignmentTtlHours: 672,
        earliestAssignmentAtIso: '2026-12-26T00:00:00+08:00',
        targetSamplePerArm: 3780,
        primary: { minimumBusinessLift: 0.01 },
        guardrails: CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline.map((id) => ({
          id,
          nonInferiorityMargin: 0.01,
          direction: id.includes('fail') || id.includes('disable') ? 'lower_is_better' : 'higher_is_better',
        })),
      };

      const tFrozen = Date.parse('2027-01-10T03:55:00+08:00');
      const enTs = Date.parse('2026-12-26T00:05:00+08:00');
      const rvTs = Date.parse('2026-12-27T01:00:00+08:00');
      const enrolls = ['control', 'variant'].flatMap((arm) =>
        Array.from({ length: 3780 }, (_, idx) => ({
          eventId: `r6-en-${arm}-${idx}`,
          sessionKey: `r6-sk-${arm}-${idx}`,
          ts: enTs,
          props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium' },
        })),
      );
      const revisitsC = Array.from({ length: 189 }, (_, idx) => ({
        eventId: `r6-rv-c-${idx}`,
        sessionKey: `r6-sk-c-${idx}`,
        ts: rvTs,
        props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
      }));
      const revisitsV = Array.from({ length: 300 }, (_, idx) => ({
        eventId: `r6-rv-v-${idx}`,
        sessionKey: `r6-sk-v-${idx}`,
        ts: rvTs,
        props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
      }));
      const baseGuardrails = ['promo_click', 'next_scan_fail', 'adjacent_task', 'adjacent_network_boost', 'adjacent_residential', 'adjacent_outbound', 'auto_disable'].flatMap((kind) => [
        ...Array.from({ length: kind === 'auto_disable' ? 0 : 10 }, (_, idx) => ({
          eventId: `r6-g-${kind}-c-${idx}`,
          sessionKey: `r6-sk-c-${idx}`,
          ts: enTs + 60_000,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
        ...Array.from({ length: 10 }, (_, idx) => ({
          eventId: `r6-g-${kind}-v-${idx}`,
          sessionKey: `r6-sk-v-${idx}`,
          ts: enTs + 60_000,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
      ]);
      const extra300Fails = Array.from({ length: 300 }, (_, idx) => ({
        eventId: `r6-fail-v-${idx}`,
        sessionKey: `r6-sk-fv-${idx}`,
        ts: enTs + 120_000,
        props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' },
      }));
      const makeDiags = (gList: Array<{ ts: number; props: Record<string, string> }>, revCAttempts = 189, revVAttempts = 300) => [
        ...['control', 'variant'].flatMap((arm) =>
          Array.from({ length: 3780 }, (_, idx) => ({
            eventId: `r6-de-${arm}-${idx}`,
            sessionKey: `r6-sk-${arm}-${idx}`,
            ts: enTs,
            props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' },
          })),
        ),
        ...Array.from({ length: revCAttempts }, (_, idx) => ({
          eventId: `r6-dr-c-${idx}`,
          sessionKey: `r6-sk-c-${idx}`,
          ts: rvTs,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
        })),
        ...Array.from({ length: revVAttempts }, (_, idx) => ({
          eventId: `r6-dr-v-${idx}`,
          sessionKey: `r6-sk-v-${idx}`,
          ts: rvTs,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' },
        })),
        ...gList.map((g, idx) => ({
          eventId: `r6-dg-${idx}`,
          sessionKey: `r6-sk-dg-${idx}`,
          ts: g.ts,
          props: {
            arm: g.props.arm,
            experiment: spec.experimentKey,
            cohort_day: '2026-12-26',
            event_type: 'guardrail',
            outcome: 'attempted',
            guardrail_kind: g.props.guardrail_kind,
            guardrail_window: g.props.guardrail_window,
          },
        })),
      ];

      // 真实 CLI 基础设施（复用封口桶 + 跳过伪漂移）
      const cliRoot = makeTempCache();
      const cliHome = path.join(cliRoot, 'home');
      const cliCache = path.join(cliHome, '.cache', 'ipqc-ab');
      const cliReports = path.join(cliRoot, 'reports');
      const cliReg = path.join(cliRoot, 'registry.json');
      const cliRt = path.join(cliRoot, 'runtime-v2.json');
      const cliMock = path.join(cliRoot, 'mock-empty.cjs');
      fs.mkdirSync(cliCache, { recursive: true });
      fs.mkdirSync(cliReports, { recursive: true });
      fs.writeFileSync(cliReg, JSON.stringify({ experiments: [spec], snapshots: [] }));
      fs.writeFileSync(cliRt, JSON.stringify(runtimeV2));
      fs.writeFileSync(
        cliMock,
        `const fixedNow = ${tFrozen}; Date.now = () => fixedNow; globalThis.fetch = async () => Response.json({ page: 1, count: 0, data: [], isCapped: false, visits: { value: 0 }, visitors: { value: 0 }, pageviews: { value: 0 } });`,
      );
      const cutoffExclusiveMs = tFrozen - 5 * 60_000;
      const allBuckets = buildHourlyBuckets(Date.parse(spec.t0Iso), cutoffExclusiveMs);
      const reqEvNames = collectRequiredEventsForSpecs([spec]);
      const runR6Cli = (byEvent: Record<string, Array<{ ts: number }>>) => {
        atomicWriteJson(path.join(cliCache, `drift-state-${spec.cohortScope}.json`), {
          lastDriftCheckAt: tFrozen,
          driftInvalidated: false,
          invalidatedEvents: [],
          repairEpochs: {},
          lastDriftAlerts: [],
        });
        for (const evName of reqEvNames) {
          const list = byEvent[evName] ?? [];
          for (const b of allBuckets) {
            const slice = list.filter((e) => e.ts >= b.effectiveStartMs && e.ts < b.fullBucketEndMs);
            const fp = bucketCacheFilePath(cliCache, {
              websiteId: DEFAULT_UMAMI_WEBSITE_ID,
              cohortScope: spec.cohortScope,
              eventName: evName,
              effectiveStartMs: b.effectiveStartMs,
              fullBucketEndMs: b.fullBucketEndMs,
            });
            atomicWriteJson(fp, {
              state: 'sealed',
              repairedEpoch: 0,
              queryVersion: QUERY_VERSION,
              schemaVersion: SCHEMA_VERSION,
              effectiveStartMs: b.effectiveStartMs,
              fullBucketEndMs: b.fullBucketEndMs,
              cohortScope: spec.cohortScope,
              events: slice,
              reconciledCount: slice.length,
            });
          }
        }
        return spawnSync(
          'node',
          ['-r', cliMock, 'scripts/ab-report.mjs', '--mode', 'incremental', '--window-end', '2027-01-10T03:55:00+08:00', '--revise', '--runtime-config', cliRt],
          {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: { ...process.env, HOME: cliHome, UMAMI_API_TOKEN: 'dummy-offline-token', IPQC_AB_REGISTRY_PATH: cliReg, IPQC_AB_REPORTS_DIR: cliReports },
          },
        );
      };

      // R6 P0-1 四行真实 CLI 验收表：
      // 行 1：B 臂 310 次失败尝试 + 310 条失败入账 -> HARM（CLOSED_KEEP_CONTROL）
      const cliHarm = runR6Cli({
        retention_enroll: enrolls,
        retention_revisit: [...revisitsC, ...revisitsV],
        retention_guardrail: [...baseGuardrails, ...extra300Fails],
        retention_diag: makeDiags([...baseGuardrails, ...extra300Fails]),
      });
      expect(cliHarm.status).toBe(0);
      expect(cliHarm.stdout).toContain('CLOSED_KEEP_CONTROL');
      expect(cliHarm.stdout).toContain('HARM');

      // 行 2：仅移除 B 臂 300 条失败业务事件，保留 310 次尝试 -> 必判 GATE_FAIL / DATA_INVALID（绝不翻转为 WIN！）
      const cliDrop300 = runR6Cli({
        retention_enroll: enrolls,
        retention_revisit: [...revisitsC, ...revisitsV],
        retention_guardrail: baseGuardrails,
        retention_diag: makeDiags([...baseGuardrails, ...extra300Fails]),
      });
      expect(cliDrop300.status).toBe(0);
      expect(cliDrop300.stdout).toContain('GATE_FAIL');
      expect(cliDrop300.stdout).toContain('DATA_INVALID');
      expect(cliDrop300.stdout).not.toContain('READY_FOR_MANUAL_REVIEW');

      // 行 3a & 3b：A 臂 189 次回访尝试，业务入账改为 0 或 1（B 臂 300 正常）-> 两次均 GATE_FAIL / DATA_INVALID（绝不 WIN！）
      for (const keepC of [0, 1]) {
        const cliDropRev = runR6Cli({
          retention_enroll: enrolls,
          retention_revisit: [...revisitsC.slice(0, keepC), ...revisitsV],
          retention_guardrail: baseGuardrails,
          retention_diag: makeDiags(baseGuardrails, 189, 300),
        });
        expect(cliDropRev.status).toBe(0);
        expect(cliDropRev.stdout).toContain('GATE_FAIL');
        expect(cliDropRev.stdout).toContain('DATA_INVALID');
        expect(cliDropRev.stdout).not.toContain('READY_FOR_MANUAL_REVIEW');
      }

      // R6 P0-2：三种 Pivot 缺列（移除 guardrail_window / guardrail_kind / arm）以及单行缺列均经真实 normalizePivotRow + sanitizeEventForCache 必判 DATA_INVALID，且合法他批严格隔离
      const hmacKey = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
      const fullDiags = makeDiags(baseGuardrails);
      for (const dropKey of ['guardrail_window', 'guardrail_kind', 'arm'] as const) {
        const keys = ['experiment', 'arm', 'cohort_day', 'cohort_hour', 'browser_group', 'guardrail_kind', 'guardrail_window'].filter((k) => k !== dropKey);
        const valsByKey: Record<string, string> = {
          experiment: spec.experimentKey,
          arm: 'variant',
          cohort_day: '2026-12-26',
          cohort_hour: '00',
          browser_group: 'chromium',
          guardrail_kind: 'next_scan_fail',
          guardrail_window: '60m',
        };
        const singleMissingRow = sanitizeEventForCache(
          normalizePivotRow({
            eventId: `missing-${dropKey}-0`,
            sessionId: `sess-missing-${dropKey}-0`,
            eventName: 'retention_guardrail',
            urlPath: '/',
            createdAt: new Date(enTs + 120_000).toISOString(),
            propertyKeys: keys,
            propertyValues: keys.map((k) => valsByKey[k]),
          }),
          hmacKey,
          DEFAULT_UMAMI_WEBSITE_ID,
          spec.cohortScope,
        );
        const missingRes = evaluateCohortRetentionForReport(
          spec,
          {
            retention_enroll: enrolls,
            retention_revisit: [...revisitsC, ...revisitsV],
            retention_guardrail: [...baseGuardrails, singleMissingRow],
            retention_diag: fullDiags,
          },
          { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
        );
        expect(missingRes.cohortRetention.verdict).toBe('DATA_INVALID');
        expect(missingRes.cohortRetention.rejectedEvents.missingOrMalformedRequiredField).toBe(1);
      }

      // 合法其他批次（home_baseline_ab_r999）混入同桶必须被严格隔离，不影响本批正常裁决
      const otherBatchRow = {
        eventId: 'other-batch-1',
        sessionKey: 'sk-other-1',
        ts: enTs + 120_000,
        props: { experiment: 'home_baseline_ab_r999', arm: 'variant', cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' },
      };
      const isolatedRes = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: [...revisitsC, ...revisitsV],
          retention_guardrail: [...baseGuardrails, otherBatchRow],
          retention_diag: fullDiags,
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(isolatedRes.cohortRetention.verdict).toBe('WIN');
      expect(isolatedRes.cohortRetention.rejectedEvents.missingOrMalformedRequiredField).toBe(0);
    });

    it('R6 P1-1 + P1-2 + P1-3：跨标签 storage 确认唤醒原曝光页、60m/24h 首次曝光与等号边界、管理端 v2 校验与服务端 Zod Schema 100% 差分一致', async () => {
      // 1) R6 P1-3 差分契约：每项非法变异在服务端 runtimeExperimentsV2ConfigSchema 与管理端 assertNativeV2ConfigForManagement 均一致拒绝
      const validV2 = makeValidActiveL1V2('ab', 'r002');
      const mutations: Array<{ name: string; mutate: (cfg: typeof validV2) => void }> = [
        {
          name: 'scenarioOverrides.ai_risk.href 白名单外地址',
          mutate: (c) => {
            c.experiments.ipsteady_promo.control.scenarioOverrides = {
              ai_risk: { href: 'https://evil.example.com/?c=ipqc' as typeof c.experiments.ipsteady_promo.control.href },
            };
          },
        },
        {
          name: 'promo.control.placement 非法枚举',
          mutate: (c) => {
            (c.experiments.ipsteady_promo.control as Record<string, unknown>).placement = 'top_banner';
          },
        },
        {
          name: 'promo off/all 残留 r006',
          mutate: (c) => {
            c.experiments.ipsteady_promo.mode = 'off';
            c.experiments.ipsteady_promo.triggerMode = 'all';
            c.experiments.ipsteady_promo.runId = 'r006';
          },
        },
        {
          name: 'promo.control 未注册多余键',
          mutate: (c) => {
            (c.experiments.ipsteady_promo.control as Record<string, unknown>).injectedExtra = 'nope';
          },
        },
      ];
      for (const m of mutations) {
        const clone = structuredClone(validV2);
        m.mutate(clone);
        const serverParsed = runtimeExperimentsV2ConfigSchema.safeParse(clone);
        expect(serverParsed.success, `server should reject ${m.name}`).toBe(false);
        expect(
          () => assertNativeV2ConfigForManagement({ ...clone, sourceSchemaVersion: 'v2' }),
          `management should reject ${m.name}`,
        ).toThrow();
      }

      // 2) R6 P1-2：+59m / 60m 等号边界 / +90m 首次曝光 / 24h 等号边界
      const t0 = Date.parse('2026-12-26T10:00:00+08:00');
      const M = 60_000;
      const H = 60 * M;
      const hbSpec = validV2.experiments.home_baseline;
      const lock = makeSerializedLockRunner();

      const setupConfirmedCohort = async () => {
        const st = new MemoryStorage();
        await enrollL1Cohort({
          spec: hbSpec,
          eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: st },
          snapshotEntry: makeSnapshotEntry(new Date(t0).toISOString()),
          sender: async () => ({ confirmed: true }),
          nowMs: t0,
          randomFn: () => 0.8,
          lockRunner: lock,
        });
        return st;
      };

      // +59m 首次曝光 + 点击 -> promo_view:['60m'], promo_click:['60m','24h']
      const st59 = await setupConfirmedCohort();
      expect(await markPromoViewAfterEnrollment({ spec: hbSpec, viewDedupKey: 'k59', observedAtMs: t0 + 59 * M, storage: st59, lockRunner: lock })).toBe(true);
      expect(await recordL1GuardrailEvent({ spec: hbSpec, kind: 'promo_view', viewDedupKey: 'k59', eventOccurredAtMs: t0 + 59 * M, nowMs: t0 + 59 * M, optedOut: false, storage: st59, sender: async () => ({ confirmed: true }), lockRunner: lock })).toEqual(['60m']);
      expect(await recordL1GuardrailEvent({ spec: hbSpec, kind: 'promo_click', viewDedupKey: 'k59', nowMs: t0 + 59 * M + 1000, optedOut: false, storage: st59, sender: async () => ({ confirmed: true }), lockRunner: lock })).toEqual(['60m', '24h']);

      // === 60m 精确边界：promo_view 不发，但保留 24h 点击资格；点击只发 ['24h']
      const st60 = await setupConfirmedCohort();
      expect(await markPromoViewAfterEnrollment({ spec: hbSpec, viewDedupKey: 'k60', observedAtMs: t0 + 60 * M, storage: st60, lockRunner: lock })).toBe(true);
      expect(await recordL1GuardrailEvent({ spec: hbSpec, kind: 'promo_view', viewDedupKey: 'k60', eventOccurredAtMs: t0 + 60 * M, nowMs: t0 + 60 * M, optedOut: false, storage: st60, sender: async () => ({ confirmed: true }), lockRunner: lock })).toEqual([]);
      expect(await recordL1GuardrailEvent({ spec: hbSpec, kind: 'promo_click', viewDedupKey: 'k60', nowMs: t0 + 60 * M + 1000, optedOut: false, storage: st60, sender: async () => ({ confirmed: true }), lockRunner: lock })).toEqual(['24h']);

      // +90m 首次曝光 + 点击 -> promo_view:[], 但 24h 点击准确上报 ['24h']！
      const st90 = await setupConfirmedCohort();
      expect(await markPromoViewAfterEnrollment({ spec: hbSpec, viewDedupKey: 'k90', observedAtMs: t0 + 90 * M, storage: st90, lockRunner: lock })).toBe(true);
      expect(await recordL1GuardrailEvent({ spec: hbSpec, kind: 'promo_view', viewDedupKey: 'k90', eventOccurredAtMs: t0 + 90 * M, nowMs: t0 + 90 * M, optedOut: false, storage: st90, sender: async () => ({ confirmed: true }), lockRunner: lock })).toEqual([]);
      expect(await recordL1GuardrailEvent({ spec: hbSpec, kind: 'promo_click', viewDedupKey: 'k90', nowMs: t0 + 91 * M, optedOut: false, storage: st90, sender: async () => ({ confirmed: true }), lockRunner: lock })).toEqual(['24h']);

      // === 24h 精确边界：曝光资格与点击均拒收
      const st24h = await setupConfirmedCohort();
      expect(await markPromoViewAfterEnrollment({ spec: hbSpec, viewDedupKey: 'k24h', observedAtMs: t0 + 24 * H, storage: st24h, lockRunner: lock })).toBe(false);
      expect(await recordL1GuardrailEvent({ spec: hbSpec, kind: 'promo_click', viewDedupKey: 'k24h', nowMs: t0 + 24 * H, optedOut: false, storage: st24h, sender: async () => ({ confirmed: true }), lockRunner: lock })).toEqual([]);

      // 3) R6 P1-1：跨标签确认（不触发同模块内存监听器，仅写入共享存储并向原页派发 storage 事件）-> 原页必须自动唤醒补记曝光并放行后续点击！
      vi.useFakeTimers();
      try {
        vi.setSystemTime(t0);
        setActiveRuntimeConfig(validV2);
        const sharedSt = new MemoryStorage();
        const storageListeners = new Set<(e: StorageEvent) => void>();
        const origWindow = globalThis.window;
        const origDoc = globalThis.document;
        const origIO = globalThis.IntersectionObserver;
        const origNav = globalThis.navigator;
        const ioRef: { cb: ((entries: Array<{ intersectionRatio: number }>) => void) | null } = { cb: null };
        class MockIO {
          constructor(cb: (entries: Array<{ intersectionRatio: number }>) => void) {
            ioRef.cb = cb;
          }
          observe() {}
          disconnect() {}
        }
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            userAgent: 'Mozilla/5.0 Chrome/130.0.0.0',
            locks: {
              request: async (_name: string, optsOrCb: unknown, maybeCb?: (l: unknown) => Promise<unknown>) => {
                const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as (l: unknown) => Promise<unknown>;
                const r = await lock(_name, () => cb({}));
                return r.acquired ? r.value : undefined;
              },
            },
          },
        });
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: {
            localStorage: sharedSt,
            scrollY: 600,
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: (ev: string, fn: (e: StorageEvent) => void) => {
              if (ev === 'storage') storageListeners.add(fn);
            },
            removeEventListener: (ev: string, fn: (e: StorageEvent) => void) => {
              if (ev === 'storage') storageListeners.delete(fn);
            },
          },
        });
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          value: { hidden: false, addEventListener() {}, removeEventListener() {} },
        });
        Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: MockIO });

        try {
          // 标签 A 入组占位（pending）
          await enrollL1Cohort({
            spec: hbSpec,
            eligibility: { page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete', error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage: sharedSt },
            snapshotEntry: makeSnapshotEntry(new Date(t0).toISOString()),
            sender: async () => ({ confirmed: false }),
            nowMs: t0,
            randomFn: () => 0.8,
            lockRunner: lock,
          });
          await vi.advanceTimersByTimeAsync(2000);
          const cleanupCross = createPromoViewTracker({
            element: { isConnected: true } as unknown as HTMLElement,
            page: 'home',
            placement: 'after_card',
            effectiveStyle: 'compact',
            scenarioId: 'general_risk',
            mode: 'self',
            trigger: 'risk_score',
            creative: 'v4',
            destination: 'home',
            viewDedupKey: 'promo-cross-tab-key',
            sendEvent: () => {},
          });
          ioRef.cb?.([{ intersectionRatio: 0.8 }]);
          await vi.advanceTimersByTimeAsync(1100);
          expect(storageListeners.size).toBe(1);
          expect(readRetentionCohort(sharedSt)?.postEnrollPromoViewKeys ?? []).not.toContain('promo-cross-tab-key');

          // 模拟另一独立标签 B 后台确认入组并仅写入共享存储 + 派发浏览器 storage 事件（完全不调本模块 cohortListeners！）
          const rawRec = JSON.parse(sharedSt.getItem(RETENTION_COHORT_STORAGE_KEY)!);
          rawRec.enroll.state = 'confirmed';
          delete rawRec.enroll.dedupeKey;
          sharedSt.setItem(RETENTION_COHORT_STORAGE_KEY, JSON.stringify(rawRec));
          for (const fn of [...storageListeners]) {
            fn({ key: RETENTION_COHORT_STORAGE_KEY } as StorageEvent);
          }
          await vi.advanceTimersByTimeAsync(50);

          expect(readRetentionCohort(sharedSt)?.postEnrollPromoViewKeys ?? []).toContain('promo-cross-tab-key');
          // 确认后自动注销 storage 监听器，避免内存泄漏
          expect(storageListeners.size).toBe(0);
          const clickAfterCrossTab = await recordL1GuardrailEvent({
            spec: hbSpec,
            kind: 'promo_click',
            viewDedupKey: 'promo-cross-tab-key',
            nowMs: Date.now(),
            optedOut: false,
            storage: sharedSt,
            sender: async () => ({ confirmed: true }),
            lockRunner: lock,
          });
          expect(clickAfterCrossTab).toEqual(['60m', '24h']);
          cleanupCross();
        } finally {
          Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow });
          Object.defineProperty(globalThis, 'document', { configurable: true, value: origDoc });
          Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: origIO });
          Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
          setActiveRuntimeConfig(null);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('Gate B R7 全部 3 项 P1 与 P2 专项回归（链接白名单并集全量一致、指标窗口组合校验、BigInt 1pp 精确边界、公开报告缺口可诊断性）', () => {
    it('R7 P1-1 + P1-2 + P1-3 + P2：服务端/报表链接白名单并集 100% 一致、next_scan_fail:24h 接收端与统计端/CLI 均拒收、3/200 对 5/200 精确 1pp 边界不误杀、公开报告与 Markdown 输出脱敏缺口明细', { timeout: 30_000 }, () => {
      // 1) R7 P1-1：对服务端 ALLOWED_IPSTEADY_HREFS 与两项历史错链的并集逐项检查主链接和嵌套 scenarioOverrides.ai_risk.href
      const validV2 = makeValidActiveL1V2('ab', 'r002');
      const unionHrefs = Array.from(
        new Set([
          ...ALLOWED_IPSTEADY_HREFS,
          'https://ipsteady.com/guides/static-vs-rotating-residential-ip?c=ipqc',
          'https://ipsteady.com/use-cases/social-media?c=ipqc',
          'https://evil.example.com/?c=ipqc',
        ]),
      );
      for (const href of unionHrefs) {
        for (const place of ['main', 'override'] as const) {
          const cfg = structuredClone(validV2);
          if (place === 'main') {
            (cfg.experiments.ipsteady_promo.control as Record<string, unknown>).href = href;
          } else {
            cfg.experiments.ipsteady_promo.control.scenarioOverrides = {
              ai_risk: { href: href as typeof cfg.experiments.ipsteady_promo.control.href },
            };
          }
          const serverOk = runtimeExperimentsV2ConfigSchema.safeParse(cfg).success;
          let mgmtOk = true;
          try {
            assertNativeV2ConfigForManagement({ ...cfg, sourceSchemaVersion: 'v2' });
          } catch {
            mgmtOk = false;
          }
          expect(mgmtOk, `href=${href} (${place}) server=${serverOk} vs mgmt=${mgmtOk}`).toBe(serverOk);
        }
      }

      // 2) R7 P1-2：接收端 payload.ts 与统计端均按 (guardrail_kind, guardrail_window) 合法组合校验
      const baseGuardPayload = {
        experiment: 'home_baseline_ab_r002',
        arm: 'variant',
        cohort_day: '2026-12-26',
        cohort_hour: '00',
        browser_group: 'chromium',
      };
      const baseDiagPayload = {
        experiment: 'home_baseline_ab_r002',
        arm: 'variant',
        cohort_day: '2026-12-26',
        event_type: 'guardrail',
        outcome: 'attempted',
      };
      expect(validateRetentionEventData('retention_guardrail', { ...baseGuardPayload, guardrail_kind: 'promo_click', guardrail_window: '24h' })).toBe(true);
      expect(validateRetentionEventData('retention_guardrail', { ...baseGuardPayload, guardrail_kind: 'promo_view', guardrail_window: '60m' })).toBe(true);
      expect(validateRetentionEventData('retention_guardrail', { ...baseGuardPayload, guardrail_kind: 'next_scan_fail', guardrail_window: '24h' })).toBe(false);
      expect(validateRetentionDiagEventData({ ...baseDiagPayload, guardrail_kind: 'promo_click', guardrail_window: '24h' })).toBe(true);
      expect(validateRetentionDiagEventData({ ...baseDiagPayload, guardrail_kind: 'promo_view', guardrail_window: '60m' })).toBe(true);
      expect(validateRetentionDiagEventData({ ...baseDiagPayload, guardrail_kind: 'next_scan_fail', guardrail_window: '24h' })).toBe(false);

      // 统计端：300 条 next_scan_fail:24h（业务+诊断同步错配）-> 必须 DATA_INVALID（绝不可被分流忽略并判 WIN）
      const runtimeV2 = { ...validV2, sourceSchemaVersion: 'v2' };
      runtimeV2.experiments.home_baseline.phase = 'reconciling';
      const spec = {
        id: 'home_baseline',
        name: 'L1 自动留作对照',
        runId: 'r002',
        runType: 'confirmatory',
        experimentKey: 'home_baseline_ab_r002',
        metricMode: 'cohort_day_retention',
        t0Iso: '2026-12-26T00:00:00+08:00',
        recruitStartDay: '2026-12-26',
        recruitEndDay: '2027-01-01',
        cohortScope: 'l1-r7-test',
        aaGatePassed: true,
        retentionWindowDays: 7,
        recruitWindowHours: 168,
        minDurationHours: 168,
        maxDurationHours: 360,
        cacheRetentionDays: 35,
        assignmentTtlHours: 672,
        earliestAssignmentAtIso: '2026-12-26T00:00:00+08:00',
        targetSamplePerArm: 3780,
        primary: { minimumBusinessLift: 0.01 },
        guardrails: CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT.home_baseline.map((id) => ({
          id,
          nonInferiorityMargin: 0.01,
          direction: id.includes('fail') || id.includes('disable') ? 'lower_is_better' : 'higher_is_better',
        })),
      };
      const tFrozen = Date.parse('2027-01-10T03:55:00+08:00');
      const enTs = Date.parse('2026-12-26T00:05:00+08:00');
      const rvTs = Date.parse('2026-12-27T01:00:00+08:00');
      const enrolls = ['control', 'variant'].flatMap((arm) =>
        Array.from({ length: 3780 }, (_, idx) => ({
          eventId: `r7-en-${arm}-${idx}`,
          ts: enTs,
          props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium' },
        })),
      );
      const revisits = [
        ...Array.from({ length: 189 }, (_, idx) => ({
          eventId: `r7-rv-c-${idx}`,
          ts: rvTs,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
        })),
        ...Array.from({ length: 300 }, (_, idx) => ({
          eventId: `r7-rv-v-${idx}`,
          ts: rvTs,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
        })),
      ];
      const baseGuardrails = ['promo_click', 'next_scan_fail', 'adjacent_task', 'adjacent_network_boost', 'adjacent_residential', 'adjacent_outbound', 'auto_disable'].flatMap((kind) => [
        ...Array.from({ length: kind === 'auto_disable' ? 0 : 10 }, (_, idx) => ({
          eventId: `r7-g-${kind}-c-${idx}`,
          ts: enTs + 60_000,
          props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
        ...Array.from({ length: 10 }, (_, idx) => ({
          eventId: `r7-g-${kind}-v-${idx}`,
          ts: enTs + 60_000,
          props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: kind, guardrail_window: '60m' },
        })),
      ]);
      const validDiags = [
        ...['control', 'variant'].flatMap((arm) =>
          Array.from({ length: 3780 }, () => ({ ts: enTs, props: { arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'enroll', outcome: 'attempted' } })),
        ),
        ...Array.from({ length: 189 }, () => ({ ts: rvTs, props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' } })),
        ...Array.from({ length: 300 }, () => ({ ts: rvTs, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'revisit', outcome: 'attempted' } })),
        ...baseGuardrails.map((g) => ({
          ts: g.ts,
          props: { arm: g.props.arm, experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: g.props.guardrail_kind, guardrail_window: g.props.guardrail_window },
        })),
      ];

      // 合法 promo_click:24h + promo_view:60m 不触发缺列/错配异常 -> 正常 WIN
      const validAuxRes = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: revisits,
          retention_guardrail: [
            ...baseGuardrails,
            { ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: 'promo_click', guardrail_window: '24h' } },
            { ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: 'promo_view', guardrail_window: '60m' } },
          ],
          retention_diag: [
            ...validDiags,
            { ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'promo_click', guardrail_window: '24h' } },
            { ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'promo_view', guardrail_window: '60m' } },
          ],
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(validAuxRes.cohortRetention.verdict).toBe('WIN');

      // 非法 next_scan_fail:24h（业务+诊断同步错配 300 条）-> 必须 DATA_INVALID
      const bad24hGuard = Array.from({ length: 300 }, () => ({
        ts: enTs + 60_000,
        props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: 'next_scan_fail', guardrail_window: '24h' },
      }));
      const bad24hDiag = Array.from({ length: 300 }, () => ({
        ts: enTs + 60_000,
        props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'next_scan_fail', guardrail_window: '24h' },
      }));
      const bad24hRes = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: revisits,
          retention_guardrail: [...baseGuardrails, ...bad24hGuard],
          retention_diag: [...validDiags, ...bad24hDiag],
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      expect(bad24hRes.cohortRetention.verdict).toBe('DATA_INVALID');
      expect(bad24hRes.cohortRetention.rejectedEvents.missingOrMalformedRequiredField).toBe(600);

      // 3) R7 P1-3：BigInt 精确 1pp 边界（3/200 对 5/200 与 4/200 对 6/200 恰 1.00pp 均通过，2/200 对 5/200 1.50pp 必拦截）
      const runRevGapCase = (gapC: number, gapV: number) =>
        evaluateCohortRetentionExperiment({
          experimentKey: spec.experimentKey,
          runId: spec.runId,
          recruitStartDay: spec.recruitStartDay,
          recruitEndDay: spec.recruitEndDay,
          cutoffMs: tFrozen - 5 * 60_000,
          isFrozen: true,
          minimumBusinessLift: 0.01,
          targetSamplePerArm: 3780,
          enrollEvents: enrolls,
          revisitEvents: [
            ...Array.from({ length: 200 - gapC }, () => ({
              ts: rvTs,
              props: { arm: 'control', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
            })),
            ...Array.from({ length: 200 - gapV }, () => ({
              ts: rvTs,
              props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', day_bucket: 'd1', complete_day_delta: '1', revisit_surface: 'home', browser_group: 'chromium' },
            })),
          ],
          guardrails: makePassingGuardrails(3780),
          expiredUnknownDiagnostics: makeCompleteDiag(3780, 3780, 200, 200, 990, 1033, 0, 0),
          runtimeConfig: runtimeV2,
        });

      expect(runRevGapCase(3, 5).diagnosticsSummary.revisit.status).toBe('OK');
      expect(runRevGapCase(4, 6).diagnosticsSummary.revisit.status).toBe('OK');
      const gap15pp = runRevGapCase(2, 5);
      expect(gap15pp.diagnosticsSummary.revisit.status).toBe('UNEXPLAINED_DROP');
      expect(gap15pp.verdict).toBe('DATA_INVALID');

      // 4) R7 P2：公开报告与 Markdown 输出脱敏后的异常护栏诊断明细（不再只报 AVAILABLE/HEALTHY）
      const drop300Rep = evaluateCohortRetentionForReport(
        spec,
        {
          retention_enroll: enrolls,
          retention_revisit: revisits,
          retention_guardrail: baseGuardrails,
          retention_diag: [
            ...validDiags,
            ...Array.from({ length: 300 }, () => ({
              ts: enTs + 60_000,
              props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' },
            })),
          ],
        },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      const rawDropReport = {
        schemaVersion: SCHEMA_VERSION,
        demo: false,
        mode: 'incremental',
        runStatus: 'GATE_FAIL',
        scheduledWindowKey: '2027-01-10-0355',
        revision: 1,
        scheduledRunMs: tFrozen,
        actualRunMs: tFrozen,
        windows: computeWindows(tFrozen, Date.parse(spec.t0Iso), 5, 3),
        experiments: [drop300Rep],
      };
      const pubDrop = buildSanitizedPublicReport(rawDropReport);
      const flagged = pubDrop.experiments[0].gate0.diagnostics.byEventType.guardrail.flaggedGuardrails;
      expect(flagged).toBeDefined();
      expect(flagged[0].id).toBe('l1_next_scan_fail_60m');
      expect(flagged[0].status).toBe('UNEXPLAINED_DROP');
      expect(flagged[0].variantUnexplainedDrop).toBe(300);
      // 闭环 R8 P2：汇总缺口与明细一致，不再出现汇总 0 与明细 300 冲突！
      expect(pubDrop.experiments[0].gate0.diagnostics.byEventType.guardrail.variantUnexplainedDrop).toBe(300);
      expect(pubDrop.experiments[0].gate0.diagnostics.byEventType.guardrail.controlUnexplainedDrop).toBe(0);
      const md = renderExperimentMarkdownReport(rawDropReport);
      expect(md).toContain('guardrail=UNEXPLAINED_DROP');
      expect(md).toContain('l1_next_scan_fail_60m=UNEXPLAINED_DROP');

      // 5) 闭环 R8 P1 + P2：公开诊断跨字段联动抑制 + 汇总缺口一致性 + 真实增量 CLI --write 读回 JSON 验证
      const guardMinusFailV = baseGuardrails.filter(
        (g) => !(g.props.guardrail_kind === 'next_scan_fail' && g.props.arm === 'variant'),
      );
      const diagsMinusFailV = validDiags.filter(
        (d) =>
          !(
            d.props.event_type === 'guardrail' &&
            'guardrail_kind' in d.props &&
            d.props.guardrail_kind === 'next_scan_fail' &&
            d.props.arm === 'variant'
          ),
      );

      // 真实增量 CLI --write 读回公开 JSON + Markdown 工具
      const r8CliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1-r8-public-cli-'));
      tempDirs.push(r8CliDir);
      const r8Rt = path.join(r8CliDir, 'runtime.json');
      const r8Reg = path.join(r8CliDir, 'registry.json');
      const r8Mock = path.join(r8CliDir, 'mock-umami.cjs');
      fs.writeFileSync(r8Rt, JSON.stringify(runtimeV2, null, 2));
      fs.writeFileSync(r8Reg, JSON.stringify({ experiments: [spec], snapshots: [] }, null, 2));
      fs.writeFileSync(
        r8Mock,
        `const fixedNow = ${tFrozen}; Date.now = () => fixedNow; globalThis.fetch = async () => Response.json({ page: 1, count: 0, data: [], isCapped: false, visits: { value: 9000 }, visitors: { value: 7800 }, pageviews: { value: 12000 } });`,
      );
      const r8CutoffMs = tFrozen - 5 * 60_000;
      const r8Buckets = buildHourlyBuckets(Date.parse(spec.t0Iso), r8CutoffMs);
      const r8ReqEvNames = collectRequiredEventsForSpecs([spec]);
      const runR8WriteCli = (label: string, buckets: Record<string, Array<{ ts: number; props: Record<string, string> }>>) => {
        const subDir = path.join(r8CliDir, label);
        const homeDir = path.join(subDir, 'home');
        const cacheDir = path.join(homeDir, '.cache', 'ipqc-ab');
        const repDir = path.join(subDir, 'reports');
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.mkdirSync(repDir, { recursive: true });
        atomicWriteJson(path.join(cacheDir, `drift-state-${spec.cohortScope}.json`), {
          lastDriftCheckAt: tFrozen,
          driftInvalidated: false,
          invalidatedEvents: [],
          repairEpochs: {},
          lastDriftAlerts: [],
        });
        for (const evName of r8ReqEvNames) {
          const list = buckets[evName] ?? [];
          for (const b of r8Buckets) {
            const slice = list
              .filter((e) => e.ts >= b.effectiveStartMs && e.ts < b.fullBucketEndMs)
              .map((e, i) => ({ eventId: `${label}-${evName}-${b.effectiveStartMs}-${i}`, sessionKey: `sk-${label}-${evName}-${i}`, ts: e.ts, props: e.props }));
            const fp = bucketCacheFilePath(cacheDir, {
              websiteId: DEFAULT_UMAMI_WEBSITE_ID,
              cohortScope: spec.cohortScope,
              eventName: evName,
              effectiveStartMs: b.effectiveStartMs,
              fullBucketEndMs: b.fullBucketEndMs,
            });
            atomicWriteJson(fp, {
              state: 'sealed',
              repairedEpoch: 0,
              queryVersion: QUERY_VERSION,
              schemaVersion: SCHEMA_VERSION,
              effectiveStartMs: b.effectiveStartMs,
              fullBucketEndMs: b.fullBucketEndMs,
              cohortScope: spec.cohortScope,
              events: slice,
              reconciledCount: slice.length,
            });
          }
        }
        const res = spawnSync(
          'node',
          ['-r', r8Mock, 'scripts/ab-report.mjs', '--mode', 'incremental', '--window-end', '2027-01-10T03:55:00+08:00', '--revise', '--write', '--runtime-config', r8Rt],
          {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: { ...process.env, HOME: homeDir, UMAMI_API_TOKEN: 'dummy-offline-token', IPQC_AB_REGISTRY_PATH: r8Reg, IPQC_AB_REPORTS_DIR: repDir },
          },
        );
        expect(res.status).toBe(0);
        const files = fs.readdirSync(repDir);
        const jsonFile = files.find((f) => f.endsWith('.json') && !f.includes('raw'));
        const mdFile = files.find((f) => f.endsWith('.md'));
        expect(jsonFile).toBeTruthy();
        expect(mdFile).toBeTruthy();
        const pubJson = JSON.parse(fs.readFileSync(path.join(repDir, jsonFile!), 'utf8'));
        const pubMd = fs.readFileSync(path.join(repDir, mdFile!), 'utf8');
        return { pubJson, pubMd };
      };

      // CLI 读回 1：300 缺口 -> 汇总 300 与明细 300 严格一致
      const cli300 = runR8WriteCli('drop300', {
        retention_enroll: enrolls,
        retention_revisit: revisits,
        retention_guardrail: baseGuardrails,
        retention_diag: [
          ...validDiags,
          ...Array.from({ length: 300 }, () => ({
            ts: enTs + 60_000,
            props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' },
          })),
        ],
      });
      const cli300G = cli300.pubJson.experiments[0].gate0.diagnostics.byEventType.guardrail;
      expect(cli300G.status).toBe('UNEXPLAINED_DROP');
      expect(cli300G.controlUnexplainedDrop).toBe(0);
      expect(cli300G.variantUnexplainedDrop).toBe(300);
      expect(cli300G.flaggedGuardrails[0].variantUnexplainedDrop).toBe(300);

      // CLI 读回 2（反例 A）：B 臂业务=1(<5)、尝试=101、过期=10、缺口=90 -> 阻断 101-10-90=1 反推，B 臂明细与汇总全部联动抑制
      const cliCaseA = runR8WriteCli('caseA', {
        retention_enroll: enrolls,
        retention_revisit: revisits,
        retention_guardrail: [
          ...guardMinusFailV,
          { ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' } },
        ],
        retention_diag: [
          ...diagsMinusFailV,
          ...Array.from({ length: 101 }, () => ({ ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' } })),
          ...Array.from({ length: 10 }, () => ({ ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'expired_unknown', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' } })),
        ],
      });
      const cliAG = cliCaseA.pubJson.experiments[0].gate0.diagnostics.byEventType.guardrail;
      const fgA = cliAG.flaggedGuardrails.find((x: { id: string }) => x.id === 'l1_next_scan_fail_60m');
      expect(fgA.status).toBe('UNEXPLAINED_DROP');
      expect(fgA.variantAttempted).toBe('已抑制');
      expect(fgA.variantExpiredUnknown).toBe('已抑制');
      expect(fgA.variantUnexplainedDrop).toBe('已抑制');
      expect(fgA.variantExpiredRate).toBeNull();
      expect(cliAG.variantAttempted).toBe('已抑制');
      expect(cliAG.variantExpiredUnknown).toBe('已抑制');
      expect(cliAG.variantUnexplainedDrop).toBe('已抑制');
      expect(cliCaseA.pubMd).toContain('l1_next_scan_fail_60m=UNEXPLAINED_DROP(缺口 0/已抑制)');

      // CLI 读回 3（反例 B）：B 臂业务=10、尝试=11、过期=0、缺口=1(<5) -> 阻断 11-10-0=1 反推
      const cliCaseB = runR8WriteCli('caseB', {
        retention_enroll: enrolls,
        retention_revisit: revisits,
        retention_guardrail: baseGuardrails,
        retention_diag: [
          ...validDiags,
          { ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' } },
        ],
      });
      const cliBG = cliCaseB.pubJson.experiments[0].gate0.diagnostics.byEventType.guardrail;
      const fgB = cliBG.flaggedGuardrails.find((x: { id: string }) => x.id === 'l1_next_scan_fail_60m');
      expect(fgB.status).toBe('UNEXPLAINED_DROP');
      expect(fgB.variantAttempted).toBe('已抑制');
      expect(fgB.variantExpiredUnknown).toBe('已抑制');
      expect(fgB.variantUnexplainedDrop).toBe('已抑制');
      expect(cliBG.variantAttempted).toBe('已抑制');
      expect(cliBG.variantUnexplainedDrop).toBe('已抑制');

      // CLI 读回 4（反例 C）：B 臂业务=1(<5)、尝试=101、过期=0、缺口=100 -> 与反例 A 一致联动抑制，绝不泄露可反推计数
      const cliCaseC = runR8WriteCli('caseC', {
        retention_enroll: enrolls,
        retention_revisit: revisits,
        retention_guardrail: [
          ...guardMinusFailV,
          { ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', cohort_hour: '00', browser_group: 'chromium', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' } },
        ],
        retention_diag: [
          ...diagsMinusFailV,
          ...Array.from({ length: 101 }, () => ({ ts: enTs + 60_000, props: { arm: 'variant', experiment: spec.experimentKey, cohort_day: '2026-12-26', event_type: 'guardrail', outcome: 'attempted', guardrail_kind: 'next_scan_fail', guardrail_window: '60m' } })),
        ],
      });
      const cliCG = cliCaseC.pubJson.experiments[0].gate0.diagnostics.byEventType.guardrail;
      const fgC = cliCG.flaggedGuardrails.find((x: { id: string }) => x.id === 'l1_next_scan_fail_60m');
      expect(fgC.status).toBe('UNEXPLAINED_DROP');
      expect(fgC.variantAttempted).toBe('已抑制');
      expect(fgC.variantUnexplainedDrop).toBe('已抑制');
      expect(cliCG.variantAttempted).toBe('已抑制');
      expect(cliCG.variantUnexplainedDrop).toBe('已抑制');

      // 反例 D：真实零缺口保持精确 0；缺失诊断保持未计算（绝不回填 0）
      const zeroGapPub = buildSanitizedPublicReport({ ...rawDropReport, experiments: [validAuxRes] });
      expect(zeroGapPub.experiments[0].gate0.diagnostics.byEventType.guardrail.controlUnexplainedDrop).toBe(0);
      expect(zeroGapPub.experiments[0].gate0.diagnostics.byEventType.guardrail.variantUnexplainedDrop).toBe(0);
      const missingDiagRep = evaluateCohortRetentionForReport(
        spec,
        { retention_enroll: enrolls, retention_revisit: revisits, retention_guardrail: baseGuardrails, retention_diag: [] },
        { scheduledRunMs: tFrozen, runtimeConfig: runtimeV2 },
      );
      const missingDiagPub = buildSanitizedPublicReport({ ...rawDropReport, experiments: [missingDiagRep] });
      expect(missingDiagPub.experiments[0].gate0.diagnostics.byEventType.guardrail.status).toBe('MISSING');
      expect(missingDiagPub.experiments[0].gate0.diagnostics.byEventType.guardrail.variantUnexplainedDrop ?? null).toBeNull();
    });
  });
});

it('跨过招募末日才拿到锁的首次入组不能写入次日队列', async () => {
  const spec = makeValidActiveL1V2('aa').experiments.home_baseline;
  const cutoff = Date.parse('2026-12-29T00:00:00+08:00');
  const storage = new MemoryStorage();
  const sender = vi.fn(async () => ({ confirmed: true }));
  const clock = vi.spyOn(Date, 'now').mockReturnValue(cutoff - 1);
  try {
    const lockRunner: StrictLockRunner = async (_name, run) => {
      clock.mockReturnValue(cutoff + 3);
      return { acquired: true, value: await run() };
    };
    const result = await enrollL1Cohort({
      spec, lockRunner, sender, nowMs: cutoff - 1, snapshotEntry: null,
      eligibility: {
        page: 'home', mode: 'self', restoredFromCache: false, phase: 'complete',
        error: null, reportFailure: null, report: makeValidReport(), optedOut: false, storage,
      },
    });
    expect(result.status).toBe('not_recruiting');
    expect(sender).not.toHaveBeenCalled();
    expect(readRetentionCohort(storage)).toBeNull();
  } finally {
    clock.mockRestore();
  }
});
