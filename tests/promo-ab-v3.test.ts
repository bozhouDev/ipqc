import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as getV1V2 } from '@/app/api/experiments/route';
import { GET as getPromoAb, PUT as putPromoAb } from '@/app/api/experiments/promo-ab/route';
import {
  IpsteadyPromo,
  resetIpsteadyPromoViewDedupForTests,
} from '@/components/ui/IpsteadyPromo';
import {
  resetEntryTrialStateForTests,
  setActiveRuntimeConfig,
} from '@/lib/analytics/entry-trial';
import { resetAnalyticsIdempotencyStoreForTests } from '@/lib/analytics/idempotency';
import {
  isPromoAbDiagEventName,
  isPromoAbEventName,
  validatePromoAbDiagEventData,
  validatePromoAbEventData,
} from '@/lib/analytics/payload';
import { handleUmamiProxyRequest } from '@/lib/analytics/proxy-handler';
import {
  ensurePromoAbEnrolled,
  formatShanghaiDayAndHour,
  PROMO_AB_BLOCKED_EXPS_KEY,
  PROMO_AB_CLIENT_RETRY_WINDOW_MS,
  PROMO_AB_COHORT_STORAGE_KEY,
  PROMO_AB_WINDOW_60M_MS,
  readPromoAbCohort,
  recordPromoAbOutcome,
  resolvePromoAbPresentation,
} from '@/lib/analytics/promo-ab-cohort';
import {
  resetPromoAbRuntimeForTests,
  setPromoAbRuntimeOverrideForTests,
} from '@/lib/analytics/promo-ab-runtime';
import { RETENTION_COHORT_STORAGE_KEY } from '@/lib/analytics/retention-cohort';
import * as useEntryTrialMod from '@/lib/analytics/use-entry-trial';
import * as usePromoAbMod from '@/lib/analytics/use-promo-ab';
import {
  BIG_SWING_VARIANT_ARM_SPEC,
  buildDefaultPromoAbV3Config,
  buildPromoBigSwingConfig,
  buildPromoCtaUiConfig,
  DEFAULT_PROMO_AB_ARM_SPEC,
  promoAbV3ConfigSchema,
} from '@/lib/experiments/promo-ab-schema';
import {
  applyBigSwingPromoVariant,
  IPSTEADY_SCENARIO_IDS,
  resolveIpsteadyPromoDecision,
  type IpsteadyPromoPage,
} from '@/lib/promo/ipsteady-scenarios';
import {
  getPromoAbV3Config,
  resetPromoAbV3StoreCache,
  writePromoAbV3Config,
} from '@/lib/experiments/promo-ab-store';
import {
  buildDefaultRuntimeV2Config,
  buildHomeBaselineAaConfig,
  buildV4PriceBaselineConfig,
  buildDefaultRuntimeConfig,
  V4_PRICE_BASELINE_PROMO_PARAMS,
} from '@/lib/experiments/schema';
import {
  resetExperimentsStoreCache,
  resolvePromoAbV3ConfigPath,
  rollbackV2ToV1Config,
  writeRuntimeExperimentsConfig,
  writeRuntimeExperimentsV2Config,
} from '@/lib/experiments/store';
import type { StorageLike } from '@/lib/probes/history';
import { sanitizeEventForCache } from '../scripts/lib/ab/cache.mjs';
import { evaluatePromoAbExperiment } from '../scripts/lib/ab/promo-ab-stats.mjs';

const tempDirs: string[] = [];

function makeTempCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-promo-ab-v3-'));
  tempDirs.push(dir);
  return dir;
}

function makeMemoryStorage(): StorageLike & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function seedStandingV2WithL1(env: Record<string, string>, l1Active: boolean) {
  const baseV1 = buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: true });
  writeRuntimeExperimentsConfig(baseV1, { expectedVersion: 1, env });
  const v2Base = buildDefaultRuntimeV2Config();
  v2Base.experiments.ipsteady_promo = baseV1.experiments.ipsteady_promo;
  v2Base.version = baseV1.version + 1;
  const migrated = writeRuntimeExperimentsV2Config(v2Base, {
    expectedVersion: baseV1.version,
    allowInitialMigration: true,
    env,
  });
  if (!l1Active) return migrated;
  const l1Cfg = buildHomeBaselineAaConfig(migrated, {
    runId: 'r001',
    recruitStartDay: '2026-12-25',
    recruitEndDay: '2026-12-27',
  });
  return writeRuntimeExperimentsV2Config(l1Cfg, {
    expectedVersion: migrated.version,
    env,
  });
}

