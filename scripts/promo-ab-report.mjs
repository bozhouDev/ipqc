#!/usr/bin/env node
/**
 * 独立商业变现实验 v3 只读观测与序贯早停报表 CLI（与 L1 ab-report.mjs 100% 物理隔离）。
 *
 * 独立资源：
 *   - 台账：docs/experiments/promo-ab-registry.json
 *   - 报告：docs/experiments/promo-ab-reports/
 *   - 缓存 scope：promo-ab-v3-<experimentKey>（共享 ~/.cache/ipqc-ab 目录但桶命名空间完全隔离）
 *
 * 用法：
 *   node scripts/promo-ab-report.mjs --demo
 *   node scripts/promo-ab-report.mjs --check-auth
 *   node scripts/promo-ab-report.mjs --mode live --fetch-prod-config [--write] [--budget 60]
 *   node scripts/promo-ab-report.mjs --mode live --runtime-config /tmp/promo-ab.json [--window-end 2027-01-05T09:55:00+08:00] [--write]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  atomicWriteJson,
  atomicWriteText,
  DEFAULT_CACHE_DIR,
  DEFAULT_CONFIG_DIR,
  loadOrCreateHmacKey,
  syncEventsWithStatefulCache,
} from './lib/ab/cache.mjs';
import { evaluatePromoAbExperiment } from './lib/ab/promo-ab-stats.mjs';
import { createRunMemoizedClient, formatWindowKeyUtc8 } from './lib/ab/schedule-utils.mjs';
import {
  createUmamiClient,
  DEFAULT_EXTERNAL_ENV_PATH,
  loadExternalCredentials,
  UmamiClientError,
} from './lib/ab/umami-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PINNED_PROD_V3_URL = 'https://ipqc.cc/api/experiments/promo-ab';
const PROMO_AB_EVENTS = ['promo_ab_enroll', 'promo_ab_outcome', 'promo_ab_diag'];
const DEFAULT_LIVE_BUDGET = 60;
const SEALING_DELAY_MINUTES = 15;

function getArg(args, flag, fallback = '') {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return fallback;
  return args[idx + 1];
}

function pct(val) {
  return val === null || val === undefined || !Number.isFinite(val)
    ? '不可测'
    : `${(val * 100).toFixed(2)}%`;
}

function pp(val) {
  return val === null || val === undefined || !Number.isFinite(val)
    ? '不可测'
    : `${val >= 0 ? '+' : ''}${(val * 100).toFixed(2)}pp`;
}

function makeDemoDataset() {
  const t0Ms = Date.UTC(2027, 0, 5, 0, 0, 0); // 2027-01-05 08:00 CST
  const reliableCutoffMs = t0Ms + 72 * 3_600_000;
  const enrollEvents = [];
  const outcomeEvents = [];
  const diagEvents = [];
  const expKey = 'promo_big_swing_ab_r001';

  const day = '2027-01-05';
  for (let h = 8; h <= 20; h += 1) {
    const hour = String(h).padStart(2, '0');
    const nPerArm = 250;
    for (const arm of ['control', 'variant']) {
      const clickRate = arm === 'control' ? 0.032 : 0.048;
      const viewRate = arm === 'control' ? 0.78 : 0.79;
      const afterViewClickRate = arm === 'control' ? 0.029 : 0.041;
      const failRate = 0.012;
      const taskRate = 0.18;

      for (let i = 0; i < nPerArm; i += 1) {
        const vp = i % 3 === 0 ? 'mobile' : 'desktop';
        enrollEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, viewport: vp } });
        diagEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, event_type: 'enroll', outcome: 'attempted' } });
        if (i < Math.round(nPerArm * viewRate)) {
          outcomeEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, outcome_kind: 'first_view', outcome_window: '60m', viewport: vp } });
        }
        if (i < Math.round(nPerArm * clickRate)) {
          outcomeEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, outcome_kind: 'first_any_click', outcome_window: '60m', viewport: vp } });
          outcomeEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, outcome_kind: 'first_any_click', outcome_window: '24h', viewport: vp } });
        }
        if (i < Math.round(nPerArm * afterViewClickRate)) {
          outcomeEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, outcome_kind: 'first_after_view_click', outcome_window: '60m', viewport: vp } });
        }
        if (i < Math.round(nPerArm * failRate)) {
          outcomeEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, outcome_kind: 'next_scan_fail', outcome_window: '60m', viewport: vp } });
        }
        if (i < Math.round(nPerArm * taskRate)) {
          outcomeEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, outcome_kind: 'adjacent_task', outcome_window: '60m', viewport: vp } });
        }
      }
      diagEvents.push({ props: { experiment: expKey, arm, cohort_day: day, cohort_hour: hour, event_type: 'enroll', outcome: 'expired_unknown' } });
    }
  }

  return {
    spec: {
      experimentId: 'promo_big_swing',
      runId: 'r001',
      mode: 'ab',
      experimentKey: expKey,
      attributionWindowMinutes: 60,
      sealingDelayMinutes: SEALING_DELAY_MINUTES,
      minDurationHours: 24,
      maxDurationHours: 336,
      minMaturedPerArm: 1000,
      maxSamplePerArm: 4000,
      totalAlpha: 0.05,
      concurrentPrimaryTests: 1,
      deltaMinFixed: 0.005,
      variantRatio: 0.5,
    },
    enrollEvents,
    outcomeEvents,
    diagEvents,
    reliableCutoffMs,
    t0Ms,
  };
}

function renderMarkdown(result, extra = {}) {
  const p = result.primary;
  const g0 = result.gate0;
  const lines = [
    `# IPQC 商业变现实验 v3 观测简报（${result.experimentKey}）`,
    '',
    `- **裁决状态**：\`${result.decision}\`（自动全量=\`${result.autoShipAllowed}\`）`,
    `- **说明**：${result.decisionReason}`,
    `- **已运行**：${result.elapsedHours.toFixed(1)}h · **Gate 0**：\`${g0.status}\` · **SRM p**：${g0.srmTotal.pValue?.toFixed(4) ?? '不可测'} · **孤儿桶**：${g0.orphanBuckets.length}`,
    `- **投递丢失率**：对照 ${pct(g0.diagLoss.lossRateA)} / 实验 ${pct(g0.diagLoss.lossRateB)}`,
    ...(extra.phase ? [`- **当前阶段**：\`${extra.phase}\` · **数据完整**：\`${String(extra.dataIntegrityOk)}\``] : []),
    '',
    '## 一、主指标与序贯边界',
    '',
    '| 指标 | 对照组 | 实验组 | 差值 | 序贯重复 CI | 固定商业门槛 |',
    '|---|---:|---:|---:|---:|---:|',
    `| ${p.label} | ${p.xA}/${p.nA} (${pct(p.rateA)}) | ${p.xB}/${p.nB} (${pct(p.rateB)}) | ${pp(p.diff)} | [${pp(p.sequentialCi.lower)}, ${pp(p.sequentialCi.upper)}] (z=${p.sequentialCi.zCrit.toFixed(2)}) | +${(p.deltaMinFixed * 100).toFixed(2)}pp |`,
    '',
    `- **快点拆解（<1s 未满曝光即点击）**：对照 ${result.counts.fastClicks60m.control} 次 / 实验 ${result.counts.fastClicks60m.variant} 次`,
    `- **辅助诊断（NON-DECISIONAL）**：Beta(1,1) P(B>A)=${pct(result.bayesianDiagnostic.probBBeatsA)} · Expected Loss=${result.bayesianDiagnostic.expectedLossB_pp?.toFixed(3) ?? '不可测'}pp · Exact Bayes Factor=${result.bayesianDiagnostic.conditionalExactEValue?.toFixed(2) ?? '不可测'}`,
    '',
    '## 二、必需护栏（单侧 95% Newcombe-Wilson 非劣检验）',
    '',
    '| 护栏 | 对照组 | 实验组 | 差值 | 容忍界 | 状态 |',
    '|---|---:|---:|---:|---:|---|',
    ...result.guardrails.map(
      (g) =>
        `| ${g.label} | ${g.xA}/${g.nA} (${pct(g.rateA)}) | ${g.xB}/${g.nB} (${pct(g.rateB)}) | ${pp(g.diff)} | ±${(g.margin * 100).toFixed(2)}pp | \`${g.status}\` |`,
    ),
    '',
  ];
  return lines.join('\n');
}

function loadRegistry(registryPath) {
  if (!fs.existsSync(registryPath)) {
    return {
      schemaVersion: 'promo-ab-v3-registry-1',
      active: null,
      queue: [],
      snapshots: [],
      archived: [],
    };
  }
  return JSON.parse(fs.readFileSync(registryPath, 'utf8'));
}

async function loadLiveConfig(args) {
  const runtimePath = getArg(args, '--runtime-config', '');
  if (runtimePath) {
    const raw = JSON.parse(fs.readFileSync(path.resolve(runtimePath), 'utf8'));
    return raw?.config && raw?.protocolVersion === 'promo-ab-v3' ? raw.config : raw;
  }
  if (args.includes('--fetch-prod-config')) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    try {
      const res = await fetch(PINNED_PROD_V3_URL, {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: ac.signal,
      });
      if (!res.ok) throw new Error(`拉取线上 promo-ab 配置失败: HTTP ${res.status}`);
      const json = await res.json();
      if (json?.ok !== true || !json?.config) {
        throw new Error('线上 /api/experiments/promo-ab 响应结构非法');
      }
      return json.config;
    } finally {
      clearTimeout(timer);
    }
  }
  const cacheDir = process.env.IPQC_CACHE_DIR?.trim() || path.join(REPO_ROOT, '.cache');
  const localPath = path.join(cacheDir, 'experiments.promo-ab.v3.json');
  if (fs.existsSync(localPath)) {
    return JSON.parse(fs.readFileSync(localPath, 'utf8'));
  }
  return {
    schemaVersion: 'promo-ab-v3',
    version: 0,
    enabled: false,
    active: null,
  };
}

async function runCheckAuth() {
  const creds = loadExternalCredentials(DEFAULT_EXTERNAL_ENV_PATH);
  const client = createUmamiClient({
    baseUrl: creds.baseUrl,
    websiteId: creds.websiteId,
    apiToken: creds.apiToken,
    username: creds.username,
    password: creds.password,
    requestBudget: 10,
  });
  const authRes = await client.authenticate();
  const probeEnd = Date.now();
  const probeCount = await client.getExactEventCount('promo_ab_enroll', probeEnd - 60_000, probeEnd);
  const probePivot = await client.probePivotReadAccess('promo_ab_enroll', probeEnd - 60_000, probeEnd);
  const ok = Boolean(probeCount.ok && probePivot.ok);
  process.stdout.write(
    `${JSON.stringify({
      status: ok ? 'AUTH_OK' : 'AUTH_PROBE_DEGRADED',
      authMode: authRes.authMode,
      eventsCountReadVerified: probeCount.ok,
      pivotRowReadVerified: probePivot.ok,
    })}\n`,
  );
  if (!ok) process.exitCode = 2;
}

async function runLive(args) {
  const registryPath =
    process.env.IPQC_PROMO_AB_REGISTRY_PATH?.trim() ||
    path.join(REPO_ROOT, 'docs', 'experiments', 'promo-ab-registry.json');
  const reportsDir =
    process.env.IPQC_PROMO_AB_REPORTS_DIR?.trim() ||
    path.join(REPO_ROOT, 'docs', 'experiments', 'promo-ab-reports');
  const shouldWrite = args.includes('--write');
  const budgetRaw = Number(getArg(args, '--budget', String(DEFAULT_LIVE_BUDGET)));
  const requestBudget =
    Number.isInteger(budgetRaw) && budgetRaw >= 10 && budgetRaw <= 150
      ? budgetRaw
      : DEFAULT_LIVE_BUDGET;

  const cfg = await loadLiveConfig(args);
  if (!cfg || !cfg.enabled || !cfg.active || cfg.active.mode === 'off') {
    process.stdout.write(
      `${JSON.stringify({
        status: 'IDLE_NO_ACTIVE_PROMO_AB',
        enabled: Boolean(cfg?.enabled),
        version: cfg?.version ?? null,
        message: 'promo-ab-v3 当前未启用活跃实验，跳过拉数。',
      })}\n`,
    );
    return;
  }

  const act = cfg.active;
  const experimentKey = `${act.experimentId}_${act.mode}_${act.runId}`;
  const cohortScope = `promo-ab-v3-${experimentKey}`;
  const registry = loadRegistry(registryPath);
  const t0Ms =
    registry.active?.experimentKey === experimentKey &&
    typeof registry.active?.t0Iso === 'string' &&
    Number.isFinite(Date.parse(registry.active.t0Iso))
      ? Date.parse(registry.active.t0Iso)
      : Date.parse(`${act.recruitStartDay}T00:00:00+08:00`);

  const windowEndRaw = getArg(args, '--window-end', '');
  const nowMs = windowEndRaw ? Date.parse(windowEndRaw) : Date.now();
  if (!Number.isFinite(nowMs)) {
    throw new Error(`非法 --window-end 时间: ${windowEndRaw}`);
  }
  const reliableCutoffMs = Math.floor((nowMs - SEALING_DELAY_MINUTES * 60_000) / 60_000) * 60_000;
  if (reliableCutoffMs <= t0Ms) {
    process.stdout.write(
      `${JSON.stringify({
        status: 'WAITING_FIRST_BUCKET',
        experimentKey,
        t0Iso: new Date(t0Ms).toISOString(),
        reliableCutoffIso: new Date(reliableCutoffMs).toISOString(),
      })}\n`,
    );
    return;
  }

  const creds = loadExternalCredentials(DEFAULT_EXTERNAL_ENV_PATH);
  const hmacKey = loadOrCreateHmacKey(DEFAULT_CONFIG_DIR);
  const client = createRunMemoizedClient(
    createUmamiClient({
      baseUrl: creds.baseUrl,
      websiteId: creds.websiteId,
      apiToken: creds.apiToken,
      username: creds.username,
      password: creds.password,
      requestBudget,
    }),
  );
  await client.authenticate();

  const sync = await syncEventsWithStatefulCache({
    client,
    websiteId: creds.websiteId,
    cohortScope,
    eventNames: PROMO_AB_EVENTS,
    t0Ms,
    cutoffExclusiveMs: reliableCutoffMs,
    cacheDir: DEFAULT_CACHE_DIR,
    hmacKey,
    nowMs,
    retentionDays: 35,
  });

  const spec = {
    experimentId: act.experimentId,
    runId: act.runId,
    mode: act.mode,
    experimentKey,
    attributionWindowMinutes: act.attributionWindowMinutes ?? 60,
    sealingDelayMinutes: SEALING_DELAY_MINUTES,
    minDurationHours: act.mode === 'aa' ? 24 : 48,
    maxDurationHours: 336,
    minMaturedPerArm: act.mode === 'aa' ? 600 : 1000,
    maxSamplePerArm: 18_000,
    totalAlpha: 0.05,
    concurrentPrimaryTests: 1,
    deltaMinFixed: 0.005,
    variantRatio: act.variantRatio ?? 0.5,
  };

  const result = evaluatePromoAbExperiment({
    spec,
    enrollEvents: sync.eventsByName.promo_ab_enroll ?? [],
    outcomeEvents: sync.eventsByName.promo_ab_outcome ?? [],
    diagEvents: sync.eventsByName.promo_ab_diag ?? [],
    reliableCutoffMs,
    t0Ms,
  });

  const md = renderMarkdown(result, {
    phase: act.phase,
    dataIntegrityOk: sync.dataIntegrityOk,
  });

  if (shouldWrite) {
    fs.mkdirSync(reportsDir, { recursive: true });
    const windowKey = formatWindowKeyUtc8(nowMs);
    const mdPath = path.join(reportsDir, `${windowKey}-${experimentKey}.md`);
    const jsonPath = path.join(reportsDir, `${windowKey}-${experimentKey}.json`);
    const payload = {
      generatedAtIso: new Date(nowMs).toISOString(),
      windowKey,
      experimentKey,
      phase: act.phase,
      dataIntegrityOk: sync.dataIntegrityOk,
      backfillPending: sync.backfillPending,
      syncStats: sync.stats,
      syncErrors: sync.errors,
      fetchStats: client.getStatsInfo(),
      result,
    };
    atomicWriteText(mdPath, `${md}\n`);
    atomicWriteJson(jsonPath, payload);

    registry.active = {
      experimentKey,
      experimentId: act.experimentId,
      runId: act.runId,
      mode: act.mode,
      phase: act.phase,
      t0Iso: new Date(t0Ms).toISOString(),
      cohortScope,
      lastReportAtIso: payload.generatedAtIso,
      lastDecision: result.decision,
    };
    registry.snapshots = Array.isArray(registry.snapshots) ? registry.snapshots : [];
    registry.snapshots.push({
      windowKey,
      experimentKey,
      phase: act.phase,
      decision: result.decision,
      dataIntegrityOk: sync.dataIntegrityOk,
      maturedControl: result.primary.nA,
      maturedVariant: result.primary.nB,
      srmP: result.gate0.srmTotal.pValue,
      reportFile: path.basename(mdPath),
    });
    atomicWriteJson(registryPath, registry);
  }

  process.stdout.write(`${md}\n`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--demo')) {
    const demo = makeDemoDataset();
    const res = evaluatePromoAbExperiment(demo);
    process.stdout.write(`${renderMarkdown(res)}\n`);
    return;
  }
  if (args.includes('--check-auth')) {
    await runCheckAuth();
    return;
  }
  if (getArg(args, '--mode', '') === 'live') {
    await runLive(args);
    return;
  }
  process.stderr.write(
    '用法：\n' +
      '  node scripts/promo-ab-report.mjs --demo\n' +
      '  node scripts/promo-ab-report.mjs --check-auth\n' +
      '  node scripts/promo-ab-report.mjs --mode live [--fetch-prod-config | --runtime-config <file>] [--window-end <iso>] [--budget 60] [--write]\n',
  );
  process.exit(1);
}

main().catch((err) => {
  const code = err instanceof UmamiClientError ? err.code : 'REPORT_ERROR';
  process.stderr.write(`${JSON.stringify({ status: code, message: err instanceof Error ? err.message : String(err) })}\n`);
  process.exit(code === 'SKIPPED_NO_CREDENTIALS' ? 0 : 2);
});
