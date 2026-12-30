#!/usr/bin/env node
/**
 * 商业变现实验 v3 独立配置构建/校验工具（纯离线默认只输出 JSON，显式传 --out 或 --write 才落盘）。
 *
 * 用法示例：
 *   node scripts/promo-ab-config.mjs --status
 *   node scripts/promo-ab-config.mjs --validate /tmp/promo-ab-next.json
 *   node scripts/promo-ab-config.mjs --build-aa --exp promo_big_swing --run-id r001 --start 2026-12-30 --end 2027-01-01 --from-prod --out /tmp/r001-aa.json
 *   node scripts/promo-ab-config.mjs --build-ab --exp promo_big_swing --run-id r002 --start 2027-01-02 --end 2027-01-15 --from-prod --out /tmp/r002-ab.json
 *   node scripts/promo-ab-config.mjs --set-phase followup_only --from-prod --out /tmp/phase-next.json
 *   node scripts/promo-ab-config.mjs --kill --from-prod --out /tmp/kill-v3.json
 */

import fs from 'node:fs';
import path from 'node:path';

const PINNED_PROD_V2_URL = 'https://ipqc.cc/api/experiments?v=2';
const PINNED_PROD_V3_URL = 'https://ipqc.cc/api/experiments/promo-ab';
const MAX_BYTES = 16_384;
const SAFE_RUN_ID_RE = /^r\d{3}$/;
const STRICT_DAY_RE = /^20\d{2}-\d{2}-\d{2}$/;
const ALLOWED_PHASES = new Set(['recruiting', 'followup_only', 'reconciling']);
const ALLOWED_MODES = new Set(['off', 'aa', 'ab']);
const ALLOWED_CTA_EMPHASIS = new Set(['default', 'solid_accent']);
const ALLOWED_PRICE_BADGE = new Set(['off', 'usd_pill']);
const ALLOWED_COPY_LAYOUT = new Set(['legacy', 'scannable_terms', 'offer_receipt']);
const ALLOWED_ISSUE_OFFER_MODE = new Set(['legacy', 'pricing_direct_non_ai', 'contextual_non_ai']);
const ALLOWED_AI_OFFER_MODE = new Set(['legacy', 'ai_selection']);
const ALLOWED_HOME_SLOT_MODE = new Set(['legacy', 'after_todos_minimal']);

const ARM_KEYS = [
  'ctaEmphasis',
  'priceBadge',
  'copyLayout',
  'issueOfferMode',
  'aiOfferMode',
  'homeSlotMode',
];

const DEFAULT_ARM = Object.freeze({
  ctaEmphasis: 'default',
  priceBadge: 'off',
  copyLayout: 'legacy',
  issueOfferMode: 'legacy',
  aiOfferMode: 'legacy',
  homeSlotMode: 'legacy',
});

const VARIANT_ARMS = Object.freeze({
  promo_cta_ui: Object.freeze({
    ...DEFAULT_ARM,
    ctaEmphasis: 'solid_accent',
  }),
  promo_big_swing: Object.freeze({
    ...DEFAULT_ARM,
    ctaEmphasis: 'solid_accent',
    priceBadge: 'usd_pill',
    copyLayout: 'scannable_terms',
    issueOfferMode: 'pricing_direct_non_ai',
  }),
  promo_home_slot: Object.freeze({
    ...DEFAULT_ARM,
    homeSlotMode: 'after_todos_minimal',
  }),
  promo_offer_ai: Object.freeze({
    ...DEFAULT_ARM,
    aiOfferMode: 'ai_selection',
  }),
  promo_offer_non_ai: Object.freeze({
    ...DEFAULT_ARM,
    ctaEmphasis: 'solid_accent',
    priceBadge: 'usd_pill',
    copyLayout: 'offer_receipt',
    issueOfferMode: 'contextual_non_ai',
  }),
});

const ALLOWED_EXPS = Object.keys(VARIANT_ARMS);

