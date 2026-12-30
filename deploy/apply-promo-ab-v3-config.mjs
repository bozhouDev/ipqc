#!/usr/bin/env node
/**
 * VPS 受限 SSH 商业变现实验 v3 独立配置原子应用脚本（零外部依赖，纯 Node.js 22）。
 *
 * 与 v1/v2 `deploy/apply-experiments-config.mjs` 共用 `.experiments.global.lock` 全局写锁，
 * 写入独立文件 `/opt/ipqc/cache/experiments.promo-ab.v3.json`，绝不改动 v1/v2 或 L1。
 *
 * 用法：
 *   node deploy/apply-promo-ab-v3-config.mjs --file /opt/ipqc/cache/experiments.promo-ab.v3.incoming.json --expected-version <N> [--target <path>]
 *
 * 首建规则：目标文件不存在时仅允许 `--expected-version 0` 且 incoming.version === 1；
 * 已有文件时必须满足 current.version === expectedVersion 且 incoming.version === expectedVersion + 1。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 16_384;
const DEFAULT_TARGET_PATH = '/opt/ipqc/cache/experiments.promo-ab.v3.json';
const SAFE_RUN_ID_RE = /^r\d{3}$/;
const STRICT_DAY_RE = /^20\d{2}-\d{2}-\d{2}$/;

const ALLOWED_MODES = new Set(['off', 'aa', 'ab']);
const ALLOWED_PHASES = new Set(['recruiting', 'followup_only', 'reconciling']);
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

const ALLOWED_EXPERIMENT_IDS = new Set(Object.keys(VARIANT_ARMS));

function parseArgs(argv) {
  const out = { file: null, expectedVersion: null, target: DEFAULT_TARGET_PATH };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--file' && argv[i + 1]) {
      out.file = argv[++i];
    } else if (a === '--expected-version' && argv[i + 1]) {
      out.expectedVersion = Number(argv[++i]);
    } else if (a === '--target' && argv[i + 1]) {
      out.target = argv[++i];
    }
  }
  return out;
}

function isValidStrictDay(raw) {
  if (typeof raw !== 'string' || !STRICT_DAY_RE.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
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

function assertArmSpec(arm, label) {
  assertExactKeys(arm, ['ctaEmphasis'], ARM_KEYS.slice(1), label);
  const normalized = {
    ctaEmphasis: arm.ctaEmphasis,
    priceBadge: arm.priceBadge ?? 'off',
    copyLayout: arm.copyLayout ?? 'legacy',
    issueOfferMode: arm.issueOfferMode ?? 'legacy',
    aiOfferMode: arm.aiOfferMode ?? 'legacy',
    homeSlotMode: arm.homeSlotMode ?? 'legacy',
  };
  if (!ALLOWED_CTA_EMPHASIS.has(normalized.ctaEmphasis)) {
    throw new Error(`${label}.ctaEmphasis 非法`);
  }
  if (!ALLOWED_PRICE_BADGE.has(normalized.priceBadge)) {
    throw new Error(`${label}.priceBadge 非法`);
  }
  if (!ALLOWED_COPY_LAYOUT.has(normalized.copyLayout)) {
    throw new Error(`${label}.copyLayout 非法`);
  }
  if (!ALLOWED_ISSUE_OFFER_MODE.has(normalized.issueOfferMode)) {
    throw new Error(`${label}.issueOfferMode 非法`);
  }
  if (!ALLOWED_AI_OFFER_MODE.has(normalized.aiOfferMode)) {
    throw new Error(`${label}.aiOfferMode 非法`);
  }
  if (!ALLOWED_HOME_SLOT_MODE.has(normalized.homeSlotMode)) {
    throw new Error(`${label}.homeSlotMode 非法`);
  }
  return normalized;
}

function exactMatchArmSpec(arm, expected) {
  return ARM_KEYS.every((k) => arm[k] === expected[k]);
}

function assertPromoAbV3Shape(cfg) {
  assertExactKeys(
    cfg,
    ['schemaVersion', 'version', 'updatedAt', 'enabled', 'active'],
    ['baseV2Version'],
    'root',
  );
  if (cfg.schemaVersion !== 'promo-ab-v3') {
    throw new Error('root.schemaVersion 必须严格为 promo-ab-v3');
  }
  if (!Number.isInteger(cfg.version) || cfg.version < 1) {
    throw new Error('root.version 必须为 >= 1 的整数');
  }
  if (typeof cfg.updatedAt !== 'string' || cfg.updatedAt.length < 1 || cfg.updatedAt.length > 64) {
    throw new Error('root.updatedAt 非法');
  }
  if (typeof cfg.enabled !== 'boolean') {
    throw new Error('root.enabled 必须为布尔值');
  }
  if (
    cfg.baseV2Version !== undefined &&
    cfg.baseV2Version !== null &&
    (!Number.isInteger(cfg.baseV2Version) || cfg.baseV2Version < 1)
  ) {
    throw new Error('root.baseV2Version 必须为 >= 1 的整数或 null');
  }

  if (cfg.active === null) {
    if (cfg.enabled) {
      // 允许 enabled=true 且 active=null 吗？保守拒绝，避免启用空实验。
      throw new Error('root.enabled=true 时 active 不可为 null');
    }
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
  if (!ALLOWED_EXPERIMENT_IDS.has(act.experimentId)) {
    throw new Error(`active.experimentId 非法: ${String(act.experimentId)}`);
  }
  if (typeof act.runId !== 'string' || !SAFE_RUN_ID_RE.test(act.runId)) {
    throw new Error('active.runId 必须符合 r+三位数字（如 r001）');
  }
  if (!ALLOWED_MODES.has(act.mode)) {
    throw new Error('active.mode 必须为 off/aa/ab');
  }
  if (!ALLOWED_PHASES.has(act.phase)) {
    throw new Error('active.phase 必须为 recruiting/followup_only/reconciling');
  }
  if (!isValidStrictDay(act.recruitStartDay) || !isValidStrictDay(act.recruitEndDay)) {
    throw new Error('active.recruitStartDay / recruitEndDay 必须为合法 YYYY-MM-DD');
  }
  if (act.recruitEndDay < act.recruitStartDay) {
    throw new Error('active.recruitEndDay 必须 >= recruitStartDay');
  }
  if (act.attributionWindowMinutes !== 60) {
    throw new Error('active.attributionWindowMinutes 必须为 60');
  }
  const variantRatio = act.variantRatio ?? 0.5;
  if (typeof variantRatio !== 'number' || !Number.isFinite(variantRatio) || variantRatio <= 0 || variantRatio >= 1) {
    throw new Error('active.variantRatio 必须为 (0,1) 开区间数字');
  }
  const ttlDays = act.ttlDays ?? 14;
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 30) {
    throw new Error('active.ttlDays 必须为 1..30 整数');
  }
  const excludeActiveL1Cohort = act.excludeActiveL1Cohort ?? true;
  if (typeof excludeActiveL1Cohort !== 'boolean') {
    throw new Error('active.excludeActiveL1Cohort 必须为布尔值');
  }

  const control = assertArmSpec(act.control, 'active.control');
  const variant = assertArmSpec(act.variant, 'active.variant');

  if (act.mode === 'aa') {
    if (!exactMatchArmSpec(control, DEFAULT_ARM) || !exactMatchArmSpec(variant, DEFAULT_ARM)) {
      throw new Error('aa 模式要求 control 与 variant 6 项开关均严格为基线默认');
    }
  } else if (act.mode === 'ab') {
    if (!exactMatchArmSpec(control, DEFAULT_ARM)) {
      throw new Error(`${act.experimentId} 在 ab 模式要求 control 6 项开关全部为基线默认`);
    }
    if (!exactMatchArmSpec(variant, VARIANT_ARMS[act.experimentId])) {
      throw new Error(`${act.experimentId} 在 ab 模式要求 variant 严格匹配唯一允许的 6 字段组合`);
    }
    if (cfg.enabled && exactMatchArmSpec(control, variant)) {
      throw new Error('enabled=true 且 mode=ab 时两臂配置必须互异');
    }
  }
}

function readSiblingBaseState(targetDir) {
  const v2Path = path.join(targetDir, 'experiments.v2.json');
  const v1Path = path.join(targetDir, 'experiments.json');
  const chosenPath = fs.existsSync(v2Path) ? v2Path : fs.existsSync(v1Path) ? v1Path : null;
  if (!chosenPath) return null;

  const stat = fs.lstatSync(chosenPath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_BYTES) {
    throw new Error(`底层基线文件异常: ${path.basename(chosenPath)}`);
  }
  const raw = JSON.parse(fs.readFileSync(chosenPath, 'utf8'));
  const promo = raw?.experiments?.ipsteady_promo;
  const standingOk = Boolean(
    promo &&
      promo.enabled === true &&
      promo.mode === 'off' &&
      promo.triggerMode === 'all' &&
      promo.control?.visible === true &&
      promo.variant?.visible === true,
  );
  const homeBaselineMode = raw?.experiments?.home_baseline?.mode ?? 'off';
  const version = Number.isInteger(raw?.version) ? raw.version : null;
  return {
    path: chosenPath,
    version,
    standingOk,
    l1Active: homeBaselineMode !== 'off',
  };
}

function acquireGlobalLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const token = crypto.randomBytes(12).toString('hex');
  const payload = JSON.stringify({ pid: process.pid, token, startedAt: Date.now() });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const tmp = `${lockPath}.tmp.${process.pid}.${token}.${attempt}`;
    try {
      fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
      fs.linkSync(tmp, lockPath);
      fs.unlinkSync(tmp);
      return token;
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
      if (err && err.code !== 'EEXIST') throw err;
      const waitUntil = Date.now() + 50;
      while (Date.now() < waitUntil) {
        // short bounded spin matching store lock behavior
      }
    }
  }
  throw new Error('获取 .experiments.global.lock 超时，请稍后重试');
}

function releaseGlobalLock(lockPath, token) {
  try {
    const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (cur?.token === token) fs.unlinkSync(lockPath);
  } catch {
    // ignore
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (
    !args.file ||
    !Number.isInteger(args.expectedVersion) ||
    args.expectedVersion < 0
  ) {
    process.stderr.write(
      '用法：node deploy/apply-promo-ab-v3-config.mjs --file <incoming.json> --expected-version <N> [--target <path>]\n',
    );
    process.exit(1);
  }

  const incomingPath = path.resolve(args.file);
  const targetPath = path.resolve(args.target);
  const targetDir = path.dirname(targetPath);
  const lockPath = path.join(targetDir, '.experiments.global.lock');

  const inStat = fs.lstatSync(incomingPath);
  if (inStat.isSymbolicLink() || !inStat.isFile()) {
    throw new Error('incoming 文件必须是普通文件且禁止符号链接');
  }
  if (inStat.size > MAX_BYTES) {
    throw new Error(`incoming 文件超过 ${MAX_BYTES} 字节上限`);
  }

  const incoming = JSON.parse(fs.readFileSync(incomingPath, 'utf8'));
  assertPromoAbV3Shape(incoming);

  fs.mkdirSync(targetDir, { recursive: true });
  const token = acquireGlobalLock(lockPath);
  try {
    const siblingBase = readSiblingBaseState(targetDir);

    if (incoming.enabled) {
      if (siblingBase) {
        if (!siblingBase.standingOk) {
          throw new Error(
            `底层 ${path.basename(siblingBase.path)} 的 ipsteady_promo 未满足常驻 4 条件（enabled=true, mode=off, triggerMode=all, control/variant.visible=true），拒绝启用 v3`,
          );
        }
        if (
          incoming.baseV2Version !== undefined &&
          incoming.baseV2Version !== null &&
          siblingBase.version !== incoming.baseV2Version
        ) {
          throw new Error(
            `baseV2Version 不匹配：incoming=${incoming.baseV2Version}，实际磁盘=${String(siblingBase.version)}`,
          );
        }
        if (siblingBase.l1Active && incoming.active?.excludeActiveL1Cohort === false) {
          throw new Error('底层 L1 home_baseline 仍在活跃期，严禁将 excludeActiveL1Cohort 设为 false');
        }
      }
    }

    const exists = fs.existsSync(targetPath);
    if (!exists) {
      if (args.expectedVersion !== 0) {
        throw new Error(`目标文件尚不存在，首建必须传 --expected-version 0（收到 ${args.expectedVersion}）`);
      }
      if (incoming.version !== 1) {
        throw new Error(`目标文件尚不存在，首建 version 必须为 1（收到 ${incoming.version}）`);
      }
    } else {
      const curStat = fs.lstatSync(targetPath);
      if (curStat.isSymbolicLink() || !curStat.isFile()) {
        throw new Error('目标文件类型非法（禁止符号链接）');
      }
      const current = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
      if (!Number.isInteger(current?.version) || current.version !== args.expectedVersion) {
        throw new Error(
          `乐观锁版本冲突：expected=${args.expectedVersion}，current=${String(current?.version)}`,
        );
      }
      if (incoming.version !== args.expectedVersion + 1) {
        throw new Error(
          `版本号必须严格递增 1：expectedNext=${args.expectedVersion + 1}，incoming=${incoming.version}`,
        );
      }
    }

    const serialized = `${JSON.stringify(incoming, null, 2)}\n`;
    if (Buffer.byteLength(serialized, 'utf8') > MAX_BYTES) {
      throw new Error('序列化后超过 16KB 上限');
    }

    const prevRaw = exists ? fs.readFileSync(targetPath, 'utf8') : null;
    const nonce = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    const tmpTarget = `${targetPath}.tmp.${nonce}`;
    let renamed = false;
    try {
      fs.writeFileSync(tmpTarget, serialized, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpTarget, targetPath);
      renamed = true;

      const verify = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
      assertPromoAbV3Shape(verify);
      if (verify.version !== incoming.version) {
        throw new Error('写后回读版本号不一致');
      }
      fs.chmodSync(targetPath, 0o600);
    } catch (err) {
      if (renamed) {
        try {
          if (prevRaw !== null) {
            const rec = `${targetPath}.recover.${nonce}`;
            fs.writeFileSync(rec, prevRaw, { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(rec, targetPath);
          } else if (fs.existsSync(targetPath)) {
            fs.unlinkSync(targetPath);
          }
        } catch {
          // best-effort rollback
        }
      }
      try {
        if (fs.existsSync(tmpTarget)) fs.unlinkSync(tmpTarget);
      } catch {
        // ignore
      }
      throw err;
    }

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        schemaVersion: 'promo-ab-v3',
        target: targetPath,
        version: incoming.version,
        enabled: incoming.enabled,
        experimentId: incoming.active?.experimentId ?? null,
        runId: incoming.active?.runId ?? null,
        mode: incoming.active?.mode ?? null,
        phase: incoming.active?.phase ?? null,
      })}\n`,
    );
  } finally {
    releaseGlobalLock(lockPath, token);
  }
}

try {
  main();
} catch (err) {
  process.stderr.write(`错误：${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
