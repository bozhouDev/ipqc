#!/usr/bin/env node
/**
 * IPQC 轻量自动挡运行时 AB 配置管理工具（仅人工在受控开发机执行，生成校验后的 JSON 再经受限 SSH 原子更新 VPS /opt/ipqc/cache/experiments.json）。
 * 绝不通过 HTTP 传输管理密钥，也不在基线未知时擅自生成全量覆盖文件（回应 P0-R2-03 / P1-R2-01）。
 *
 * 用法：
 *   npx tsx scripts/ab-config.mjs --show [local|prod]
 *   npx tsx scripts/ab-config.mjs --validate <file.json>
 *   npx tsx scripts/ab-config.mjs --verify-r004 [--from-prod | --file <file.json>]
 *   npx tsx scripts/ab-config.mjs --enable-r004 [--from-prod | --base-file <file.json>] --out <file.json>
 *   npx tsx scripts/ab-config.mjs --verify-c1 [--from-prod | --file <file.json>]
 *   npx tsx scripts/ab-config.mjs --enable-c1 [--from-prod | --base-file <file.json>] --out <file.json>
 *   npx tsx scripts/ab-config.mjs --ship-c1 [--from-prod | --base-file <file.json>] --out <file.json>
 *   npx tsx scripts/ab-config.mjs --kill-c1 [--from-prod | --base-file <file.json>] --out <file.json>
 *   npx tsx scripts/ab-config.mjs --apply-local <file.json> --expected-version <N>
 *   npx tsx scripts/ab-config.mjs --kill <testId> [--from-prod | --base-file <file.json>] [--out <file.json>]
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  buildC1ActivationConfig,
  buildC1ShipConfig,
  buildP1ActivationConfig,
  buildP1ShipConfig,
  buildR004ActivationConfig,
  buildR005ActivationConfig,
  buildV4PriceBaselineConfig,
  DEFAULT_IPSTEADY_HREF,
  EXPERIMENT_TEST_IDS,
  runtimeExperimentsConfigSchema,
  runtimeExperimentsV2ConfigSchema,
  runtimeExperimentsV2ResponseSchema,
  V1_EXPERIMENT_TEST_IDS,
  validateActiveC1ReleaseConfig,
  validateActiveL1ReleaseConfig,
  validateActiveP1ReleaseConfig,
  validateActiveR004ReleaseConfig,
  validateActiveR005ReleaseConfig,
} from '../src/lib/experiments/schema.ts';
import {
  getRuntimeExperimentsConfig,
  getRuntimeExperimentsV2Config,
  migrateV1ToV2Config,
  resolveExperimentsConfigPath,
  resolveExperimentsV2ConfigPath,
  rollbackV2ToV1Config,
  writeRuntimeExperimentsConfig,
  writeRuntimeExperimentsV2Config,
} from '../src/lib/experiments/store.ts';

const PINNED_PROD_URL = 'https://ipqc.cc/api/experiments';
const PINNED_PROD_V2_URL = 'https://ipqc.cc/api/experiments?v=2';

function parseArgs(argv) {
  const out = {
    show: null,
    showV2: null,
    validate: null,
    validateV2: null,
    verifyL1: false,
    killL1: false,
    migrateToV2: false,
    rollbackV2ToV1: false,
    verifyR004: false,
    enableR004: false,
    verifyR005: false,
    enableR005: false,
    verifyP1: false,
    enableP1: false,
    shipP1: false,
    verifyC1: false,
    enableC1: false,
    shipC1: false,
    killC1: false,
    file: null,
    applyLocal: null,
    kill: null,
    fromProd: false,
    baseFile: null,
    outFile: null,
    expectedVersion: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--show') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out.show = argv[++i];
      } else {
        out.show = 'local';
      }
    } else if (a === '--show-v2') {
      const next = argv[i + 1];
      out.showV2 = next && !next.startsWith('--') ? argv[++i] : 'local';
    } else if (a === '--validate' && argv[i + 1]) {
      out.validate = argv[++i];
    } else if (a === '--validate-v2' && argv[i + 1]) {
      out.validateV2 = argv[++i];
    } else if (a === '--verify-l1') {
      out.verifyL1 = true;
    } else if (a === '--kill-l1') {
      out.killL1 = true;
    } else if (a === '--migrate-to-v2') {
      out.migrateToV2 = true;
    } else if (a === '--rollback-v2-to-v1') {
      out.rollbackV2ToV1 = true;
    } else if (a === '--verify-r004') {
      out.verifyR004 = true;
    } else if (a === '--enable-r004') {
      out.enableR004 = true;
    } else if (a === '--verify-r005') {
      out.verifyR005 = true;
    } else if (a === '--enable-r005') {
      out.enableR005 = true;
    } else if (a === '--verify-p1') {
      out.verifyP1 = true;
    } else if (a === '--enable-p1') {
      out.enableP1 = true;
    } else if (a === '--ship-p1') {
      out.shipP1 = true;
    } else if (a === '--verify-c1') {
      out.verifyC1 = true;
    } else if (a === '--enable-c1') {
      out.enableC1 = true;
    } else if (a === '--ship-c1') {
      out.shipC1 = true;
    } else if (a === '--kill-c1' || a === '--restore-v4-price') {
      out.killC1 = true;
    } else if (a === '--file' && argv[i + 1]) {
      out.file = argv[++i];
    } else if (a === '--apply-local' && argv[i + 1]) {
      out.applyLocal = argv[++i];
    } else if (a === '--kill' && argv[i + 1]) {
      out.kill = argv[++i];
    } else if (a === '--from-prod') {
      out.fromProd = true;
    } else if (a === '--base-file' && argv[i + 1]) {
      out.baseFile = argv[++i];
    } else if (a === '--out' && argv[i + 1]) {
      out.outFile = argv[++i];
    } else if (a === '--expected-version' && argv[i + 1]) {
      out.expectedVersion = Number(argv[++i]);
    }
  }
  return out;
}

async function fetchProdBaseline() {
  const res = await fetch(PINNED_PROD_URL, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
  });
  if (!res.ok) {
    throw new Error(`GET ${PINNED_PROD_URL} 失败：HTTP ${res.status}`);
  }
  const json = await res.json();
  const parsed = runtimeExperimentsConfigSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error('线上 /api/experiments 响应未通过严格 schema 校验');
  }
  return parsed.data;
}

async function fetchProdNativeV2Baseline() {
  const res = await fetch(PINNED_PROD_V2_URL, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
  });
  if (!res.ok) {
    throw new Error(`GET ${PINNED_PROD_V2_URL} 失败：HTTP ${res.status}`);
  }
  const json = await res.json();
  const parsed = runtimeExperimentsV2ResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error('线上 /api/experiments?v=2 响应未通过严格 v2 schema 校验');
  }
  if (parsed.data.sourceSchemaVersion !== 'v2') {
    throw new Error(
      `拒绝操作：线上目前仅为 3 项旧盘（sourceSchemaVersion=${parsed.data.sourceSchemaVersion}），禁止管理端基于旧盘执行 v2/L1 写入或裁决`,
    );
  }
  const { sourceSchemaVersion: _ignored, ...cfg } = parsed.data;
  return runtimeExperimentsV2ConfigSchema.parse(cfg);
}

function canonicalTargetPath(filePath) {
  const abs = path.resolve(filePath);
  try {
    return fs.realpathSync(abs);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs));
    } catch {
      return abs;
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  // 闭环 B03：所有草稿 --out 出口统一前置校验规范化路径，严禁指向任一活动配置文件或其符号链接/别名
  if (args.outFile) {
    const outCanonical = canonicalTargetPath(args.outFile);
    const activeTargets = [
      canonicalTargetPath(resolveExperimentsConfigPath()),
      canonicalTargetPath(resolveExperimentsV2ConfigPath()),
    ];
    if (activeTargets.includes(outCanonical)) {
      console.error(
        '拒绝写入：--out 草稿出口禁止指向活动中的 experiments.json 或 experiments.v2.json（含符号链接/别名）。请输出到临时草稿路径，再经持锁、校验版本的应用入口生效。',
      );
      process.exitCode = 1;
      return;
    }
  }

  if (args.show) {
    if (args.show === 'local') {
      const res = getRuntimeExperimentsConfig({ forceReload: true });
      console.log(
        JSON.stringify(
          {
            filePath: resolveExperimentsConfigPath(),
            source: res.source,
            error: res.error,
            ...res.config,
          },
          null,
          2,
        ),
      );
      return;
    }
    if (args.show === 'prod') {
      const data = await fetchProdBaseline();
      console.log(JSON.stringify(data, null, 2));
      return;
    }
    console.error(`不支持的 --show 目标：${args.show}（仅支持 local 或 prod）`);
    process.exitCode = 1;
    return;
  }

  if (args.verifyR004) {
    let targetCfg;
    let sourceLabel;
    if (args.fromProd) {
      targetCfg = await fetchProdBaseline();
      sourceLabel = 'prod';
    } else if (args.file) {
      targetCfg = JSON.parse(fs.readFileSync(args.file, 'utf8'));
      sourceLabel = path.resolve(args.file);
    } else {
      const localState = getRuntimeExperimentsConfig({ forceReload: true });
      targetCfg = localState.config;
      sourceLabel = localState.source;
    }
    const check = validateActiveR004ReleaseConfig(targetCfg);
    console.log(
      JSON.stringify(
        {
          ok: check.valid,
          source: sourceLabel,
          version: targetCfg?.version ?? null,
          configUpdatedAt: targetCfg?.updatedAt ?? null,
          observedAtIso: new Date().toISOString(),
          errors: check.errors,
          resolvedDestinations: check.resolvedDestinations,
        },
        null,
        2,
      ),
    );
    if (!check.valid) process.exitCode = 1;
    return;
  }

  if (args.enableR004) {
    let cur;
    let baselineSource;
    if (args.fromProd) {
      cur = await fetchProdBaseline();
      baselineSource = 'prod';
    } else if (args.baseFile) {
      cur = runtimeExperimentsConfigSchema.parse(
        JSON.parse(fs.readFileSync(args.baseFile, 'utf8')),
      );
      baselineSource = 'base_file';
    } else {
      console.error(
        '拒绝执行 --enable-r004：必须显式指定 --from-prod 或 --base-file <json> 以及 --out <draft.json>，防止盲写版本或误关其他实验。',
      );
      process.exitCode = 1;
      return;
    }
    if (!args.outFile) {
      console.error('拒绝执行 --enable-r004：请配合 --out <draft.json> 输出并经受限 SSH 原子应用脚本生效。');
      process.exitCode = 1;
      return;
    }
    const activeCanonical = canonicalTargetPath(resolveExperimentsConfigPath());
    const outCanonical = canonicalTargetPath(args.outFile);
    if (outCanonical === activeCanonical) {
      console.error('拒绝写入：--out 目标禁止指向正在生效的 experiments.json。');
      process.exitCode = 1;
      return;
    }
    const next = buildR004ActivationConfig(cur);
    const check = validateActiveR004ReleaseConfig(next);
    if (!check.valid) {
      console.error(`r004 发布校验失败：\n${check.errors.map((e) => `- ${e}`).join('\n')}`);
      process.exitCode = 1;
      return;
    }
    const outAbs = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpOut, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpOut, outAbs);
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: 'enable_r004',
          baselineSource,
          expectedVersion: cur.version,
          nextVersion: next.version,
          updatedAt: next.updatedAt,
          outFile: outAbs,
          resolvedDestinations: check.resolvedDestinations,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.verifyR005) {
    let targetCfg;
    let sourceLabel;
    if (args.fromProd) {
      targetCfg = await fetchProdBaseline();
      sourceLabel = 'prod';
    } else if (args.file) {
      targetCfg = JSON.parse(fs.readFileSync(args.file, 'utf8'));
      sourceLabel = path.resolve(args.file);
    } else {
      const localState = getRuntimeExperimentsConfig({ forceReload: true });
      targetCfg = localState.config;
      sourceLabel = localState.source;
    }
    const check = validateActiveR005ReleaseConfig(targetCfg);
    console.log(
      JSON.stringify(
        {
          ok: check.valid,
          source: sourceLabel,
          version: targetCfg?.version ?? null,
          configUpdatedAt: targetCfg?.updatedAt ?? null,
          observedAtIso: new Date().toISOString(),
          errors: check.errors,
          resolvedDestinations: check.resolvedDestinations,
        },
        null,
        2,
      ),
    );
    if (!check.valid) process.exitCode = 1;
    return;
  }

  if (args.enableR005) {
    let cur;
    let baselineSource;
    if (args.fromProd) {
      cur = await fetchProdBaseline();
      baselineSource = 'prod';
    } else if (args.baseFile) {
      cur = runtimeExperimentsConfigSchema.parse(
        JSON.parse(fs.readFileSync(args.baseFile, 'utf8')),
      );
      baselineSource = 'base_file';
    } else {
      console.error('拒绝执行 --enable-r005：必须显式指定 --from-prod 或 --base-file <json> 以及 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    if (!args.outFile) {
      console.error('拒绝执行 --enable-r005：请配合 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    const activeCanonical = canonicalTargetPath(resolveExperimentsConfigPath());
    const outCanonical = canonicalTargetPath(args.outFile);
    if (outCanonical === activeCanonical) {
      console.error('拒绝写入：--out 目标禁止指向正在生效的 experiments.json。');
      process.exitCode = 1;
      return;
    }
    const next = buildR005ActivationConfig(cur);
    const check = validateActiveR005ReleaseConfig(next);
    if (!check.valid) {
      console.error(`r005 发布校验失败：\n${check.errors.map((e) => `- ${e}`).join('\n')}`);
      process.exitCode = 1;
      return;
    }
    const outAbs = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpOut, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpOut, outAbs);
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: 'enable_r005',
          baselineSource,
          expectedVersion: cur.version,
          nextVersion: next.version,
          updatedAt: next.updatedAt,
          outFile: outAbs,
          resolvedDestinations: check.resolvedDestinations,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.verifyP1) {
    let targetCfg;
    let sourceLabel;
    if (args.fromProd) {
      targetCfg = await fetchProdBaseline();
      sourceLabel = 'prod';
    } else if (args.file) {
      targetCfg = JSON.parse(fs.readFileSync(args.file, 'utf8'));
      sourceLabel = path.resolve(args.file);
    } else {
      const localState = getRuntimeExperimentsConfig({ forceReload: true });
      targetCfg = localState.config;
      sourceLabel = localState.source;
    }
    const check = validateActiveP1ReleaseConfig(targetCfg);
    console.log(
      JSON.stringify(
        {
          ok: check.valid,
          source: sourceLabel,
          version: targetCfg?.version ?? null,
          configUpdatedAt: targetCfg?.updatedAt ?? null,
          observedAtIso: new Date().toISOString(),
          errors: check.errors,
        },
        null,
        2,
      ),
    );
    if (!check.valid) process.exitCode = 1;
    return;
  }

  if (args.enableP1) {
    let cur;
    let baselineSource;
    if (args.fromProd) {
      cur = await fetchProdBaseline();
      baselineSource = 'prod';
    } else if (args.baseFile) {
      cur = runtimeExperimentsConfigSchema.parse(
        JSON.parse(fs.readFileSync(args.baseFile, 'utf8')),
      );
      baselineSource = 'base_file';
    } else {
      console.error('拒绝执行 --enable-p1：必须显式指定 --from-prod 或 --base-file <json> 以及 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    if (!args.outFile) {
      console.error('拒绝执行 --enable-p1：请配合 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    const activeCanonical = canonicalTargetPath(resolveExperimentsConfigPath());
    const outCanonical = canonicalTargetPath(args.outFile);
    if (outCanonical === activeCanonical) {
      console.error('拒绝写入：--out 目标禁止指向正在生效的 experiments.json。');
      process.exitCode = 1;
      return;
    }
    const next = buildP1ActivationConfig(cur);
    const check = validateActiveP1ReleaseConfig(next);
    if (!check.valid) {
      console.error(`P1 发布校验失败：\n${check.errors.map((e) => `- ${e}`).join('\n')}`);
      process.exitCode = 1;
      return;
    }
    const outAbs = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpOut, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpOut, outAbs);
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: 'enable_p1',
          baselineSource,
          expectedVersion: cur.version,
          nextVersion: next.version,
          updatedAt: next.updatedAt,
          outFile: outAbs,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.shipP1) {
    let cur;
    let baselineSource;
    if (args.fromProd) {
      cur = await fetchProdBaseline();
      baselineSource = 'prod';
    } else if (args.baseFile) {
      cur = runtimeExperimentsConfigSchema.parse(
        JSON.parse(fs.readFileSync(args.baseFile, 'utf8')),
      );
      baselineSource = 'base_file';
    } else {
      console.error('拒绝执行 --ship-p1：必须显式指定 --from-prod 或 --base-file <json> 以及 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    if (!args.outFile) {
      console.error('拒绝执行 --ship-p1：请配合 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    const activeCanonical = canonicalTargetPath(resolveExperimentsConfigPath());
    const outCanonical = canonicalTargetPath(args.outFile);
    if (outCanonical === activeCanonical) {
      console.error('拒绝写入：--out 目标禁止指向正在生效的 experiments.json。');
      process.exitCode = 1;
      return;
    }
    const next = buildP1ShipConfig(cur);
    const outAbs = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpOut, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpOut, outAbs);
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: 'ship_p1',
          baselineSource,
          expectedVersion: cur.version,
          nextVersion: next.version,
          updatedAt: next.updatedAt,
          outFile: outAbs,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.verifyC1) {
    let targetCfg;
    let sourceLabel;
    if (args.fromProd) {
      targetCfg = await fetchProdBaseline();
      sourceLabel = 'prod';
    } else if (args.file) {
      targetCfg = JSON.parse(fs.readFileSync(args.file, 'utf8'));
      sourceLabel = path.resolve(args.file);
    } else {
      const localState = getRuntimeExperimentsConfig({ forceReload: true });
      targetCfg = localState.config;
      sourceLabel = localState.source;
    }
    const check = validateActiveC1ReleaseConfig(targetCfg);
    console.log(
      JSON.stringify(
        {
          ok: check.valid,
          source: sourceLabel,
          version: targetCfg?.version ?? null,
          configUpdatedAt: targetCfg?.updatedAt ?? null,
          observedAtIso: new Date().toISOString(),
          errors: check.errors,
          resolvedAiPages: check.resolvedAiPages,
        },
        null,
        2,
      ),
    );
    if (!check.valid) process.exitCode = 1;
    return;
  }

  if (args.enableC1) {
    let cur;
    let baselineSource;
    if (args.fromProd) {
      cur = await fetchProdBaseline();
      baselineSource = 'prod';
    } else if (args.baseFile) {
      cur = runtimeExperimentsConfigSchema.parse(
        JSON.parse(fs.readFileSync(args.baseFile, 'utf8')),
      );
      baselineSource = 'base_file';
    } else {
      console.error('拒绝执行 --enable-c1：必须显式指定 --from-prod 或 --base-file <json> 以及 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    if (!args.outFile) {
      console.error('拒绝执行 --enable-c1：请配合 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    const activeCanonical = canonicalTargetPath(resolveExperimentsConfigPath());
    const outCanonical = canonicalTargetPath(args.outFile);
    if (outCanonical === activeCanonical) {
      console.error('拒绝写入：--out 目标禁止指向正在生效的 experiments.json。');
      process.exitCode = 1;
      return;
    }
    const next = buildC1ActivationConfig(cur);
    const check = validateActiveC1ReleaseConfig(next);
    if (!check.valid) {
      console.error(`C1 发布校验失败：\n${check.errors.map((e) => `- ${e}`).join('\n')}`);
      process.exitCode = 1;
      return;
    }
    const outAbs = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpOut, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpOut, outAbs);
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: 'enable_c1',
          baselineSource,
          expectedVersion: cur.version,
          nextVersion: next.version,
          updatedAt: next.updatedAt,
          outFile: outAbs,
          resolvedAiPages: check.resolvedAiPages,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.shipC1) {
    let cur;
    let baselineSource;
    if (args.fromProd) {
      cur = await fetchProdBaseline();
      baselineSource = 'prod';
    } else if (args.baseFile) {
      cur = runtimeExperimentsConfigSchema.parse(
        JSON.parse(fs.readFileSync(args.baseFile, 'utf8')),
      );
      baselineSource = 'base_file';
    } else {
      console.error('拒绝执行 --ship-c1：必须显式指定 --from-prod 或 --base-file <json> 以及 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    if (!args.outFile) {
      console.error('拒绝执行 --ship-c1：请配合 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    const activeCanonical = canonicalTargetPath(resolveExperimentsConfigPath());
    const outCanonical = canonicalTargetPath(args.outFile);
    if (outCanonical === activeCanonical) {
      console.error('拒绝写入：--out 目标禁止指向正在生效的 experiments.json。');
      process.exitCode = 1;
      return;
    }
    const next = buildC1ShipConfig(cur);
    const outAbs = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpOut, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpOut, outAbs);
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: 'ship_c1',
          baselineSource,
          expectedVersion: cur.version,
          nextVersion: next.version,
          updatedAt: next.updatedAt,
          outFile: outAbs,
          promoEnabled: next.experiments.ipsteady_promo.enabled,
          triggerMode: next.experiments.ipsteady_promo.triggerMode,
          runId: next.experiments.ipsteady_promo.runId,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.killC1) {
    let cur;
    let baselineSource;
    if (args.fromProd) {
      cur = await fetchProdBaseline();
      baselineSource = 'prod';
    } else if (args.baseFile) {
      cur = runtimeExperimentsConfigSchema.parse(
        JSON.parse(fs.readFileSync(args.baseFile, 'utf8')),
      );
      baselineSource = 'base_file';
    } else {
      console.error('拒绝执行 --kill-c1：必须显式指定 --from-prod 或 --base-file <json> 以及 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    if (!args.outFile) {
      console.error('拒绝执行 --kill-c1：请配合 --out <draft.json>');
      process.exitCode = 1;
      return;
    }
    const activeCanonical = canonicalTargetPath(resolveExperimentsConfigPath());
    const outCanonical = canonicalTargetPath(args.outFile);
    if (outCanonical === activeCanonical) {
      console.error('拒绝写入：--out 目标禁止指向正在生效的 experiments.json。');
      process.exitCode = 1;
      return;
    }
    const next = buildV4PriceBaselineConfig(cur);
    const outAbs = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpOut, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpOut, outAbs);
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: 'kill_c1_restore_v4_price',
          baselineSource,
          expectedVersion: cur.version,
          nextVersion: next.version,
          updatedAt: next.updatedAt,
          outFile: outAbs,
          promoEnabled: next.experiments.ipsteady_promo.enabled,
          triggerMode: next.experiments.ipsteady_promo.triggerMode,
          runId: next.experiments.ipsteady_promo.runId,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.validate) {
    const raw = JSON.parse(fs.readFileSync(args.validate, 'utf8'));
    const parsed = runtimeExperimentsConfigSchema.safeParse(raw);
    if (!parsed.success) {
      console.error(
        '校验失败：\n' +
          parsed.error.issues.map((i) => `- ${i.path.join('.')}: ${i.message}`).join('\n'),
      );
      process.exitCode = 1;
      return;
    }
    const promo = parsed.data.experiments.ipsteady_promo;
    if (promo.runId === 'r004' && promo.enabled) {
      const r004Check = validateActiveR004ReleaseConfig(parsed.data);
      if (!r004Check.valid) {
        console.error(
          'r004 策略包校验失败：\n' + r004Check.errors.map((e) => `- ${e}`).join('\n'),
        );
        process.exitCode = 1;
        return;
      }
    }
    if (promo.runId === 'r005' && promo.enabled) {
      const r005Check = validateActiveR005ReleaseConfig(parsed.data);
      if (!r005Check.valid) {
        console.error(
          'r005 策略校验失败：\n' + r005Check.errors.map((e) => `- ${e}`).join('\n'),
        );
        process.exitCode = 1;
        return;
      }
    }
    if ((promo.runId === 'r006' || promo.triggerMode === 'ai_risk_ab') && promo.enabled) {
      const c1Check = validateActiveC1ReleaseConfig(parsed.data);
      if (!c1Check.valid) {
        console.error(
          'C1 策略校验失败：\n' + c1Check.errors.map((e) => `- ${e}`).join('\n'),
        );
        process.exitCode = 1;
        return;
      }
    }
    console.log(`校验通过（version=${parsed.data.version}, href=${DEFAULT_IPSTEADY_HREF}）`);
    return;
  }

  if (args.applyLocal) {
    if (!Number.isInteger(args.expectedVersion) || args.expectedVersion < 1) {
      console.error('拒绝写入：--apply-local 必须显式传入 --expected-version <N> 以防并发覆盖（P1-R2-01）');
      process.exitCode = 1;
      return;
    }
    const raw = JSON.parse(fs.readFileSync(args.applyLocal, 'utf8'));
    const saved = writeRuntimeExperimentsConfig(raw, {
      expectedVersion: args.expectedVersion,
    });
    console.log(
      JSON.stringify({
        ok: true,
        filePath: resolveExperimentsConfigPath(),
        version: saved.version,
        updatedAt: saved.updatedAt,
      }),
    );
    return;
  }

  if (args.showV2) {
    if (args.showV2 === 'prod') {
      const data = await fetchProdNativeV2Baseline();
      console.log(JSON.stringify({ source: 'prod_v2', sourceSchemaVersion: 'v2', config: data }, null, 2));
      return;
    }
    const localV2 = getRuntimeExperimentsV2Config({ forceReload: true });
    if (localV2.source === 'corrupt_fallback' || localV2.sourceSchemaVersion !== 'v2' || !localV2.rawV2) {
      console.error(
        `拒绝输出 v2 管理视图：本地磁盘当前为 source=${localV2.source}, sourceSchemaVersion=${localV2.sourceSchemaVersion}（缺少原生 experiments.v2.json）`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(
      JSON.stringify({ source: localV2.source, sourceSchemaVersion: 'v2', config: localV2.rawV2 }, null, 2),
    );
    return;
  }

  if (args.validateV2) {
    const raw = JSON.parse(fs.readFileSync(args.validateV2, 'utf8'));
    if (raw?.sourceSchemaVersion && raw.sourceSchemaVersion !== 'v2') {
      throw new Error(`拒绝非原生 v2 配置（sourceSchemaVersion=${raw.sourceSchemaVersion}）`);
    }
    const { sourceSchemaVersion: _ignored, ...cleanRaw } = raw ?? {};
    const parsed = runtimeExperimentsV2ConfigSchema.safeParse(cleanRaw);
    if (!parsed.success) {
      console.error('v2 校验失败：', parsed.error.issues);
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ ok: true, schemaVersion: 'v2', version: parsed.data.version }));
    return;
  }

  if (args.verifyL1) {
    const raw = args.file
      ? JSON.parse(fs.readFileSync(args.file, 'utf8'))
      : args.fromProd
        ? await fetchProdNativeV2Baseline()
        : (() => {
            const st = getRuntimeExperimentsV2Config({ forceReload: true });
            if (st.sourceSchemaVersion !== 'v2' || !st.rawV2) {
              throw new Error(`本地无原生 v2 配置（sourceSchemaVersion=${st.sourceSchemaVersion}），拒绝校验 L1`);
            }
            return st.rawV2;
          })();
    const check = validateActiveL1ReleaseConfig(raw);
    console.log(JSON.stringify(check, null, 2));
    if (!check.valid) process.exitCode = 1;
    return;
  }

  if (args.migrateToV2) {
    if (!Number.isInteger(args.expectedVersion) || args.expectedVersion < 1) {
      console.error('用法：--migrate-to-v2 --expected-version <N>');
      process.exitCode = 1;
      return;
    }
    const migrated = migrateV1ToV2Config({ expectedVersion: args.expectedVersion });
    console.log(JSON.stringify({ ok: true, schemaVersion: 'v2', version: migrated.version }, null, 2));
    return;
  }

  if (args.killL1) {
    const cur = args.fromProd
      ? await fetchProdNativeV2Baseline()
      : args.baseFile
        ? runtimeExperimentsV2ConfigSchema.parse(JSON.parse(fs.readFileSync(args.baseFile, 'utf8')))
        : (() => {
            const st = getRuntimeExperimentsV2Config({ forceReload: true });
            if (st.sourceSchemaVersion !== 'v2' || !st.rawV2) {
              throw new Error(`本地无原生 v2 配置（sourceSchemaVersion=${st.sourceSchemaVersion}），无法执行 --kill-l1`);
            }
            return st.rawV2;
          })();
    const next = structuredClone(cur);
    next.version = cur.version + 1;
    next.updatedAt = new Date().toISOString();
    next.experiments.home_baseline.mode = 'off';
    next.experiments.home_baseline.phase = 'reconciling';
    const validated = runtimeExperimentsV2ConfigSchema.parse(next);
    if (args.outFile) {
      const activeV1Canonical = canonicalTargetPath(resolveExperimentsConfigPath());
      const activeV2Canonical = canonicalTargetPath(resolveExperimentsV2ConfigPath());
      const outCanonical = canonicalTargetPath(args.outFile);
      if (outCanonical === activeV1Canonical || outCanonical === activeV2Canonical) {
        console.error(
          '拒绝写入：--out 草稿目标禁止指向活动中的 experiments.json 或 experiments.v2.json（含符号链接/别名）。请输出到临时草稿路径，再经持锁、校验版本的应用入口生效。',
        );
        process.exitCode = 1;
        return;
      }
      const outAbs = path.resolve(args.outFile);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpOut, `${JSON.stringify(validated, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpOut, outAbs);
      console.log(JSON.stringify({ ok: true, killed: 'home_baseline', schemaVersion: 'v2', outFile: outAbs, version: validated.version }));
      return;
    }
    const saved = writeRuntimeExperimentsV2Config(validated, { expectedVersion: cur.version });
    console.log(JSON.stringify({ ok: true, killed: 'home_baseline', schemaVersion: 'v2', version: saved.version }));
    return;
  }

  if (args.rollbackV2ToV1) {
    if (!Number.isInteger(args.expectedVersion) || args.expectedVersion < 1) {
      console.error('用法：--rollback-v2-to-v1 --expected-version <N>');
      process.exitCode = 1;
      return;
    }
    const res = rollbackV2ToV1Config({ expectedVersion: args.expectedVersion });
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    return;
  }

  if (args.kill) {
    if (args.kill === 'home_baseline') {
      console.error('请使用原生 v2 安全止损命令 --kill-l1（不回滚整个 v2 协议），或旧服回滚使用 --rollback-v2-to-v1 --expected-version <N>');
      process.exitCode = 1;
      return;
    }
    if (!V1_EXPERIMENT_TEST_IDS.includes(args.kill)) {
      console.error(
        `未知或需走 v2 回滚的实验 ID：${args.kill}（v1 --kill 仅支持 ${V1_EXPERIMENT_TEST_IDS.join(' | ')}；L1 请使用 --rollback-v2-to-v1）`,
      );
      process.exitCode = 1;
      return;
    }

    // P0-R2-03：禁止在没有真实基线的情况下用全 off 默认值生成覆盖文件，防止误关线上运行中的探索实验
    let cur;
    let baselineSource;
    if (args.fromProd) {
      cur = await fetchProdBaseline();
      baselineSource = 'prod';
    } else if (args.baseFile) {
      cur = runtimeExperimentsConfigSchema.parse(
        JSON.parse(fs.readFileSync(args.baseFile, 'utf8')),
      );
      baselineSource = 'base_file';
    } else {
      const localState = getRuntimeExperimentsConfig({ forceReload: true });
      if (localState.source !== 'override') {
        console.error(
          '拒绝执行 --kill：本地尚未存在 experiments.json 覆盖基线，直接生成全量配置可能误把线上构建期开启的实验改成 off。' +
            '请改用 --kill <id> --from-prod --out /tmp/experiments.next.json 拉取线上真实生效基线，或指定 --base-file <json>。',
        );
        process.exitCode = 1;
        return;
      }
      cur = localState.config;
      baselineSource = 'local_override';
    }

    const next = structuredClone(cur);
    next.version = cur.version + 1;
    next.updatedAt = new Date().toISOString();
    next.experiments[args.kill].mode = 'off';
    if (args.kill === 'home_mobile') {
      delete next.experiments.home_mobile.control.mobileTopSlot;
      delete next.experiments.home_mobile.variant.mobileTopSlot;
    }
    if (args.kill === 'ipsteady_promo') {
      const promo = next.experiments.ipsteady_promo;
      promo.enabled = false;
      promo.triggerMode = 'issue_only';
      promo.control.visible = false;
      promo.variant.visible = false;
      // 紧急关停回滚时输出新旧版本服务端均 100% 兼容的关闭配置（避免旧实例读新字段 503）
      if (promo.control.style === 'responsive') promo.control.style = 'compact';
      if (promo.variant.style === 'responsive') promo.variant.style = 'compact';
      delete promo.control.cleanAngle;
      delete promo.variant.cleanAngle;
    }
    const validated = runtimeExperimentsConfigSchema.parse(next);

    if (args.outFile) {
      // P0-R2-03 / P1-R2-01：禁止 --out 直接写入活动配置文件或其等价路径，避免绕过乐观锁、版本递增与原子替换
      const activeCanonical = canonicalTargetPath(resolveExperimentsConfigPath());
      const outCanonical = canonicalTargetPath(args.outFile);
      if (outCanonical === activeCanonical) {
        console.error(
          '拒绝写入：--out 目标禁止指向正在生效的 experiments.json。请输出到临时草稿路径，再经 --apply-local <file> --expected-version <N> 或受限 SSH 原子应用脚本 deploy/apply-experiments-config.mjs 生效。',
        );
        process.exitCode = 1;
        return;
      }
      const outAbs = path.resolve(args.outFile);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      const tmpOut = `${outAbs}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpOut, `${JSON.stringify(validated, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(tmpOut, outAbs);
      console.log(
        JSON.stringify({
          ok: true,
          killed: args.kill,
          baselineSource,
          outFile: outAbs,
          version: validated.version,
          promoEnabled: validated.experiments.ipsteady_promo.enabled,
        }),
      );
      return;
    }

    if (baselineSource !== 'local_override') {
      console.error('从 --from-prod 或 --base-file 生成配置时请配合 --out <file.json> 输出并通过受限 SSH 原子部署');
      process.exitCode = 1;
      return;
    }

    const saved = writeRuntimeExperimentsConfig(validated, { expectedVersion: cur.version });
    console.log(
      JSON.stringify({
        ok: true,
        killed: args.kill,
        baselineSource,
        version: saved.version,
        promoEnabled: saved.experiments.ipsteady_promo.enabled,
      }),
    );
    return;
  }

  console.log(
    '用法：npx tsx scripts/ab-config.mjs --show [local|prod] | --validate <file> | --apply-local <file> --expected-version <N> | --kill <testId> [--from-prod --out <file>]',
  );
}

main().catch((err) => {
  console.error(err?.message ?? '执行失败');
  process.exitCode = 1;
});