function makeEligibleReport(score = 70) {
  return {
    ip: '198.51.100.10',
    ipVersion: 4,
    isPrivate: false,
    queriedAt: '2027-01-05T02:00:00.000Z',
    ipType: 'residential',
    ipTypeConfidence: 'high',
    ipTypeLabel: '住宅 IP',
    geo: {
      primary: { countryCode: 'US', countryName: '美国', region: 'CA', city: 'LA' },
      sources: [],
      consistent: true,
      discrepancies: [],
    },
    asn: { asn: 7922, org: 'Comcast', type: 'isp' },
    dnsbl: { checked: 0, listed: 0, listings: [], status: 'clean' },
    flags: {
      isProxy: false,
      isVpn: false,
      isTor: false,
      isDatacenter: false,
      isAbuser: false,
      isBogon: false,
      isMobile: false,
      isSatellite: false,
    },
    score: { value: score, grade: 'B', label: '良好', tone: 'tier4', summary: 'ok', breakdown: [] },
    dataFreshness: { degraded: false, sources: [] },
  } as any;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetExperimentsStoreCache();
  resetPromoAbV3StoreCache();
  resetPromoAbRuntimeForTests();
  resetEntryTrialStateForTests();
  resetIpsteadyPromoViewDedupForTests();
  resetAnalyticsIdempotencyStoreForTests();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('promo-ab-v3 Schema、独立存储、API 与回滚防复活（P0-8 / P1-1）', () => {
  it('Schema 强约束 AB 必须互异、AA 必须同构，拒绝非法日期与 runId', () => {
    const validAa = buildPromoCtaUiConfig({
      mode: 'aa',
      runId: 'r001',
      recruitStartDay: '2027-01-05',
      recruitEndDay: '2027-01-07',
    });
    expect(promoAbV3ConfigSchema.safeParse(validAa).success).toBe(true);

    const validAb = buildPromoCtaUiConfig({
      mode: 'ab',
      runId: 'r002',
      recruitStartDay: '2027-01-08',
      recruitEndDay: '2027-01-21',
    });
    expect(promoAbV3ConfigSchema.safeParse(validAb).success).toBe(true);

    const badAbSame = structuredClone(validAb);
    badAbSame.active!.variant.ctaEmphasis = 'default';
    expect(promoAbV3ConfigSchema.safeParse(badAbSame).success).toBe(false);

    const badAaDiff = structuredClone(validAa);
    badAaDiff.active!.variant.ctaEmphasis = 'solid_accent';
    expect(promoAbV3ConfigSchema.safeParse(badAaDiff).success).toBe(false);

    const badDate = structuredClone(validAb);
    badDate.active!.recruitEndDay = '2027-01-01';
    expect(promoAbV3ConfigSchema.safeParse(badDate).success).toBe(false);

    const badRunId = structuredClone(validAb);
    badRunId.active!.runId = 'bad';
    expect(promoAbV3ConfigSchema.safeParse(badRunId).success).toBe(false);
  });

  it('v2 中 L1 活跃时强制 excludeActiveL1Cohort=true；v3 损坏只让 /promo-ab 返 503，绝不破坏 v1/v2', async () => {
    const cacheDir = makeTempCache();
    const env = { IPQC_CACHE_DIR: cacheDir };
    vi.stubEnv('IPQC_CACHE_DIR', cacheDir);
    const v2 = seedStandingV2WithL1(env, true);

    const badExclude = buildPromoCtaUiConfig({
      mode: 'ab',
      runId: 'r001',
      recruitStartDay: '2027-01-05',
      recruitEndDay: '2027-01-19',
      excludeActiveL1Cohort: false,
      baseV2Version: v2.version,
    });
    expect(() => writePromoAbV3Config(badExclude, { expectedVersion: 0, env })).toThrow(/excludeActiveL1Cohort/);

    const goodCfg = buildPromoCtaUiConfig({
      mode: 'ab',
      runId: 'r001',
      recruitStartDay: '2027-01-05',
      recruitEndDay: '2027-01-19',
      excludeActiveL1Cohort: true,
      baseV2Version: v2.version,
    });
    const written = writePromoAbV3Config(goodCfg, { expectedVersion: 0, env });
    expect(written.version).toBe(1);

    // 乐观锁冲突
    expect(() => writePromoAbV3Config(goodCfg, { expectedVersion: 0, env })).toThrow(/版本冲突/);

    // 正常 GET 200，PUT 405
    const okRes = await getPromoAb();
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.protocolVersion).toBe('promo-ab-v3');
    expect(okJson.config.active.runId).toBe('r001');
    expect((await putPromoAb()).status).toBe(405);

    // 人工写坏 v3 文件：/api/experiments/promo-ab 独立返 503，但 v1/v2 仍 200 健康！
    const v3Path = resolvePromoAbV3ConfigPath(env);
    fs.writeFileSync(v3Path, '{corrupt json', 'utf8');
    resetPromoAbV3StoreCache();
    expect((await getPromoAb()).status).toBe(503);
    expect((await getV1V2(new Request('https://ipqc.cc/api/experiments'))).status).toBe(200);
    expect((await getV1V2(new Request('https://ipqc.cc/api/experiments?v=2'))).status).toBe(200);
  });

  it('rollbackV2ToV1Config 在同一把全局锁内原子关闭 v3 文件，防止旧盘回滚后复活', () => {
    const cacheDir = makeTempCache();
    const env = { IPQC_CACHE_DIR: cacheDir };
    const v2 = seedStandingV2WithL1(env, true);
    const cfg = buildPromoCtaUiConfig({
      mode: 'ab',
      runId: 'r001',
      recruitStartDay: '2027-01-05',
      recruitEndDay: '2027-01-19',
      excludeActiveL1Cohort: true,
      baseV2Version: v2.version,
    });
    writePromoAbV3Config(cfg, { expectedVersion: 0, env });
    expect(getPromoAbV3Config({ forceReload: true, env }).config?.enabled).toBe(true);

    rollbackV2ToV1Config({ env, expectedVersion: v2.version });
    const after = getPromoAbV3Config({ forceReload: true, env });
    expect(after.config?.enabled).toBe(false);
    expect(after.config?.active).toBeNull();
    expect(after.config?.version).toBe(2);
  });
});

