import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const APPLY_SCRIPT = path.join(REPO_ROOT, 'deploy', 'apply-promo-ab-v3-config.mjs');
const CONFIG_SCRIPT = path.join(REPO_ROOT, 'scripts', 'promo-ab-config.mjs');
const REPORT_SCRIPT = path.join(REPO_ROOT, 'scripts', 'promo-ab-report.mjs');

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-promo-ops-'));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, data: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function runNode(scriptPath: string, args: string[], env: Record<string, string> = {}) {
  return execFileSync(process.execPath, [scriptPath, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function expectNodeFail(scriptPath: string, args: string[], match: RegExp) {
  let stderr = '';
  let failed = false;
  try {
    runNode(scriptPath, args);
  } catch (err) {
    failed = true;
    const e = err as { stderr?: string | Buffer };
    stderr = String(e.stderr ?? '');
  }
  expect(failed).toBe(true);
  expect(stderr).toMatch(match);
}

function seedSiblingV2(dir: string, overrides?: { version?: number; l1Mode?: string; promoMode?: string }) {
  const v2Path = path.join(dir, 'experiments.v2.json');
  writeJson(v2Path, {
    version: overrides?.version ?? 13,
    experiments: {
      ipsteady_promo: {
        enabled: true,
        mode: overrides?.promoMode ?? 'off',
        triggerMode: 'all',
        control: { visible: true },
        variant: { visible: true },
      },
      home_baseline: {
        mode: overrides?.l1Mode ?? 'aa',
        phase: 'followup_only',
      },
    },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('promo-ab-v3 运维脚本与原子部署校验', () => {
  it('scripts/promo-ab-config.mjs 支持全部 5 个实验构建、--validate、--set-phase 与 --kill', () => {
    const dir = makeTempDir();
    const outAa = path.join(dir, 'r001-aa.json');
    const outAb = path.join(dir, 'r002-ab.json');
    const outPhase = path.join(dir, 'r002-followup.json');
    const outKill = path.join(dir, 'kill.json');

    runNode(CONFIG_SCRIPT, [
      '--build-aa',
      '--exp',
      'promo_big_swing',
      '--run-id',
      'r001',
      '--start',
      '2026-12-30',
      '--end',
      '2026-12-31',
      '--version',
      '1',
      '--base-v2-version',
      '13',
      '--out',
      outAa,
    ]);
    const validateAa = JSON.parse(runNode(CONFIG_SCRIPT, ['--validate', outAa]));
    expect(validateAa.ok).toBe(true);
    expect(validateAa.mode).toBe('aa');
    expect(validateAa.version).toBe(1);
    expect(validateAa.excludeActiveL1Cohort).toBe(true);

    for (const expId of [
      'promo_cta_ui',
      'promo_big_swing',
      'promo_home_slot',
      'promo_offer_ai',
      'promo_offer_non_ai',
    ]) {
      const cfg = JSON.parse(
        runNode(CONFIG_SCRIPT, [
          '--build-ab',
          '--exp',
          expId,
          '--run-id',
          'r002',
          '--start',
          '2027-01-02',
          '--end',
          '2027-01-09',
          '--version',
          '2',
          ...(expId === 'promo_big_swing' ? ['--out', outAb] : []),
        ]),
      );
      expect(cfg.active.experimentId).toBe(expId);
      expect(cfg.active.mode).toBe('ab');
      expect(Object.keys(cfg.active.variant).sort()).toEqual([
        'aiOfferMode',
        'copyLayout',
        'ctaEmphasis',
        'homeSlotMode',
        'issueOfferMode',
        'priceBadge',
      ]);
    }

    runNode(CONFIG_SCRIPT, ['--set-phase', 'followup_only', '--base-file', outAb, '--out', outPhase]);
    const phaseCfg = JSON.parse(fs.readFileSync(outPhase, 'utf8'));
    expect(phaseCfg.version).toBe(3);
    expect(phaseCfg.active.phase).toBe('followup_only');

    runNode(CONFIG_SCRIPT, ['--kill', '--base-file', outPhase, '--out', outKill]);
    const killCfg = JSON.parse(fs.readFileSync(outKill, 'utf8'));
    expect(killCfg.version).toBe(4);
    expect(killCfg.enabled).toBe(false);
    expect(killCfg.active).toBeNull();
  });

  it('deploy/apply-promo-ab-v3-config.mjs 严格执行首建、乐观锁、L1 隔离与 0600 权限', () => {
    const dir = makeTempDir();
    seedSiblingV2(dir, { version: 13, l1Mode: 'aa', promoMode: 'off' });
    const target = path.join(dir, 'experiments.promo-ab.v3.json');

    const v1Draft = path.join(dir, 'v1.json');
    runNode(CONFIG_SCRIPT, [
      '--build-aa',
      '--exp',
      'promo_big_swing',
      '--run-id',
      'r001',
      '--start',
      '2026-12-30',
      '--end',
      '2026-12-31',
      '--version',
      '1',
      '--base-v2-version',
      '13',
      '--out',
      v1Draft,
    ]);

    // 首建不允许非 0 expected-version
    expectNodeFail(
      APPLY_SCRIPT,
      ['--file', v1Draft, '--expected-version', '1', '--target', target],
      /expected-version 0/,
    );

    // 正常首建（0 -> 1）并检查 0600 权限
    const apply1 = JSON.parse(
      runNode(APPLY_SCRIPT, ['--file', v1Draft, '--expected-version', '0', '--target', target]),
    );
    expect(apply1.ok).toBe(true);
    expect(apply1.version).toBe(1);
    expect(fs.statSync(target).mode & 0o777).toBe(0o600);

    // 乐观锁冲突拒绝
    expectNodeFail(
      APPLY_SCRIPT,
      ['--file', v1Draft, '--expected-version', '0', '--target', target],
      /乐观锁版本冲突/,
    );

    // 非法 6 字段混搭拒绝
    const badComboPath = path.join(dir, 'bad-combo.json');
    const badCombo = JSON.parse(fs.readFileSync(v1Draft, 'utf8'));
    badCombo.version = 2;
    badCombo.active.mode = 'ab';
    badCombo.active.experimentId = 'promo_home_slot';
    badCombo.active.variant.copyLayout = 'scannable_terms';
    badCombo.active.variant.homeSlotMode = 'after_todos_minimal';
    writeJson(badComboPath, badCombo);
    expectNodeFail(
      APPLY_SCRIPT,
      ['--file', badComboPath, '--expected-version', '1', '--target', target],
      /严格匹配唯一允许的 6 字段组合/,
    );

    // L1 活跃期严禁 excludeActiveL1Cohort=false
    const unsafeL1Path = path.join(dir, 'unsafe-l1.json');
    const unsafeL1 = JSON.parse(fs.readFileSync(v1Draft, 'utf8'));
    unsafeL1.version = 2;
    unsafeL1.active.excludeActiveL1Cohort = false;
    writeJson(unsafeL1Path, unsafeL1);
    expectNodeFail(
      APPLY_SCRIPT,
      ['--file', unsafeL1Path, '--expected-version', '1', '--target', target],
      /excludeActiveL1Cohort/,
    );

    // baseV2Version 不匹配拒绝
    const mismatchPath = path.join(dir, 'mismatch-v2.json');
    const mismatch = JSON.parse(fs.readFileSync(v1Draft, 'utf8'));
    mismatch.version = 2;
    mismatch.baseV2Version = 99;
    writeJson(mismatchPath, mismatch);
    expectNodeFail(
      APPLY_SCRIPT,
      ['--file', mismatchPath, '--expected-version', '1', '--target', target],
      /baseV2Version 不匹配/,
    );

    // 底层 ipsteady_promo 基线不健康拒绝启用
    const badBaseDir = makeTempDir();
    seedSiblingV2(badBaseDir, { version: 13, l1Mode: 'aa', promoMode: 'ab' });
    const badBaseTarget = path.join(badBaseDir, 'experiments.promo-ab.v3.json');
    expectNodeFail(
      APPLY_SCRIPT,
      ['--file', v1Draft, '--expected-version', '0', '--target', badBaseTarget],
      /未满足常驻 4 条件/,
    );

    // 正常递增（1 -> 2）切换 phase
    const v2Draft = path.join(dir, 'v2.json');
    runNode(CONFIG_SCRIPT, ['--set-phase', 'followup_only', '--base-file', v1Draft, '--out', v2Draft]);
    const apply2 = JSON.parse(
      runNode(APPLY_SCRIPT, ['--file', v2Draft, '--expected-version', '1', '--target', target]),
    );
    expect(apply2.ok).toBe(true);
    expect(apply2.version).toBe(2);
    expect(apply2.phase).toBe('followup_only');
  });

  it('scripts/promo-ab-report.mjs --demo 与未启用配置 live 模式优雅输出', () => {
    const demoOut = runNode(REPORT_SCRIPT, ['--demo']);
    expect(demoOut).toContain('promo_big_swing_ab_r001');
    expect(demoOut).toContain('NON-DECISIONAL');

    const dir = makeTempDir();
    const disabledPath = path.join(dir, 'disabled.json');
    runNode(CONFIG_SCRIPT, ['--kill', '--version', '1', '--out', disabledPath]);
    const liveIdle = JSON.parse(
      runNode(REPORT_SCRIPT, ['--mode', 'live', '--runtime-config', disabledPath]),
    );
    expect(liveIdle.status).toBe('IDLE_NO_ACTIVE_PROMO_AB');
  });
});
