#!/usr/bin/env node
/**
 * IPQC 3 小时只读实验观测与对账 CLI（严格遵守 v5 方案，仅只读观测与 Gate 0 体检，不自动放量或改线上配置）。
 *
 * 用法：
 *   node scripts/ab-report.mjs --demo
 *   node scripts/ab-report.mjs --check-auth
 *   node scripts/ab-report.mjs --mode incremental --write
 *   node scripts/ab-report.mjs --mode backfill                # 仅补齐/修复缺失缓存桶，不产生多余报告修订
 *   node scripts/ab-report.mjs --window-end 2026-12-20T18:55:00+08:00 --revise --write
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectRequiredEventsForSpecs,
  DEFAULT_EXPERIMENT_SPECS,
  ensureSpecCheckMetadata,
  SCHEMA_VERSION,
} from './lib/ab/config.mjs';
import {
  acquireAtomicLock,
  atomicWriteJson,
  atomicWriteText,
  DEFAULT_CACHE_DIR,
  DEFAULT_CONFIG_DIR,
  loadOrCreateHmacKey,
  purgeExpiredCache,
  syncEventsWithStatefulCache,
} from './lib/ab/cache.mjs';
import {
  assertNativeV2ConfigForManagement,
  buildPromoHealthSnapshot,
  buildRealtimeSafetyMetricsFromEvents,
  buildSanitizedPublicReport,
  computeWindows,
  evaluateCohortRetentionForReport,
  evaluateExperiment,
  evaluateRealtimeSafetyIncident,
  renderExperimentMarkdownReport,
} from './lib/ab/stats.mjs';
import {
  createUmamiClient,
  DEFAULT_EXTERNAL_ENV_PATH,
  loadExternalCredentials,
  UmamiClientError,
} from './lib/ab/umami-client.mjs';
import {
  computeContiguousWatermarkMs,
  createRunMemoizedClient,
  floorToScheduledSlotUtc8,
  formatWindowKeyUtc8,
  isArchivedCompleteSnapshot,
  listScheduledWindowsToRun,
  MAX_REQUEST_BUDGET,
  nextRevisionNumber,
  parseBudgetArg,
  parseIntervalHours,
} from './lib/ab/schedule-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const REGISTRY_PATH =
  process.env.IPQC_AB_REGISTRY_PATH?.trim() || path.join(REPO_ROOT, 'docs', 'experiments', 'registry.json');
const REPORTS_DIR =
  process.env.IPQC_AB_REPORTS_DIR?.trim() || path.join(REPO_ROOT, 'docs', 'experiments', 'reports');

function parseArgs(argv) {
  const args = {
    mode: 'incremental',
    write: false,
    demo: false,
    checkAuth: false,
    windowEnd: null,
    driftCheck: false,
    revise: false,
    runtimeConfigPath: null,
    guardrailHealthProofPath: null,
    fetchProdConfig: false,
    autoBackfill: false,
    intervalHours: 3,
    budget: MAX_REQUEST_BUDGET,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--demo') args.demo = true;
    else if (a === '--write') args.write = true;
    else if (a === '--check-auth') args.checkAuth = true;
    else if (a === '--drift-check') args.driftCheck = true;
    else if (a === '--revise') args.revise = true;
    else if (a === '--fetch-prod-config') args.fetchProdConfig = true;
    else if (a === '--auto-backfill') args.autoBackfill = true;
    else if (a === '--mode' && argv[i + 1]) {
      args.mode = argv[++i];
    } else if (a === '--window-end' && argv[i + 1]) {
      args.windowEnd = argv[++i];
    } else if (a === '--runtime-config' && argv[i + 1]) {
      args.runtimeConfigPath = argv[++i];
    } else if (a === '--guardrail-health-proof' && argv[i + 1]) {
      args.guardrailHealthProofPath = argv[++i];
    } else if (a === '--interval-hours' && argv[i + 1]) {
      args.intervalHours = parseIntervalHours(argv[++i]);
    } else if (a === '--budget' && argv[i + 1]) {
      args.budget = parseBudgetArg(argv[++i]);
    }
  }
  return args;
}

function loadRegistry(registryPath) {
  if (!fs.existsSync(registryPath)) {
    return {
      schemaVersion: SCHEMA_VERSION,
      contiguousCompletedWatermarkMs: null,
      experiments: DEFAULT_EXPERIMENT_SPECS,
      snapshots: [],
    };
  }
  return JSON.parse(fs.readFileSync(registryPath, 'utf8'));
}

function buildOfflineDemoEvents(t0Ms) {
  const eventsByName = {};
  for (const name of collectRequiredEventsForSpecs(DEFAULT_EXPERIMENT_SPECS)) {
    eventsByName[name] = [];
  }

  let seq = 1;
  const push = (eventName, sessionKey, urlPath, ts, props) => {
    if (!eventsByName[eventName]) eventsByName[eventName] = [];
    eventsByName[eventName].push({
      eventId: `demo-${seq++}`,
      sessionKey,
      eventName,
      urlPath,
      ts,
      props,
    });
  };

  for (let i = 0; i < 240; i += 1) {
    const arm = i % 2 === 0 ? 'control' : 'variant';
    const sk = `demo-hm-${i}`;
    const enterTs = i < 180 ? t0Ms + i * 35_000 : t0Ms + 125 * 60_000 + (i - 180) * 40_000;
    push('experiment_enter', sk, '/', enterTs, { experiment: 'home_mobile_ab', arm });
    push('scan_result', sk, '/', enterTs + 4_000, {
      page: 'home',
      mode: 'self',
      source: 'live',
      result: 'complete',
      experiment: 'home_mobile_ab',
      arm,
    });

    if (arm === 'variant' && i % 8 === 1) {
      push('ai_nav_click', sk, '/', enterTs + 12_000, {
        from: 'home',
        to: 'claude',
        source: 'home_result',
        experiment: 'home_mobile_ab',
        arm,
      });
      push('scan_result', sk, '/claude', enterTs + 25_000, {
        page: 'claude',
        mode: 'self',
        source: 'live',
        result: 'complete',
        experiment: 'home_mobile_ab',
        arm,
      });
    } else if (arm === 'control' && i % 16 === 0) {
      push('ai_nav_click', sk, '/', enterTs + 12_000, {
        from: 'home',
        to: 'claude',
        source: 'header',
        experiment: 'home_mobile_ab',
        arm,
      });
      push('scan_result', sk, '/claude', enterTs + 25_000, {
        page: 'claude',
        mode: 'self',
        source: 'live',
        result: 'complete',
        experiment: 'home_mobile_ab',
        arm,
      });
    }
    if (i % 15 === 0) {
      push('home_task_click', sk, '/', enterTs + 15_000, {
        tool: 'outbound',
        mode: 'self',
        experiment: 'home_mobile_ab',
        arm,
      });
      push('tool_result', sk, '/ip-outbound-test', enterTs + 30_000, {
        tool: 'ip-outbound-test',
        state: 'finished',
        experiment: 'home_mobile_ab',
        arm,
      });
    }
  }

  for (let i = 0; i < 60; i += 1) {
    const arm = i % 2 === 0 ? 'control' : 'variant';
    const sk = `demo-cd-${i}`;
    const enterTs = t0Ms + i * 110_000;
    push('experiment_enter', sk, '/claude', enterTs, { experiment: 'claude_desktop_ab', arm });
    push('scan_result', sk, '/claude', enterTs + 5_000, {
      page: 'claude',
      mode: 'self',
      source: 'live',
      result: 'complete',
      experiment: 'claude_desktop_ab',
      arm,
    });
    if (i % 6 === 0) {
      push('workbench_tab_switch', sk, '/claude', enterTs + 10_000, {
        page: 'claude',
        tab: 'paths',
        source: 'jump',
        experiment: 'claude_desktop_ab',
        arm,
      });
    }
  }

  return eventsByName;
}

function pickPromoScopeEvents(scopeSyncResults) {
  let fallback = null;
  for (const sync of scopeSyncResults.values()) {
    const ev = sync?.eventsByName;
    if (!ev || typeof ev !== 'object') continue;
    const hasView = Array.isArray(ev.promo_view);
    const hasClick = Array.isArray(ev.promo_click);
    if (hasView && hasClick) return ev;
    if ((hasView || hasClick) && !fallback) fallback = ev;
  }
  return fallback;
}

/** 仅向 registry.json 纯追加只读快照并单调推进连续完成水位（绝不截断历史、绝不修改预注册参数，回应 P1-09 / P1-R2-02） */
function appendRegistrySnapshot(registryPath, snapshot, t0Ms, intervalHours = 3) {
  const current = loadRegistry(registryPath);
  const snapshots = Array.isArray(current.snapshots) ? [...current.snapshots] : [];
  snapshots.push(snapshot);
  const nextRegistry = {
    ...current,
    snapshots,
  };
  nextRegistry.contiguousCompletedWatermarkMs = computeContiguousWatermarkMs(nextRegistry, t0Ms, {
    intervalHours,
  });
  atomicWriteJson(registryPath, nextRegistry);
}