describe('promo-ab-v3 闭集事件校验与中继幂等去重（P0-3 / P0-4）', () => {
  it('payload 闭集校验 + /api/e 强制 dedupe_key 与 10m 防双写', async () => {
    expect(isPromoAbEventName('promo_ab_enroll')).toBe(true);
    expect(isPromoAbEventName('promo_ab_outcome')).toBe(true);
    expect(isPromoAbDiagEventName('promo_ab_diag')).toBe(true);

    const enrollData = {
      experiment: 'promo_cta_ui_ab_r001',
      arm: 'variant',
      cohort_day: '2027-01-05',
      cohort_hour: '09',
      viewport: 'mobile',
      browser_group: 'safari_ios',
    };
    expect(validatePromoAbEventData('promo_ab_enroll', enrollData)).toBe(true);
    expect(
      validatePromoAbEventData('promo_ab_outcome', {
        experiment: 'promo_cta_ui_ab_r001',
        arm: 'variant',
        cohort_day: '2027-01-05',
        cohort_hour: '09',
        outcome_kind: 'first_view',
        outcome_window: '24h',
        viewport: 'mobile',
      }),
    ).toBe(false);
    expect(
      validatePromoAbDiagEventData({
        experiment: 'promo_cta_ui_ab_r001',
        arm: 'control',
        cohort_day: '2027-01-05',
        cohort_hour: '09',
        event_type: 'outcome',
        outcome: 'expired_unknown',
        outcome_kind: 'first_any_click',
        outcome_window: '60m',
      }),
    ).toBe(true);

    const cfg = { base: 'https://umami.example', website: 'site-1' };
    const missingKeyRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'event', name: 'promo_ab_enroll', data: enrollData }),
      }),
      cfg,
    );
    expect(missingKeyRes.status).toBe(400);

    const fetcher = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, cache: 'tok_1' }), { status: 200 }),
    );
    const body = JSON.stringify({
      type: 'event',
      name: 'promo_ab_enroll',
      data: enrollData,
      dedupe_key: 'pae_0123456789abcdef',
    });
    const res1 = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
      cfg,
      fetcher,
    );
    const res2 = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
      cfg,
      fetcher,
    );
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect((await res2.json()).deduplicated).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('cache.mjs 闭集白名单保留合法 promo_ab_* 属性并拦截非法枚举与 IP', () => {
    const clean = sanitizeEventForCache(
      {
        eventId: 'e1',
        sessionKey: 's1',
        eventName: 'promo_ab_outcome',
        urlPath: '/',
        ts: Date.now(),
        props: {
          experiment: 'promo_cta_ui_ab_r001',
          arm: 'variant',
          cohort_day: '2027-01-05',
          cohort_hour: '14',
          outcome_kind: 'first_any_click',
          outcome_window: '60m',
          viewport: 'desktop',
        },
      },
      'test-hmac-key',
      'site-1',
      'promo-ab-v3-r001',
    );
    expect(clean.props.experiment).toBe('promo_cta_ui_ab_r001');
    expect(clean.props.outcome_kind).toBe('first_any_click');
    expect(clean.props.outcome_window).toBe('60m');

    const dirty = sanitizeEventForCache(
      {
        eventId: 'e2',
        sessionKey: 's2',
        eventName: 'promo_ab_outcome',
        urlPath: '/',
        ts: Date.now(),
        props: {
          experiment: 'evil_exp_ab_r001',
          arm: '1.2.3.4',
          outcome_kind: 'arbitrary_text',
          outcome_window: '99h',
          event_type: 'outcome',
        },
      },
      'test-hmac-key',
      'site-1',
      'promo-ab-v3-r001',
    );
    expect(dirty.props.experiment).toBe('[redacted]');
    expect(dirty.props.arm).toBe('[redacted]');
    expect(dirty.props.outcome_kind).toBe('[redacted]');
    expect(dirty.props.outcome_window).toBe('[redacted]');
    expect(dirty.props.event_type).toBe('outcome');
  });
});