function getArg(args, flag, fallback = '') {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return fallback;
  return args[idx + 1];
}

function isValidDay(raw) {
  if (typeof raw !== 'string' || !STRICT_DAY_RE.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function resolveV3Path() {
  const cacheDir = process.env.IPQC_CACHE_DIR?.trim() || path.join(process.cwd(), '.cache');
  return path.join(cacheDir, 'experiments.promo-ab.v3.json');
}

function atomicWritePrivate(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function assertExactKeys(obj, requiredKeys, optionalKeys, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`${label} 必须为对象`);
  }
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) throw new Error(`${label}.${k} 为未允许字段`);
  }
  for (const k of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) {
      throw new Error(`${label} 缺少必填字段 ${k}`);
    }
  }
}

function validateArmSpec(arm, label) {
  assertExactKeys(arm, ['ctaEmphasis'], ARM_KEYS.slice(1), label);
  const normalized = {
    ctaEmphasis: arm.ctaEmphasis,
    priceBadge: arm.priceBadge ?? 'off',
    copyLayout: arm.copyLayout ?? 'legacy',
    issueOfferMode: arm.issueOfferMode ?? 'legacy',
    aiOfferMode: arm.aiOfferMode ?? 'legacy',
    homeSlotMode: arm.homeSlotMode ?? 'legacy',
  };
  if (!ALLOWED_CTA_EMPHASIS.has(normalized.ctaEmphasis)) throw new Error(`${label}.ctaEmphasis 非法`);
  if (!ALLOWED_PRICE_BADGE.has(normalized.priceBadge)) throw new Error(`${label}.priceBadge 非法`);
  if (!ALLOWED_COPY_LAYOUT.has(normalized.copyLayout)) throw new Error(`${label}.copyLayout 非法`);
  if (!ALLOWED_ISSUE_OFFER_MODE.has(normalized.issueOfferMode)) throw new Error(`${label}.issueOfferMode 非法`);
  if (!ALLOWED_AI_OFFER_MODE.has(normalized.aiOfferMode)) throw new Error(`${label}.aiOfferMode 非法`);
  if (!ALLOWED_HOME_SLOT_MODE.has(normalized.homeSlotMode)) throw new Error(`${label}.homeSlotMode 非法`);
  return normalized;
}

function exactMatchArm(arm, expected) {
  return ARM_KEYS.every((k) => arm[k] === expected[k]);
}