async function runDemo() {
  const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-ab-demo-'));
  const t0Ms = Date.parse('2026-12-20T15:55:00+08:00');
  const scheduledRunMs = Date.parse('2026-12-20T18:55:00+08:00');
  const windows = computeWindows(scheduledRunMs, t0Ms, 5);
  const eventsByName = buildOfflineDemoEvents(t0Ms);

  const experiments = DEFAULT_EXPERIMENT_SPECS.map((spec) =>
    evaluateExperiment(spec, eventsByName, windows, {
      dataIntegrityOk: true,
      backfillPending: false,
    }),
  );

  const rawReport = {
    schemaVersion: SCHEMA_VERSION,
    demo: true,
    runStatus: 'OK_DEMO',
    scheduledWindowKey: formatWindowKeyUtc8(scheduledRunMs),
    revision: 1,
    scheduledRunMs,
    actualRunMs: Date.now(),
    windows,
    siteStats: { visits: 612, visitors: 518, pageviews: 1290 },
    fetchStats: { requestsUsed: 0, requestBudget: MAX_REQUEST_BUDGET },
    experiments,
  };

  const publicReport = buildSanitizedPublicReport(rawReport);
  const md = renderExperimentMarkdownReport(rawReport);
  const jsonOut = path.join(demoDir, `${publicReport.scheduledWindowKey}-r1.json`);
  const mdOut = path.join(demoDir, `${publicReport.scheduledWindowKey}-r1.md`);
  atomicWriteJson(jsonOut, publicReport);
  atomicWriteText(mdOut, md);

  console.log(md);
  console.log(`DEMO_OUTPUT_DIR=${demoDir}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.demo) {
    await runDemo();
    return;
  }

  let creds;
  try {
    creds = loadExternalCredentials({
      env: process.env,
      externalEnvPath: DEFAULT_EXTERNAL_ENV_PATH,
    });
  } catch (err) {
    const code = err instanceof UmamiClientError ? err.code : 'CREDENTIALS_ERROR';
    console.error(JSON.stringify({ status: code, message: err?.message ?? '凭证读取失败（已脱敏）' }));
    process.exitCode = 2;
    return;
  }

  if (!creds.hasCredentials) {
    console.log(
      JSON.stringify({
        status: 'SKIPPED_NO_CREDENTIALS',
        message: `未检测到外置 Umami 凭证，请配置环境变量 UMAMI_API_TOKEN 或写入 ${DEFAULT_EXTERNAL_ENV_PATH}（chmod 600）。未生成空业务报告。`,
      }),
    );
    return;
  }

  let rawClient;
  try {
    rawClient = createUmamiClient({
      baseUrl: creds.baseUrl,
      websiteId: creds.websiteId,
      apiToken: creds.apiToken,
      username: creds.username,
      password: creds.password,
      requestBudget: args.budget,
    });
  } catch (err) {
    const code = err instanceof UmamiClientError ? err.code : 'CONFIG_ERROR';
    console.error(JSON.stringify({ status: code, message: err?.message ?? 'Umami 目标校验失败' }));
    process.exitCode = 2;
    return;
  }

  try {
    const authRes = await rawClient.authenticate();
    if (args.checkAuth) {
      // P1-12 / P1-R2-04：仅当普通精确计数与 Pivot 行级接口均通过完整探活（含未截断 isCapped=false）才输出 AUTH_OK
      const probeEnd = Date.now();
      const probeCount = await rawClient.getExactEventCount(
        'experiment_enter',
        probeEnd - 60_000,
        probeEnd,
      );
      const probePivot = await rawClient.probePivotReadAccess(
        'experiment_enter',
        probeEnd - 60_000,
        probeEnd,
      );
      const allVerified = Boolean(probeCount.ok && probePivot.ok);
      console.log(
        JSON.stringify({
          status: allVerified ? 'AUTH_OK' : 'AUTH_PROBE_DEGRADED',
          authMode: authRes.authMode,
          eventsCountReadVerified: probeCount.ok,
          pivotRowReadVerified: probePivot.ok,
        }),
      );
      if (!allVerified) process.exitCode = 2;
      return;
    }
  } catch (err) {
    const code = err instanceof UmamiClientError ? err.code : 'AUTH_ERROR';
    console.error(JSON.stringify({ status: code, message: err?.message ?? '认证失败（已脱敏）' }));
    process.exitCode = code === 'SKIPPED_NO_CREDENTIALS' ? 0 : 2;
    return;
  }

  const lockPath = path.join(DEFAULT_CACHE_DIR, 'run.lock');
  const lock = acquireAtomicLock(lockPath);
  if (!lock.acquired) {
    console.log(
      JSON.stringify({
        status: 'SKIPPED_LOCKED',
        message: '已有另一个 ab-report 实例正在执行，跳过本次重入',
      }),
    );
    return;
  }

  // P1-R2-03：硬看门狗定时退出（12 分钟 < 15 分钟锁过期阈值），确保活跃进程绝不越过锁租约继续释放/写入
  const hardWatchdog = setTimeout(() => {
    console.error(JSON.stringify({ status: 'WATCHDOG_TIMEOUT', message: '任务超时已主动退出保护锁租约' }));
    process.exit(2);
  }, 12 * 60_000);
  hardWatchdog.unref();

  try {
    const client = createRunMemoizedClient(rawClient);
    const hmacKey = loadOrCreateHmacKey(DEFAULT_CONFIG_DIR);
    const registry = loadRegistry(REGISTRY_PATH);
    if (Array.isArray(registry.experiments) && registry.experiments.length === 0) {
      console.log(
        JSON.stringify({
          status: 'NO_ACTIVE_EXPERIMENTS',
          message: '当前台账无进行中的 AB 实验，跳过本轮定时拉数与报表生成',
        }),
      );
      return;
    }
    const rawSpecs =
      Array.isArray(registry.experiments) && registry.experiments.length > 0
        ? registry.experiments
        : DEFAULT_EXPERIMENT_SPECS;

    // P0-R2-05：自动补齐旧注册表缺失的只读体检附着项（绝不篡改已有预注册时间/样本）
    const specs = rawSpecs.map((s) => ensureSpecCheckMetadata(s).spec);

    const minRetentionDays = Math.min(
      35,
      ...specs.map((s) => Number(s.cacheRetentionDays) || 35),
    );
    purgeExpiredCache(DEFAULT_CACHE_DIR, minRetentionDays);

    const earliestT0Ms = Math.min(...specs.map((s) => Date.parse(s.t0Iso)));
    const actualRunMs = Date.now();
    const targetSlotMs = args.windowEnd
      ? Date.parse(args.windowEnd)
      : floorToScheduledSlotUtc8(actualRunMs, args.intervalHours);

    if (!Number.isFinite(targetSlotMs)) {
      console.error(
        JSON.stringify({ status: 'INVALID_ARGS', message: '--window-end 不是合法时间' }),
      );
      process.exitCode = 1;
      return;
    }

    const specsByScope = new Map();
    for (const s of specs) {
      const scope = s.cohortScope || 'default';
      if (!specsByScope.has(scope)) specsByScope.set(scope, []);
      specsByScope.get(scope).push(s);
    }

    // P1-R2-02：--mode backfill 仅补齐/修复缓存数据桶，不生成多余报告修订、不追加注册表快照；
    // 仅当全部 scope 同时满足 !backfillPending && dataIntegrityOk 才报 BACKFILL_COMPLETE，对账失败返回 BACKFILL_FAILED
    if (args.mode === 'backfill') {
      const windows = computeWindows(targetSlotMs, earliestT0Ms, 5);
      let anyPending = false;
      let anyIntegrityFail = false;
      const scopeSummaries = [];
      for (const [scope, scopeSpecs] of specsByScope.entries()) {
        const scopeEvents = collectRequiredEventsForSpecs(scopeSpecs);
        const scopeT0Ms = Math.min(...scopeSpecs.map((s) => Date.parse(s.t0Iso)));
        const scopeRetentionDays = Math.min(
          35,
          ...scopeSpecs.map((s) => Number(s.cacheRetentionDays) || 35),
        );
        const sync = await syncEventsWithStatefulCache({
          client,
          websiteId: creds.websiteId,
          cohortScope: scope,
          eventNames: scopeEvents,
          t0Ms: scopeT0Ms,
          cutoffExclusiveMs: windows.reliableCutoffMs,
          cacheDir: DEFAULT_CACHE_DIR,
          hmacKey,
          nowMs: actualRunMs,
          retentionDays: scopeRetentionDays,
          skipDriftCheck: true,
        });
        scopeSummaries.push({
          scope,
          dataIntegrityOk: sync.dataIntegrityOk,
          backfillPending: sync.backfillPending,
          errors: sync.errors,
          stats: sync.stats,
        });
        if (!sync.dataIntegrityOk) {
          anyIntegrityFail = true;
        }
        if (sync.backfillPending) {
          anyPending = true;
          break;
        }
      }
      const status = anyPending
        ? 'BACKFILL_PENDING'
        : anyIntegrityFail
          ? 'BACKFILL_FAILED'
          : 'BACKFILL_COMPLETE';
      console.log(
        JSON.stringify({
          status,
          dataIntegrityOk: !anyIntegrityFail,
          targetWindowKey: formatWindowKeyUtc8(targetSlotMs),
          fetchStats: client.getStatsInfo(),
          scopes: scopeSummaries,
        }),
      );
      if (anyIntegrityFail) process.exitCode = 2;
      return;
    }

    const needsNativeV2 = specs.some(
      (s) => s.id === 'home_baseline' || s.metricMode === 'cohort_day_retention',
    );

    // 闭环 B02/P0-4：配置读取、JSON 解析与结构验证全链隔离，文件截断/损坏时绝不阻断独立 3h 安全告警通道！
    let runtimeConfig = null;
    let nativeV2ConfigError = null;
    try {
      if (args.runtimeConfigPath) {
        runtimeConfig = JSON.parse(fs.readFileSync(args.runtimeConfigPath, 'utf8'));
      } else if (args.fetchProdConfig) {
        try {
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 5000);
          try {
            const url = needsNativeV2
              ? 'https://ipqc.cc/api/experiments?v=2'
              : 'https://ipqc.cc/api/experiments';
            const res = await fetch(url, {
              headers: { Accept: 'application/json' },
              redirect: 'error',
              signal: ac.signal,
            });
            if (res.ok) {
              runtimeConfig = await res.json();
            }
          } finally {
            clearTimeout(timer);
          }
        } catch {
          runtimeConfig = null;
        }
      } else {
        const cacheDir = process.env.IPQC_CACHE_DIR?.trim() || path.join(REPO_ROOT, '.cache');
        const v2RuntimePath = path.join(cacheDir, 'experiments.v2.json');
        const defaultRuntimePath = path.join(cacheDir, 'experiments.json');
        if (needsNativeV2 && fs.existsSync(v2RuntimePath)) {
          runtimeConfig = {
            ...JSON.parse(fs.readFileSync(v2RuntimePath, 'utf8')),
            sourceSchemaVersion: 'v2',
          };
        } else if (fs.existsSync(defaultRuntimePath)) {
          runtimeConfig = {
            ...JSON.parse(fs.readFileSync(defaultRuntimePath, 'utf8')),
            ...(needsNativeV2 ? { sourceSchemaVersion: 'v1' } : {}),
          };
        }
      }
      if (needsNativeV2) {
        assertNativeV2ConfigForManagement(runtimeConfig);
      }
    } catch (cfgErr) {
      runtimeConfig = null;
      nativeV2ConfigError = cfgErr?.message ?? 'INVALID_V2_CONFIG';
    }

    // 闭环 B02/P0-4：可选逐项、逐臂零命中护栏采集健康证明文件（读取/解析异常同样隔离，绝不阻断 3h 安全通道）
    let rawGuardrailHealthProof = null;
    if (args.guardrailHealthProofPath) {
      try {
        rawGuardrailHealthProof = JSON.parse(
          fs.readFileSync(args.guardrailHealthProofPath, 'utf8'),
        );
      } catch {
        rawGuardrailHealthProof = null;
      }
    }

    const watermarkMs = computeContiguousWatermarkMs(registry, earliestT0Ms, {
      intervalHours: args.intervalHours,
    });
    const completedWindowKeys = new Set(
      (registry.snapshots ?? [])
        .filter((s) => isArchivedCompleteSnapshot(s) && typeof s.scheduledWindowKey === 'string')
        .map((s) => s.scheduledWindowKey),
    );

    let slots;
    if (args.windowEnd) {
      const targetKey = formatWindowKeyUtc8(targetSlotMs);
      if (completedWindowKeys.has(targetKey) && !args.revise) {
        console.log(
          JSON.stringify({
            status: 'SKIPPED_ALREADY_COMPLETED',
            scheduledWindowKey: targetKey,
            message: '该计划窗口已有 OK 完成快照；如需生成修订版（r2+），请显式传入 --revise',
          }),
        );
        return;
      }
      slots = [targetSlotMs];
    } else {
      // P1-R2-02：自动补跑时传入 completedWindowKeys，绝不重复修订已完成窗口（如 18:55 失败、21:55 已 OK 时只重跑 18:55）
      slots = listScheduledWindowsToRun(watermarkMs, targetSlotMs, earliestT0Ms, {
        allowRevise: args.revise,
        completedWindowKeys,
        intervalHours: args.intervalHours,
      });
      if (slots.length === 0) {
        console.log(
          JSON.stringify({
            status: 'SKIPPED_ALREADY_COMPLETED',
            scheduledWindowKey: formatWindowKeyUtc8(targetSlotMs),
            message: '当前计划窗口已完成连续水位归档，跳过重复生成修订版；如需修订请传 --revise',
          }),
        );
        return;
      }
    }

    for (const scheduledRunMs of slots) {
      const windows = computeWindows(scheduledRunMs, earliestT0Ms, 5, args.intervalHours);
      const windowKey = formatWindowKeyUtc8(scheduledRunMs);
      const revision = nextRevisionNumber(REPORTS_DIR, windowKey);

      // 12h / 24h 长周期模式开启 --auto-backfill 时，自动执行最多 4 轮限额补拉（每轮 <=150 次请求）将小时桶拉齐再出报告
      if (args.autoBackfill) {
        for (let pass = 0; pass < 4; pass += 1) {
          const bfClient = createRunMemoizedClient(
            createUmamiClient({
              baseUrl: creds.baseUrl,
              websiteId: creds.websiteId,
              apiToken: creds.apiToken,
              requestBudget: args.budget,
            }),
          );
          let passPending = false;
          for (const [scope, scopeSpecs] of specsByScope.entries()) {
            const scopeEvents = collectRequiredEventsForSpecs(scopeSpecs);
            const scopeT0Ms = Math.min(...scopeSpecs.map((s) => Date.parse(s.t0Iso)));
            const scopeRetentionDays = Math.min(
              35,
              ...scopeSpecs.map((s) => Number(s.cacheRetentionDays) || 35),
            );
            const bfSync = await syncEventsWithStatefulCache({
              client: bfClient,
              websiteId: creds.websiteId,
              cohortScope: scope,
              eventNames: scopeEvents,
              t0Ms: scopeT0Ms,
              cutoffExclusiveMs: windows.reliableCutoffMs,
              cacheDir: DEFAULT_CACHE_DIR,
              hmacKey,
              nowMs: actualRunMs,
              retentionDays: scopeRetentionDays,
              skipDriftCheck: true,
            });
            if (bfSync.backfillPending) {
              passPending = true;
              break;
            }
          }
          if (!passPending) break;
        }
      }

      const scopeSyncResults = new Map();
      let anyBackfillPending = false;
      for (const [scope, scopeSpecs] of specsByScope.entries()) {
        const scopeEvents = collectRequiredEventsForSpecs(scopeSpecs);
        const scopeT0Ms = Math.min(...scopeSpecs.map((s) => Date.parse(s.t0Iso)));
        const scopeRetentionDays = Math.min(
          35,
          ...scopeSpecs.map((s) => Number(s.cacheRetentionDays) || 35),
        );
        const sync = await syncEventsWithStatefulCache({
          client,
          websiteId: creds.websiteId,
          cohortScope: scope,
          eventNames: scopeEvents,
          t0Ms: scopeT0Ms,
          cutoffExclusiveMs: windows.reliableCutoffMs,
          cacheDir: DEFAULT_CACHE_DIR,
          hmacKey,
          nowMs: actualRunMs,
          retentionDays: scopeRetentionDays,
          forceFullDriftCheck: args.driftCheck,
        });
        scopeSyncResults.set(scope, sync);
        if (sync.backfillPending) {
          anyBackfillPending = true;
          break;
        }
      }

      let siteStats = null;
      if (!anyBackfillPending && client.getStatsInfo().remainingBudget > 0) {
        try {
          const st = await client.getStats(windows.instant.startMs, windows.instant.endMs);
          siteStats = {
            visits: Number(st?.visits?.value ?? st?.visits ?? 0),
            visitors: Number(st?.visitors?.value ?? st?.visitors ?? 0),
            pageviews: Number(st?.pageviews?.value ?? st?.pageviews ?? 0),
          };
        } catch (err) {
          if (
            err instanceof UmamiClientError &&
            (err.code === 'AUTH_DENIED' || err.code === 'AUTH_2FA_REQUIRED')
          ) {
            throw err;
          }
          siteStats = null;
        }
      }

      const experiments = specs.map((spec) => {
        const specT0 = Date.parse(spec.t0Iso);
        const specWindows = computeWindows(scheduledRunMs, specT0, 5, args.intervalHours);
        const sync = scopeSyncResults.get(spec.cohortScope || 'default');
        if (spec.metricMode === 'cohort_day_retention') {
          try {
            return evaluateCohortRetentionForReport(spec, sync?.eventsByName ?? {}, {
              scheduledRunMs,
              reliableCutoffMs: specWindows.reliableCutoffMs,
              dataIntegrityOk: sync?.dataIntegrityOk ?? false,
              backfillPending: sync?.backfillPending ?? anyBackfillPending,
              dataIntegrityErrors: sync?.errors ?? ['BACKFILL_PENDING'],
              isFinalEndpoint: false,
              runtimeConfig,
              runtimeConfigError: nativeV2ConfigError,
              guardrailHealthProof: rawGuardrailHealthProof,
            });
          } catch (evalErr) {
            // 闭环 B02：即使主统计异常，也必须独立输出 3h 实时事故安全状态，绝不静默吞没告警
            const rtMetrics = buildRealtimeSafetyMetricsFromEvents(
              spec,
              sync?.eventsByName ?? {},
              specWindows.reliableCutoffMs,
            );
            const rtSafety = evaluateRealtimeSafetyIncident(rtMetrics);
            return {
              id: spec.id,
              name: spec.name ?? 'L1 自动留作对照',
              experimentKey: spec.experimentKey,
              runId: spec.runId,
              runType: spec.runType ?? 'confirmatory',
              cohortScope: spec.cohortScope ?? null,
              metricMode: 'cohort_day_retention',
              preRegistration: { valid: false, errors: [evalErr?.message ?? 'EVAL_ERROR'] },
              canShip: false,
              allowAutoAdvance: false,
              decisionState: rtSafety.triggered ? 'KILL_INCIDENT' : 'GATE_FAIL',
              decisionReason: `统计异常降级（已保留独立实时安全通道）：${evalErr?.message ?? 'unknown'}`,
              publicDecisionReason: rtSafety.triggered ? 'KILL_INCIDENT' : 'GATE_FAIL',
              gate0: {
                status: 'GATE_FAIL',
                reasons: [evalErr?.message ?? 'EVAL_ERROR'],
                srm: { controlN: 0, variantN: 0, expectedVariantRatio: 0.5, pValue: null, status: 'FAIL' },
                attachmentByEvent: [],
                runtimeConfigVerificationStatus: 'FAILED',
              },
              realtimeSafety: rtSafety,
              sample: {
                cumulativeEnrolled: { control: 0, variant: 0 },
                cumulativeMatured: { control: 0, variant: 0, targetPerArm: spec.targetSamplePerArm ?? 3780 },
              },
              primary: null,
              guardrails: [],
              metrics: [],
              manualGates: ['请立即核查实时事故告警与统计异常日志'],
              cohortRetention: {
                verdict: rtSafety.triggered ? 'KILL_INCIDENT' : 'DATA_INVALID',
                reachedFinalFreeze: false,
                guardrailTelemetryStatus: 'UNMEASURABLE',
                diagnosticsSummary: { available: false, source: 'none' },
                realtimeSafety: rtSafety,
                realtimeSafetyRollbackTriggered: rtSafety.triggered,
                realtimeSafetyReasons: rtSafety.reasons,
              },
            };
          }
        }
        const effectiveSpec =
          spec.runType === 'confirmatory'
            ? { ...spec, decisionEnabled: false, interimKillCalibrated: false }
            : spec;
        return evaluateExperiment(effectiveSpec, sync?.eventsByName ?? {}, specWindows, {
          dataIntegrityOk: sync?.dataIntegrityOk ?? false,
          backfillPending: sync?.backfillPending ?? anyBackfillPending,
          dataIntegrityErrors: sync?.errors ?? ['BACKFILL_PENDING'],
          isFinalEndpoint: false,
          runtimeConfig,
        });
      });

      const allScopesDataIntegrityOk =
        !anyBackfillPending &&
        scopeSyncResults.size === specsByScope.size &&
        [...scopeSyncResults.values()].every((s) => s?.dataIntegrityOk === true);

      const runStatus = experiments.some(
        (e) => e.decisionState === 'KILL_INCIDENT' || e.realtimeSafety?.triggered === true,
      )
        ? 'KILL_INCIDENT'
        : anyBackfillPending
          ? 'BACKFILL_PENDING'
          : experiments.some((e) => e.decisionState === 'GATE_FAIL')
            ? 'GATE_FAIL'
            : 'OK';

      let promoHealth = null;
      if (!anyBackfillPending) {
        const promoScopeEvents = pickPromoScopeEvents(scopeSyncResults);
        if (promoScopeEvents) {
          promoHealth = buildPromoHealthSnapshot(promoScopeEvents, windows.instant);
        }
      }

      const rawReport = {
        schemaVersion: SCHEMA_VERSION,
        demo: false,
        mode: args.mode,
        runStatus,
        dataIntegrityOk: allScopesDataIntegrityOk,
        scheduledWindowKey: windowKey,
        revision,
        scheduledRunMs,
        actualRunMs,
        windows,
        siteStats,
        promoHealth,
        fetchStats: client.getStatsInfo(),
        experiments,
      };

      const publicReport = buildSanitizedPublicReport(rawReport);
      const md = renderExperimentMarkdownReport(rawReport);

      if (args.write) {
        fs.mkdirSync(REPORTS_DIR, { recursive: true });
        atomicWriteJson(path.join(REPORTS_DIR, `${windowKey}-r${revision}.json`), publicReport);
        atomicWriteText(path.join(REPORTS_DIR, `${windowKey}-r${revision}.md`), md);
        appendRegistrySnapshot(
          REGISTRY_PATH,
          {
            scheduledWindowKey: windowKey,
            revision,
            scheduledRunMs,
            actualRunMs,
            runStatus,
            dataIntegrityOk: allScopesDataIntegrityOk,
            experiments: publicReport.experiments.map((e) => ({
              id: e.id,
              runId: e.runId,
              decisionState: e.decisionState,
              gate0: e.gate0.status,
              maturedControl: e.sample.cumulativeMatured.control,
              maturedVariant: e.sample.cumulativeMatured.variant,
            })),
          },
          earliestT0Ms,
          args.intervalHours,
        );
      }

      console.log(md);

      if (anyBackfillPending) {
        console.log(
          JSON.stringify({
            status: 'BACKFILL_PENDING',
            message:
              '本轮请求预算已达上限，已完成桶已原子保存并推进断点游标；请运行 --mode backfill 续拉或等待下轮自动续拉',
            fetchStats: client.getStatsInfo(),
          }),
        );
        break;
      }
    }
  } catch (err) {
    const code = err instanceof UmamiClientError ? err.code : 'RUNTIME_ERROR';
    console.error(JSON.stringify({ status: code, message: err?.message ?? '运行异常（已脱敏）' }));
    process.exitCode = 2;
  } finally {
    clearTimeout(hardWatchdog);
    lock.release();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