describe('promo-ab-cohort 客户端状态机（P0-1 / P0-3 / P0-7 / P1-1）', () => {
  it('幂等单次入组 + 排除活跃 L1 队列 + opt-out 墓碑防重入 + 快点不伪造 view', async () => {
    const now = Date.UTC(2027, 0, 5, 2, 0, 0); // 2027-01-05 10:00 CST
    const { day } = formatShanghaiDayAndHour(now);
    expect(day).toBe('2027-01-05');

    const cfg = buildPromoCtaUiConfig({
      mode: 'ab',
      runId: 'r001',
      recruitStartDay: '2027-01-05',
      recruitEndDay: '2027-01-19',
      excludeActiveL1Cohort: true,
    });

    // 1) 活跃 L1 队列存在时跳过入组且绝不改动 L1 存储
    const l1Storage = makeMemoryStorage();
    const l1Raw = JSON.stringify({
      expKey: 'home_baseline_aa_r001',
      enroll: { state: 'confirmed' },
    });
    l1Storage.setItem(RETENTION_COHORT_STORAGE_KEY, l1Raw);
    const sender = vi.fn(async () => ({ confirmed: true }));
    const skipped = await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'mobile',
      storage: l1Storage,
      sender,
      optedOut: false,
      nowFn: () => now,
      randomFn: () => 0.9,
    });
    expect(skipped.enrolled).toBe(false);
    expect(sender).not.toHaveBeenCalled();
    expect(l1Storage.getItem(RETENTION_COHORT_STORAGE_KEY)).toBe(l1Raw);

    // 2) 正常入组严格只发 1 次 enroll（重复调用/换网/60s 轮询不重发），且 <1s 快点不伪造 view
    const storage = makeMemoryStorage();
    const sentEvents: string[] = [];
    const trackingSender = vi.fn(async (name: string) => {
      sentEvents.push(name);
      return { confirmed: true };
    });

    const p1 = await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'mobile',
      storage,
      sender: trackingSender,
      optedOut: false,
      nowFn: () => now,
      randomFn: () => 0.8,
    });
    const p2 = await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'mobile',
      storage,
      sender: trackingSender,
      optedOut: false,
      nowFn: () => now + 60_000,
      randomFn: () => 0.1,
    });
    expect(p1.arm).toBe('variant');
    expect(p2.arm).toBe('variant');
    expect(sentEvents.filter((e) => e === 'promo_ab_enroll')).toHaveLength(1);

    // 1 秒内快点：只记 first_any_click (60m + 24h)，绝不记 first_view / first_after_view_click
    await recordPromoAbOutcome({
      config: cfg,
      kind: 'first_any_click',
      windows: ['60m', '24h'],
      observedAtMs: now + 500,
      storage,
      sender: trackingSender,
      optedOut: false,
      nowFn: () => now + 500,
    });
    const afterFastClick = readPromoAbCohort(storage)!;
    expect(afterFastClick.outcomes['first_any_click:60m']?.state).toBe('confirmed');
    expect(afterFastClick.outcomes['first_any_click:24h']?.state).toBe('confirmed');
    expect(afterFastClick.outcomes['first_view:60m']).toBeUndefined();
    expect(afterFastClick.outcomes['first_after_view_click:60m']).toBeUndefined();

    // 之后满足曝光并二次点击：仍可独立补记 first_view 与 first_after_view_click
    await recordPromoAbOutcome({
      config: cfg,
      kind: 'first_view',
      observedAtMs: now + 2_000,
      storage,
      sender: trackingSender,
      optedOut: false,
      nowFn: () => now + 2_000,
    });
    await recordPromoAbOutcome({
      config: cfg,
      kind: 'first_after_view_click',
      observedAtMs: now + 3_000,
      storage,
      sender: trackingSender,
      optedOut: false,
      nowFn: () => now + 3_000,
    });
    const finalRec = readPromoAbCohort(storage)!;
    expect(finalRec.outcomes['first_view:60m']?.state).toBe('confirmed');
    expect(finalRec.outcomes['first_after_view_click:60m']?.state).toBe('confirmed');

    // 超 60m 窗的点击不写入 60m，但可写入 24h
    const storageLate = makeMemoryStorage();
    await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'desktop',
      storage: storageLate,
      sender: trackingSender,
      optedOut: false,
      nowFn: () => now,
      randomFn: () => 0.2,
    });
    await recordPromoAbOutcome({
      config: cfg,
      kind: 'first_any_click',
      windows: ['60m', '24h'],
      observedAtMs: now + PROMO_AB_WINDOW_60M_MS + 1000,
      storage: storageLate,
      sender: trackingSender,
      optedOut: false,
      nowFn: () => now + PROMO_AB_WINDOW_60M_MS + 1000,
    });
    expect(readPromoAbCohort(storageLate)!.outcomes['first_any_click:60m']).toBeUndefined();
    expect(readPromoAbCohort(storageLate)!.outcomes['first_any_click:24h']?.state).toBe('confirmed');

    // 5m 超时未确认进入不可逆 expired_unknown，绝不产生孤儿 outcome
    const storageFail = makeMemoryStorage();
    const failSender = vi.fn(async () => ({ confirmed: false }));
    let clock = now;
    await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'mobile',
      storage: storageFail,
      sender: failSender,
      optedOut: false,
      nowFn: () => clock,
      randomFn: () => 0.2,
    });
    clock = now + PROMO_AB_CLIENT_RETRY_WINDOW_MS + 1_000;
    await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'mobile',
      storage: storageFail,
      sender: failSender,
      optedOut: false,
      nowFn: () => clock,
      randomFn: () => 0.2,
    });
    expect(readPromoAbCohort(storageFail)!.enroll.state).toBe('expired_unknown');
    await recordPromoAbOutcome({
      config: cfg,
      kind: 'first_any_click',
      storage: storageFail,
      sender: failSender,
      optedOut: false,
      nowFn: () => clock,
    });
    expect(Object.keys(readPromoAbCohort(storageFail)!.outcomes)).toHaveLength(0);

    // opt-out 写墓碑并防重开统计二次入组
    const opted = await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'mobile',
      storage,
      sender: trackingSender,
      optedOut: true,
      nowFn: () => now + 5_000,
    });
    expect(opted.active).toBe(false);
    expect(opted.utmArm).toBe('off');
    expect(storage.getItem(PROMO_AB_BLOCKED_EXPS_KEY)).toContain('promo_cta_ui_ab_r001');
    const recAfterOptOut = JSON.parse(storage.getItem(PROMO_AB_COHORT_STORAGE_KEY)!);
    expect(recAfterOptOut.tombstoned).toBe(true);

    // followup_only 拒绝新浏览器入组，保留已入组浏览器原臂
    const followupCfg = buildPromoCtaUiConfig({
      mode: 'ab',
      runId: 'r001',
      recruitStartDay: '2027-01-05',
      recruitEndDay: '2027-01-19',
      phase: 'followup_only',
    });
    const freshStorage = makeMemoryStorage();
    const denied = await ensurePromoAbEnrolled({
      config: followupCfg,
      viewport: 'desktop',
      storage: freshStorage,
      sender: trackingSender,
      optedOut: false,
      nowFn: () => now + 10_000,
    });
    expect(denied.enrolled).toBe(false);
    expect(
      resolvePromoAbPresentation({ config: followupCfg, storage: storageLate, optedOut: false, nowMs: now + 10_000 })
        .enrolled,
    ).toBe(true);
  });
});