function validatePromoAbConfig(cfg) {
  assertExactKeys(
    cfg,
    ['schemaVersion', 'version', 'updatedAt', 'enabled', 'active'],
    ['baseV2Version'],
    'root',
  );
  if (cfg.schemaVersion !== 'promo-ab-v3') throw new Error('schemaVersion 必须为 promo-ab-v3');
  if (!Number.isInteger(cfg.version) || cfg.version < 1) throw new Error('version 必须为 >= 1 的整数');
  if (typeof cfg.updatedAt !== 'string' || cfg.updatedAt.length < 1 || cfg.updatedAt.length > 64) {
    throw new Error('updatedAt 非法');
  }
  if (typeof cfg.enabled !== 'boolean') throw new Error('enabled 必须为布尔值');
  if (
    cfg.baseV2Version !== undefined &&
    cfg.baseV2Version !== null &&
    (!Number.isInteger(cfg.baseV2Version) || cfg.baseV2Version < 1)
  ) {
    throw new Error('baseV2Version 必须为 >= 1 的整数或 null');
  }
  if (cfg.active === null) {
    if (cfg.enabled) throw new Error('enabled=true 时 active 不可为 null');
    return;
  }
  const act = cfg.active;
  assertExactKeys(
    act,
    [
      'experimentId',
      'runId',
      'mode',
      'phase',
      'recruitStartDay',
      'recruitEndDay',
      'attributionWindowMinutes',
      'control',
      'variant',
    ],
    ['variantRatio', 'ttlDays', 'excludeActiveL1Cohort'],
    'active',
  );
  if (!Object.prototype.hasOwnProperty.call(VARIANT_ARMS, act.experimentId)) {
    throw new Error(`experimentId 非法: ${String(act.experimentId)}`);
  }
  if (typeof act.runId !== 'string' || !SAFE_RUN_ID_RE.test(act.runId)) {
    throw new Error('runId 必须符合 r+三位数字（如 r001）');
  }
  if (!ALLOWED_MODES.has(act.mode)) throw new Error('mode 必须为 off/aa/ab');
  if (!ALLOWED_PHASES.has(act.phase)) throw new Error('phase 必须为 recruiting/followup_only/reconciling');
  if (!isValidDay(act.recruitStartDay) || !isValidDay(act.recruitEndDay) || act.recruitEndDay < act.recruitStartDay) {
    throw new Error('recruitStartDay / recruitEndDay 非法或 end < start');
  }
  if (act.attributionWindowMinutes !== 60) throw new Error('attributionWindowMinutes 必须为 60');
  const ratio = act.variantRatio ?? 0.5;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
    throw new Error('variantRatio 必须为 (0, 1) 数字');
  }
  const ttl = act.ttlDays ?? 14;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 30) throw new Error('ttlDays 必须为 1..30 整数');
  if (act.excludeActiveL1Cohort !== undefined && typeof act.excludeActiveL1Cohort !== 'boolean') {
    throw new Error('excludeActiveL1Cohort 必须为布尔值');
  }
  const control = validateArmSpec(act.control, 'active.control');
  const variant = validateArmSpec(act.variant, 'active.variant');
  if (act.mode === 'aa') {
    if (!exactMatchArm(control, DEFAULT_ARM) || !exactMatchArm(variant, DEFAULT_ARM)) {
      throw new Error('aa 模式要求两臂 6 项开关均严格为基线默认');
    }
  } else if (act.mode === 'ab') {
    if (!exactMatchArm(control, DEFAULT_ARM)) {
      throw new Error(`${act.experimentId} ab 模式要求 control 为基线默认`);
    }
    if (!exactMatchArm(variant, VARIANT_ARMS[act.experimentId])) {
      throw new Error(`${act.experimentId} ab 模式要求 variant 严格匹配唯一允许的 6 字段组合`);
    }
  }
}

