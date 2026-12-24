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
  validateActiveC1ReleaseConfig,
  validateActiveP1ReleaseConfig,
  validateActiveR004ReleaseConfig,
  validateActiveR005ReleaseConfig,
} from '../src/lib/experiments/schema.ts';
import {
  getRuntimeExperimentsConfig,
  resolveExperimentsConfigPath,
  writeRuntimeExperimentsConfig,
} from '../src/lib/experiments/store.ts';

const PINNED_PROD_URL = 'https://ipqc.cc/api/experiments';

function parseArgs(argv) {
  const out = {
    show: null,
    validate: null,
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
    } else if (a === '--validate' && argv[i + 1]) {
      out.validate = argv[++i];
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

  if (args.kill) {
    if (!EXPERIMENT_TEST_IDS.includes(args.kill)) {
      console.error(`未知实验 ID：${args.kill}`);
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