describe('IpsteadyPromo 纯单变量按钮外观渲染与零泄露 UTM（P0-7 / P1-3）', () => {
  it('ab 模式下两臂文案、价格、目标路径与推广标识一致，仅按钮外观与全量随机臂码不同', () => {
    setActiveRuntimeConfig(
      buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: false }),
    );
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      presentationMode: 'baseline',
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: V4_PRICE_BASELINE_PROMO_PARAMS,
    });
    setPromoAbRuntimeOverrideForTests(buildDefaultPromoAbV3Config());

    vi.spyOn(usePromoAbMod, 'usePromoAb').mockReturnValue({
      active: true,
      enrolled: true,
      settled: true,
      experimentId: 'promo_cta_ui',
      mode: 'ab',
      arm: 'control',
      expKey: 'promo_cta_ui_ab_r001',
      ctaEmphasis: 'default',
      armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
      utmRunId: 'pab_r001',
      utmArm: 'control',
      onFirstView: () => {},
      onPromoClick: () => {},
    });
    const htmlA = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'home',
        ready: true,
        compact: true,
        score: 70,
        report: makeEligibleReport(70),
      }),
    );

    vi.spyOn(usePromoAbMod, 'usePromoAb').mockReturnValue({
      active: true,
      enrolled: true,
      settled: true,
      experimentId: 'promo_cta_ui',
      mode: 'ab',
      arm: 'variant',
      expKey: 'promo_cta_ui_ab_r001',
      ctaEmphasis: 'solid_accent',
      armSpec: { ...DEFAULT_PROMO_AB_ARM_SPEC, ctaEmphasis: 'solid_accent' },
      utmRunId: 'pab_r001',
      utmArm: 'variant',
      onFirstView: () => {},
      onPromoClick: () => {},
    });
    const htmlB = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'home',
        ready: true,
        compact: true,
        score: 70,
        report: makeEligibleReport(70),
      }),
    );

    expect(htmlA).toContain('data-promo-cta-style="default"');
    expect(htmlB).toContain('data-promo-cta-style="solid_accent"');
    expect(htmlA).toContain('utm_campaign=promo_pab_r001');
    expect(htmlA).toContain('utm_content=card_v4_a');
    expect(htmlB).toContain('utm_campaign=promo_pab_r001');
    expect(htmlB).toContain('utm_content=card_v4_b');
    // 零场景/零分数泄露（仅核验外链 href，避免误判本机 data-promo-scenario DOM 属性）
    const hrefMatch = /href="([^"]+)"/.exec(htmlB);
    expect(hrefMatch).not.toBeNull();
    expect(hrefMatch![1]).not.toContain('general_risk');
    expect(hrefMatch![1]).not.toContain('70');
    // 推广标识保留
    expect(htmlA).toContain('推广');
    expect(htmlB).toContain('推广');
    // B 组桌面按钮使用强调色实心类
    expect(htmlB).toContain('bg-[var(--tone-tier4)]');
    expect(htmlA).toContain('bg-[var(--ink-primary)]');
  });

  it('B 版只从已审核价格锚点取价，移除长条款与网络前提且不继承基线标题旧价', () => {
    const ctx = { page: 'home' as const, report: makeEligibleReport(92) };
    const decision = { ...resolveIpsteadyPromoDecision(ctx), headline: '旧价 $7.99/月起' };
    const copy = applyBigSwingPromoVariant(decision, ctx, '$5.25/月起·任意优惠');
    expect(copy.monthlyPrice).toBe('$5.25');
    expect(copy.features).toEqual(['一人独享', '10 Mbps 不限流量']);
    expect(copy.headline).not.toContain('$');
    expect('termsLine' in copy).toBe(false);
    expect('networkRequirement' in copy).toBe(false);
    expect(applyBigSwingPromoVariant(decision, ctx, '$0/月起').monthlyPrice).toBe('$3.90');
  });

  it('promo_big_swing 极简整包：Schema 强约束、单源价格解析、全 9 场景合规词扫描与渲染对比', () => {
    // 1) Schema 强约束：合法 AA/AB 通过，缺失或反转拒收
    const bsAa = buildPromoBigSwingConfig({
      mode: 'aa',
      runId: 'r001',
      recruitStartDay: '2026-12-30',
      recruitEndDay: '2027-01-01',
    });
    const bsAb = buildPromoBigSwingConfig({
      mode: 'ab',
      runId: 'r001',
      recruitStartDay: '2026-12-30',
      recruitEndDay: '2027-01-12',
    });
    expect(promoAbV3ConfigSchema.safeParse(bsAa).success).toBe(true);
    expect(promoAbV3ConfigSchema.safeParse(bsAb).success).toBe(true);
    expect(bsAb.active?.excludeActiveL1Cohort).toBe(true);

    const badBsAa = structuredClone(bsAa);
    badBsAa.active!.variant.priceBadge = 'usd_pill';
    expect(promoAbV3ConfigSchema.safeParse(badBsAa).success).toBe(false);

    const badBsAb = structuredClone(bsAb);
    badBsAb.active!.variant.issueOfferMode = 'legacy';
    expect(promoAbV3ConfigSchema.safeParse(badBsAb).success).toBe(false);

    const badBsSwap = structuredClone(bsAb);
    badBsSwap.active!.control.ctaEmphasis = 'solid_accent';
    expect(promoAbV3ConfigSchema.safeParse(badBsSwap).success).toBe(false);

    // 2) cache.mjs 白名单保留 promo_big_swing_ab_r001
    const cleanBsCache = sanitizeEventForCache(
      {
        eventId: 'bs1',
        sessionKey: 's1',
        eventName: 'promo_ab_enroll',
        urlPath: '/',
        ts: Date.now(),
        props: {
          experiment: 'promo_big_swing_ab_r001',
          arm: 'variant',
          cohort_day: '2026-12-30',
          cohort_hour: '10',
          viewport: 'desktop',
          browser_group: 'chromium',
        },
      },
      'test-hmac-key',
      'site-1',
      'promo-ab-v3-r001',
    );
    expect(cleanBsCache.props.experiment).toBe('promo_big_swing_ab_r001');

    // 3) 单源价格解析与全 9 场景合规红线扫描（#7 极简宪法：无条款/网络前提/禁词）
    const bannedTerms = [
      '交付前自动检测',
      '不达标自动换',
      '不达标包换',
      '26 国',
      '26国',
      '老客 95 折',
      '老客95折',
      '保活',
      '防封',
      '解禁',
      '无理由退款',
      '本渠道注册新客',
      '需自备境外网络',
      '以结算为准',
    ];

    const customPrice = '$4.50/月起';
    for (const scenarioId of IPSTEADY_SCENARIO_IDS) {
      const page: IpsteadyPromoPage =
        scenarioId === 'ai_risk'
          ? 'claude'
          : scenarioId === 'res_fail' || scenarioId === 'res_pass_price'
            ? 'residential_ip_check'
            : scenarioId === 'blacklist_hit'
              ? 'ip_blacklist_check'
              : scenarioId === 'broadcast_geo'
                ? 'native_ip_check'
                : scenarioId === 'vps_clean'
                  ? 'vps_ip_check'
                  : 'home';
      const ctx = { page, mode: 'self' as const, report: makeEligibleReport(scenarioId === 'clean_price' || scenarioId === 'res_pass_price' ? 92 : 65) };
      const baseDecision = { ...resolveIpsteadyPromoDecision(ctx, { priceAnchor: customPrice }), scenarioId };
      const variant = applyBigSwingPromoVariant(baseDecision, ctx, customPrice);

      // 单源调价只出现在价格块，禁止基线标题和 CTA 再带金额。
      expect(variant.monthlyPrice).toBe('$4.50');
      expect(variant.features).toEqual(['一人独享', '10 Mbps 不限流量']);

      // 落地页路由规则：AI 页保留 /use-cases/ai，其余一律 /pricing
      if (scenarioId === 'ai_risk') {
        expect(variant.href).toBe('https://ipsteady.com/use-cases/ai?c=ipqc');
        expect(variant.destination).toBe('use_cases_ai');
      } else {
        expect(variant.href).toBe('https://ipsteady.com/pricing?c=ipqc');
        expect(variant.destination).toBe('pricing');
      }

      const joined = [
        variant.headline,
        ...variant.features,
        variant.cta,
      ].join(' ');
      expect(joined).not.toContain('$');
      for (const term of bannedTerms) {
        expect(joined).not.toContain(term);
      }
    }

    // 4) IpsteadyPromo 桌面卡片与手机紧凑条渲染对比（A 现网 vs B big_swing 极简白纸卡）
    setActiveRuntimeConfig(
      buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: false }),
    );
    const baseline: useEntryTrialMod.ExperimentDecision = {
      ready: true,
      failed: false,
      presentationMode: 'baseline',
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: V4_PRICE_BASELINE_PROMO_PARAMS,
    };
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue(baseline);

    vi.spyOn(usePromoAbMod, 'usePromoAb').mockReturnValue({
      active: true,
      enrolled: true,
      settled: true,
      experimentId: 'promo_big_swing',
      mode: 'ab',
      arm: 'control',
      expKey: 'promo_big_swing_ab_r001',
      ctaEmphasis: DEFAULT_PROMO_AB_ARM_SPEC.ctaEmphasis,
      armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
      utmRunId: 'pab_r001',
      utmArm: 'control',
      onFirstView: () => {},
      onPromoClick: () => {},
    });
    const desktopA = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'home',
        ready: true,
        compact: false,
        score: 65,
        report: makeEligibleReport(65),
      }),
    );

    vi.spyOn(usePromoAbMod, 'usePromoAb').mockReturnValue({
      active: true,
      enrolled: true,
      settled: true,
      experimentId: 'promo_big_swing',
      mode: 'ab',
      arm: 'variant',
      expKey: 'promo_big_swing_ab_r001',
      ctaEmphasis: BIG_SWING_VARIANT_ARM_SPEC.ctaEmphasis,
      armSpec: BIG_SWING_VARIANT_ARM_SPEC,
      utmRunId: 'pab_r001',
      utmArm: 'variant',
      onFirstView: () => {},
      onPromoClick: () => {},
    });
    const desktopB = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'home',
        ready: true,
        compact: false,
        score: 65,
        report: makeEligibleReport(65),
      }),
    );

    expect(desktopA).toContain('data-promo-layout="legacy"');
    expect(desktopA).not.toContain('data-promo-price-pill');
    expect(desktopA).not.toContain('data-promo-terms-line');
    expect(desktopA).toContain('utm_campaign=promo_pab_r001');
    expect(desktopA).toContain('utm_content=card_v4_a');

    expect(desktopA).toContain('/ipsteady/home.webp');
    expect(desktopA).not.toContain('data-promo-price=');

    function expectOffer(html: string, price: string) {
      expect(html).toContain('data-promo-layout="scannable_terms"');
      expect(html).toContain('aria-label="ipsteady 推广"');
      expect(html).toContain('>推广<');
      expect(html).toContain('data-promo-price=""');
      expect(html).not.toContain('/ipsteady/home.webp');
      expect(html).not.toContain('data-promo-price-pill');
      expect(html).not.toContain('data-promo-terms-line');
      expect(html.replace(/<[^>]+>/g, '')).toContain(`美区 ${price}/月起`);
      expect(html.match(/\$[\d.]+/g)).toEqual([price]);
      expect(html).toContain('一人独享');
      expect(html).toContain('10 Mbps 不限流量');
      expect(html).toContain('rel="sponsored noopener noreferrer"');
      expect(html).toContain('data-promo-cta-style="solid_accent"');
      expect(html.match(/<a /g)).toHaveLength(1);
      for (const term of bannedTerms) expect(html).not.toContain(term);
    }
    expectOffer(desktopB, '$3.90');
    expect(desktopB).toContain('https://ipsteady.com/pricing?c=ipqc');
    expect(desktopB).toContain('utm_campaign=promo_pab_r001');
    expect(desktopB).toContain('utm_content=card_v4_b');
    expect(desktopB).toContain('选地区看报价');
    const hrefB = /href="([^"]+)"/.exec(desktopB);
    expect(hrefB).not.toBeNull();
    expect(hrefB![1]).not.toContain('general_risk');
    expect(hrefB![1]).not.toContain('65');

    // 手机紧凑条：使用实心按钮样式且无价格胶囊撑高
    vi.mocked(useEntryTrialMod.useExperiment).mockReturnValue({
      ...baseline,
      params: { ...V4_PRICE_BASELINE_PROMO_PARAMS, style: 'compact' },
    });
    const mobileB = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'home',
        ready: true,
        compact: true,
        score: 65,
        report: makeEligibleReport(65),
      }),
    );
    expect(mobileB).toContain('data-promo-style="compact"');
    expectOffer(mobileB, '$3.90');
    expect(mobileB).toContain('选地区看报价');
    expect(mobileB).toContain('utm_content=compact_v4_b');

    // 实际挂载场景覆盖 compact prop 与实验物理样式相反的情况。
    for (const style of ['compact', 'card'] as const) {
      for (const page of ['claude', 'chatgpt', 'gemini', 'residential_ip_check'] as const) {
        const isAi = page !== 'residential_ip_check';
        const report = makeEligibleReport(65);
        report.flags.isDatacenter = true;
        const html = renderToStaticMarkup(
          createElement(IpsteadyPromo, {
            page,
            ready: true,
            compact: style === 'card',
            report,
            mode: isAi ? 'self' : 'lookup',
            decisionOverride: {
              ...baseline,
              params: { ...V4_PRICE_BASELINE_PROMO_PARAMS, style, priceAnchor: customPrice },
            },
          }),
        );
        expectOffer(html, '$4.50');
        expect(html).toContain(`data-promo-style="${style}"`);
        expect(html).toContain(isAi ? '查看 AI 线路选型表' : '所查 IP 是机房段');
        const path = isAi ? 'use-cases/ai' : 'pricing';
        expect(/href="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&')).toBe(
          `https://ipsteady.com/${path}?c=ipqc&utm_source=ipqc&utm_medium=referral&utm_campaign=promo_pab_r001&utm_content=${style}_v4_b`,
        );
      }
    }
  });
});