async function fetchJsonStrict(url) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 5000);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: ac.signal,
    });
    if (!res.ok) throw new Error(`请求 ${url} 失败: HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function loadProdState() {
  const [v2, v3] = await Promise.all([
    fetchJsonStrict(PINNED_PROD_V2_URL),
    fetchJsonStrict(PINNED_PROD_V3_URL),
  ]);
  if (v2?.sourceSchemaVersion !== 'v2' || !Number.isInteger(v2?.version)) {
    throw new Error('线上 /api/experiments?v=2 响应异常，拒绝基于未知基线生成草稿');
  }
  const promo = v2?.experiments?.ipsteady_promo;
  const standingOk = Boolean(
    promo &&
      promo.enabled === true &&
      promo.mode === 'off' &&
      promo.triggerMode === 'all' &&
      promo.control?.visible === true &&
      promo.variant?.visible === true,
  );
  const l1Active = (v2?.experiments?.home_baseline?.mode ?? 'off') !== 'off';
  if (v3?.ok !== true || v3?.protocolVersion !== 'promo-ab-v3' || !v3?.config) {
    throw new Error('线上 /api/experiments/promo-ab 响应异常');
  }
  const currentVersion = v3.source === 'default' ? 0 : v3.config.version;
  return {
    v2Version: v2.version,
    standingOk,
    l1Active,
    v3Source: v3.source,
    v3CurrentVersion: currentVersion,
    v3NextVersion: currentVersion + 1,
    v3Config: v3.config,
  };
}

function printUsage() {
  process.stderr.write(
    '用法：\n' +
      '  node scripts/promo-ab-config.mjs --status\n' +
      '  node scripts/promo-ab-config.mjs --validate <file.json>\n' +
      `  node scripts/promo-ab-config.mjs --build-aa [--exp ${ALLOWED_EXPS.join('|')}] --run-id r001 --start YYYY-MM-DD --end YYYY-MM-DD [--phase recruiting] [--from-prod | --version N] [--out <file> | --write]\n` +
      `  node scripts/promo-ab-config.mjs --build-ab [--exp ${ALLOWED_EXPS.join('|')}] --run-id r002 --start YYYY-MM-DD --end YYYY-MM-DD [--phase recruiting] [--from-prod | --version N] [--out <file> | --write]\n` +
      '  node scripts/promo-ab-config.mjs --set-phase <recruiting|followup_only|reconciling> [--from-prod | --base-file <file>] [--out <file> | --write]\n' +
      '  node scripts/promo-ab-config.mjs --kill [--from-prod | --base-file <file> | --version N] [--out <file> | --write]\n',
  );
}

async function main() {
  const args = process.argv.slice(2);
  const v3Path = resolveV3Path();

  if (args.includes('--validate')) {
    const file = getArg(args, '--validate', '');
    if (!file) throw new Error('--validate 需要传入 JSON 文件路径');
    const resolved = path.resolve(file);
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_BYTES) {
      throw new Error('待校验文件必须为普通文件且 <= 16KB');
    }
    const cfg = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    validatePromoAbConfig(cfg);
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        file: resolved,
        version: cfg.version,
        enabled: cfg.enabled,
        experimentId: cfg.active?.experimentId ?? null,
        runId: cfg.active?.runId ?? null,
        mode: cfg.active?.mode ?? null,
        phase: cfg.active?.phase ?? null,
        excludeActiveL1Cohort: cfg.active?.excludeActiveL1Cohort ?? null,
      }, null, 2)}\n`,
    );
    return;
  }

  if (args.includes('--status') || args.includes('--verify')) {
    if (args.includes('--from-prod')) {
      const prod = await loadProdState();
      process.stdout.write(`${JSON.stringify({ ok: true, prod }, null, 2)}\n`);
      return;
    }
    if (!fs.existsSync(v3Path)) {
      process.stdout.write(`${JSON.stringify({ ok: true, source: 'default', enabled: false, active: null }, null, 2)}\n`);
      return;
    }
    const raw = JSON.parse(fs.readFileSync(v3Path, 'utf8'));
    validatePromoAbConfig(raw);
    process.stdout.write(`${JSON.stringify({ ok: true, source: 'override', path: v3Path, config: raw }, null, 2)}\n`);
    return;
  }

  const fromProd = args.includes('--from-prod');
  const baseFile = getArg(args, '--base-file', '');
  const outFile = getArg(args, '--out', '');
  const isAa = args.includes('--build-aa');
  const isAb = args.includes('--build-ab');
  const isKill = args.includes('--kill');
  const setPhase = getArg(args, '--set-phase', '');

  let prodState = null;
  let baseCfg = null;
  if (fromProd) {
    prodState = await loadProdState();
    baseCfg = prodState.v3Config;
  } else if (baseFile) {
    baseCfg = JSON.parse(fs.readFileSync(path.resolve(baseFile), 'utf8'));
    validatePromoAbConfig(baseCfg);
  }

  const versionArg = getArg(args, '--version', '');
  const version = prodState
    ? prodState.v3NextVersion
    : versionArg
      ? Number(versionArg)
      : baseCfg
        ? baseCfg.version + 1
        : 1;
  const baseV2Arg = getArg(args, '--base-v2-version', '');
  const baseV2Version = prodState
    ? prodState.v2Version
    : baseV2Arg
      ? Number(baseV2Arg)
      : (baseCfg?.baseV2Version ?? null);

  let nextCfg;
  if (isKill) {
    nextCfg = {
      schemaVersion: 'promo-ab-v3',
      version,
      updatedAt: new Date().toISOString(),
      enabled: false,
      baseV2Version,
      active: null,
    };
  } else if (setPhase) {
    if (!ALLOWED_PHASES.has(setPhase)) {
      throw new Error('--set-phase 仅支持 recruiting | followup_only | reconciling');
    }
    if (!baseCfg?.active) {
      throw new Error('当前无活跃 v3 实验，无法切换 phase');
    }
    nextCfg = {
      ...baseCfg,
      version,
      updatedAt: new Date().toISOString(),
      baseV2Version,
      active: {
        ...baseCfg.active,
        phase: setPhase,
      },
    };
  } else if (isAa || isAb) {
    if (prodState && !prodState.standingOk) {
      throw new Error('线上 ipsteady_promo 未满足常驻 4 条件，拒绝构建启用草稿');
    }
    const expId = getArg(args, '--exp', 'promo_big_swing');
    if (!Object.prototype.hasOwnProperty.call(VARIANT_ARMS, expId)) {
      throw new Error(`--exp 仅支持 ${ALLOWED_EXPS.join(' | ')}`);
    }
    const runId = getArg(args, '--run-id', 'r001');
    const recruitStartDay = getArg(args, '--start', '');
    const recruitEndDay = getArg(args, '--end', '');
    const phase = getArg(args, '--phase', 'recruiting');
    if (!SAFE_RUN_ID_RE.test(runId)) {
      throw new Error('--run-id 必须符合 r+三位数字 规范（如 r001）');
    }
    if (!ALLOWED_PHASES.has(phase)) {
      throw new Error('--phase 仅支持 recruiting | followup_only | reconciling');
    }
    if (!isValidDay(recruitStartDay) || !isValidDay(recruitEndDay) || recruitEndDay < recruitStartDay) {
      throw new Error('--start / --end 必须为合法 YYYY-MM-DD 且 end >= start');
    }
    const requestedExcludeL1 = getArg(args, '--exclude-l1', 'true') !== 'false';
    const excludeActiveL1Cohort = prodState?.l1Active ? true : requestedExcludeL1;
    if (prodState?.l1Active && !requestedExcludeL1) {
      throw new Error('线上 L1 home_baseline 仍在活跃期，严禁传 --exclude-l1 false');
    }
    const controlArm = { ...DEFAULT_ARM };
    const variantArm = isAb ? { ...VARIANT_ARMS[expId] } : { ...DEFAULT_ARM };
    nextCfg = {
      schemaVersion: 'promo-ab-v3',
      version,
      updatedAt: new Date().toISOString(),
      enabled: true,
      baseV2Version,
      active: {
        experimentId: expId,
        runId,
        mode: isAb ? 'ab' : 'aa',
        phase,
        recruitStartDay,
        recruitEndDay,
        attributionWindowMinutes: 60,
        variantRatio: 0.5,
        ttlDays: 14,
        excludeActiveL1Cohort,
        control: controlArm,
        variant: variantArm,
      },
    };
  } else {
    printUsage();
    process.exit(1);
  }

  validatePromoAbConfig(nextCfg);
  const output = `${JSON.stringify(nextCfg, null, 2)}\n`;
  if (outFile) {
    const resolvedOut = path.resolve(outFile);
    atomicWritePrivate(resolvedOut, output);
    process.stderr.write(`已写入草稿 ${resolvedOut}（expectedVersion=${prodState ? prodState.v3CurrentVersion : Math.max(0, version - 1)}）\n`);
  }
  if (args.includes('--write')) {
    if (fs.existsSync(v3Path)) {
      JSON.parse(fs.readFileSync(v3Path, 'utf8'));
    }
    atomicWritePrivate(v3Path, output);
    process.stderr.write(`已原子写入 ${v3Path}\n`);
  }
  process.stdout.write(output);
}

main().catch((err) => {
  process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