describe('promo-ab-stats 成熟封账、Gate 0 与严格互斥裁决（P0-1 / P0-5）', () => {
  function buildEvents({
    nPerArm,
    xA,
    xB,
    viewA = Math.round(nPerArm * 0.8),
    viewB = Math.round(nPerArm * 0.8),
    failA = Math.round(nPerArm * 0.01),
    failB = Math.round(nPerArm * 0.01),
    taskA = Math.round(nPerArm * 0.2),
    taskB = Math.round(nPerArm * 0.2),
    day = '2027-01-05',
    hour = '10',
    expKey = 'promo_cta_ui_ab_r001',
    enrollBOverride,
  }: {
    nPerArm: number;
    xA: number;
    xB: number;
    viewA?: number;
    viewB?: number;
    failA?: number;
    failB?: number;
    taskA?: number;
    taskB?: number;
    day?: string;
    hour?: string;
    expKey?: string;
    enrollBOverride?: number;
  }) {
    const enrollEvents: Array<{ props: Record<string, string> }> = [];
    const outcomeEvents: Array<{ props: Record<string, string> }> = [];
    const diagEvents: Array<{ props: Record<string, string> }> = [];
    const nB = enrollBOverride ?? nPerArm;

    for (let i = 0; i < nPerArm; i += 1) {
      enrollEvents.push({ props: { experiment: expKey, arm: 'control', cohort_day: day, cohort_hour: hour, viewport: 'desktop' } });
      diagEvents.push({ props: { experiment: expKey, arm: 'control', cohort_day: day, cohort_hour: hour, event_type: 'enroll', outcome: 'attempted' } });
      if (i < xA) outcomeEvents.push({ props: { experiment: expKey, arm: 'control', cohort_day: day, cohort_hour: hour, outcome_kind: 'first_any_click', outcome_window: '60m', viewport: 'desktop' } });
      if (i < viewA) outcomeEvents.push({ props: { experiment: expKey, arm: 'control', cohort_day: day, cohort_hour: hour, outcome_kind: 'first_view', outcome_window: '60m', viewport: 'desktop' } });
      if (i < failA) outcomeEvents.push({ props: { experiment: expKey, arm: 'control', cohort_day: day, cohort_hour: hour, outcome_kind: 'next_scan_fail', outcome_window: '60m', viewport: 'desktop' } });
      if (i < taskA) outcomeEvents.push({ props: { experiment: expKey, arm: 'control', cohort_day: day, cohort_hour: hour, outcome_kind: 'adjacent_task', outcome_window: '60m', viewport: 'desktop' } });
    }
    for (let i = 0; i < nB; i += 1) {
      enrollEvents.push({ props: { experiment: expKey, arm: 'variant', cohort_day: day, cohort_hour: hour, viewport: 'desktop' } });
      diagEvents.push({ props: { experiment: expKey, arm: 'variant', cohort_day: day, cohort_hour: hour, event_type: 'enroll', outcome: 'attempted' } });
      if (i < xB) outcomeEvents.push({ props: { experiment: expKey, arm: 'variant', cohort_day: day, cohort_hour: hour, outcome_kind: 'first_any_click', outcome_window: '60m', viewport: 'desktop' } });
      if (i < viewB) outcomeEvents.push({ props: { experiment: expKey, arm: 'variant', cohort_day: day, cohort_hour: hour, outcome_kind: 'first_view', outcome_window: '60m', viewport: 'desktop' } });
      if (i < failB) outcomeEvents.push({ props: { experiment: expKey, arm: 'variant', cohort_day: day, cohort_hour: hour, outcome_kind: 'next_scan_fail', outcome_window: '60m', viewport: 'desktop' } });
      if (i < taskB) outcomeEvents.push({ props: { experiment: expKey, arm: 'variant', cohort_day: day, cohort_hour: hour, outcome_kind: 'adjacent_task', outcome_window: '60m', viewport: 'desktop' } });
    }
    return { enrollEvents, outcomeEvents, diagEvents };
  }

  it('严格排除未满 60m+15m 尾部小时桶，且大赢家判 CANDIDATE_SHIP / 护栏受损判 KILL_HARM / SRM 失衡判 DATA_INVALID', () => {
    // 2027-01-05 10:00 CST = 02:00 UTC；11:00 CST 结束，加 75m -> 12:15 CST (04:15 UTC) 成熟
    const t0Ms = Date.UTC(2027, 0, 5, 0, 0, 0);
    const notYetMatureCutoff = Date.UTC(2027, 0, 5, 4, 14, 0);
    const matureCutoff = Date.UTC(2027, 0, 6, 4, 15, 0);
    const spec = {
      experimentId: 'promo_cta_ui',
      runId: 'r001',
      mode: 'ab',
      minDurationHours: 24,
      minMaturedPerArm: 1000,
      maxSamplePerArm: 6000,
      deltaMinFixed: 0.005,
    };

    const bigWin = buildEvents({ nPerArm: 5000, xA: 150, xB: 275 });
    const immature = evaluatePromoAbExperiment({
      spec,
      ...bigWin,
      t0Ms,
      reliableCutoffMs: notYetMatureCutoff,
    });
    expect(immature.primary.nA).toBe(0);
    expect(immature.decision).toBe('OBSERVING');

    const winRes = evaluatePromoAbExperiment({
      spec,
      ...bigWin,
      t0Ms,
      reliableCutoffMs: matureCutoff,
    });
    expect(winRes.decision).toBe('CANDIDATE_SHIP');
    expect(winRes.autoShipAllowed).toBe(false);
    expect(winRes.bayesianDiagnostic.decisional).toBe(false);

    // 护栏受损（曝光暴跌） -> KILL_HARM
    const badGuardrail = buildEvents({ nPerArm: 3000, xA: 90, xB: 165, viewB: 1800 });
    expect(
      evaluatePromoAbExperiment({ spec, ...badGuardrail, t0Ms, reliableCutoffMs: matureCutoff }).decision,
    ).toBe('KILL_HARM');

    // SRM 失衡 -> DATA_INVALID
    const srmBad = buildEvents({ nPerArm: 2000, enrollBOverride: 1600, xA: 60, xB: 60 });
    expect(
      evaluatePromoAbExperiment({ spec, ...srmBad, t0Ms, reliableCutoffMs: matureCutoff }).decision,
    ).toBe('DATA_INVALID');

    // 原冲突区间检验（+0.4pp 左右、CI 跨 0 与 +0.5pp 门槛 -> 绝不同时判胜又判无效）
    const borderline = buildEvents({ nPerArm: 3000, xA: 90, xB: 102 });
    const borderRes = evaluatePromoAbExperiment({
      spec,
      ...borderline,
      t0Ms,
      reliableCutoffMs: matureCutoff,
    });
    expect(['OBSERVING', 'INCONCLUSIVE', 'STOP_FUTILITY']).toContain(borderRes.decision);

    // 同构 A/A 均衡 -> AA_PASS
    const aaEvents = buildEvents({
      nPerArm: 2000,
      xA: 64,
      xB: 65,
      expKey: 'promo_cta_ui_aa_r001',
    });
    const aaRes = evaluatePromoAbExperiment({
      spec: { ...spec, mode: 'aa' },
      ...aaEvents,
      t0Ms,
      reliableCutoffMs: matureCutoff,
    });
    expect(aaRes.decision).toBe('AA_PASS');
  });
});
