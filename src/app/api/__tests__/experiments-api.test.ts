import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, PUT } from '@/app/api/experiments/route';
import {
  buildC1ActivationConfig,
  buildC1ShipConfig,
  buildDefaultRuntimeConfig,
  buildP1ActivationConfig,
  buildP1ShipConfig,
  buildR004ActivationConfig,
  buildR005ActivationConfig,
  buildV4PriceBaselineConfig,
  MAX_EXPERIMENTS_CONFIG_BYTES,
  runtimeExperimentsConfigSchema,
  validateActiveC1ReleaseConfig,
  validateActiveP1ReleaseConfig,
  validateActiveR004ReleaseConfig,
  validateActiveR005ReleaseConfig,
} from '@/lib/experiments/schema';
import {
  ConfigVersionConflictError,
  getRuntimeExperimentsConfig,
  resetExperimentsStoreCache,
  writeRuntimeExperimentsConfig,
} from '@/lib/experiments/store';

const tempDirs: string[] = [];

function makeTempCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-exp-api-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetExperimentsStoreCache();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('/api/experiments 运行时配置接口与存储安全边界（含 R2 全部 P0/P1 回归）', () => {
  it('GET 在首次无覆盖文件时返回严格 schema JSON、no-store 与 noindex，并继承构建期实验开关', async () => {
    vi.stubEnv('IPQC_CACHE_DIR', makeTempCache());
    vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'ab');
    vi.stubEnv('NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL', 'ab');

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('x-experiments-source')).toBe('default');

    const body = await res.json();
    const parsed = runtimeExperimentsConfigSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    expect(body.experiments.home_mobile.mode).toBe('ab');
    expect(body.experiments.claude_desktop.mode).toBe('ab');
    // r004 P0-5：内置默认配置将 ipsteady_promo 置于兼容关闭待机，禁止应用上线抢跑 r004；须由版本递增原子配置正式激活
    expect(body.experiments.ipsteady_promo.enabled).toBe(false);
    expect(body.experiments.ipsteady_promo.mode).toBe('off');
    expect(body.experiments.ipsteady_promo.triggerMode).toBe('issue_only');
    expect(body.experiments.ipsteady_promo.control.visible).toBe(false);
    expect(body.experiments.ipsteady_promo.control.style).toBe('compact');
    expect(body.experiments.ipsteady_promo.control.cleanAngle).toBeUndefined();
    expect(body.experiments.ipsteady_promo.variant.visible).toBe(false);
    expect(body.experiments.ipsteady_promo.control.href).toBe('https://ipsteady.com/?c=ipqc');
    expect(Date.parse(body.updatedAt)).toBeLessThanOrEqual(Date.parse('2026-12-22T12:00:00Z'));

    // 激活工具 buildR004ActivationConfig 生成严格策略包锁定的活跃 r004 并通过全 10 页（含 tiktok_ip_check、muse）解析链接核对
    const activated = buildR004ActivationConfig(body);
    expect(activated.version).toBe(2);
    expect(activated.experiments.ipsteady_promo.enabled).toBe(true);
    expect(activated.experiments.ipsteady_promo.mode).toBe('ab');
    expect(activated.experiments.ipsteady_promo.runId).toBe('r004');
    expect(activated.experiments.ipsteady_promo.triggerMode).toBe('all_clean_ab');
    expect(activated.experiments.ipsteady_promo.control.cleanAngle).toBe('price');
    expect(activated.experiments.ipsteady_promo.variant.cleanAngle).toBe('dedicated');
    expect(activated.experiments.ipsteady_promo.control.style).toBe('responsive');
    expect(activated.experiments.ipsteady_promo.variant.style).toBe('responsive');
    const releaseCheck = validateActiveR004ReleaseConfig(activated);
    expect(releaseCheck.valid).toBe(true);
    expect(releaseCheck.resolvedDestinations).toHaveLength(10);

    // r005 手机高分样式单变量对照（compact vs card，双臂均为 price 落 /pricing）
    const r005Activated = buildR005ActivationConfig(body);
    expect(r005Activated.version).toBe(2);
    expect(r005Activated.experiments.ipsteady_promo.runId).toBe('r005');
    expect(r005Activated.experiments.ipsteady_promo.triggerMode).toBe('mobile_clean_ab');
    expect(r005Activated.experiments.ipsteady_promo.control.style).toBe('compact');
    expect(r005Activated.experiments.ipsteady_promo.variant.style).toBe('card');
    expect(r005Activated.experiments.ipsteady_promo.control.cleanAngle).toBe('price');
    expect(r005Activated.experiments.ipsteady_promo.variant.cleanAngle).toBe('price');
    const r005Check = validateActiveR005ReleaseConfig(r005Activated);
    expect(r005Check.valid).toBe(true);
    expect(r005Check.resolvedDestinations).toHaveLength(10);
    expect(
      r005Check.resolvedDestinations.every(
        (d) =>
          d.controlHref === 'https://ipsteady.com/pricing?c=ipqc' &&
          d.variantHref === 'https://ipsteady.com/pricing?c=ipqc',
      ),
    ).toBe(true);
  });

  it('r004 策略包锁与回滚兼容：Zod 与 apply-experiments-config.mjs 双端拒绝反转/隐藏单臂/静默覆盖/非法调价；--enable-r004 / --verify-r004 / --kill 全链路通过', () => {
    const cacheDir = makeTempCache();
    const valid = buildR004ActivationConfig(buildDefaultRuntimeConfig(), { incrementVersion: false });
    expect(runtimeExperimentsConfigSchema.safeParse(valid).success).toBe(true);

    const mutateCases: Array<{ name: string; mutate: (c: typeof valid) => void }> = [
      {
        name: '同 cleanAngle',
        mutate: (c) => {
          c.experiments.ipsteady_promo.variant.cleanAngle = 'price';
        },
      },
      {
        name: '反转 A/B cleanAngle',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.cleanAngle = 'dedicated';
          c.experiments.ipsteady_promo.variant.cleanAngle = 'price';
        },
      },
      {
        name: '缺失 cleanAngle',
        mutate: (c) => {
          delete c.experiments.ipsteady_promo.control.cleanAngle;
        },
      },
      {
        name: '隐藏单臂 control.visible=false',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.visible = false;
        },
      },
      {
        name: '两臂 style 同为 undefined',
        mutate: (c) => {
          delete c.experiments.ipsteady_promo.control.style;
          delete c.experiments.ipsteady_promo.variant.style;
        },
      },
      {
        name: '两臂 style 不一致',
        mutate: (c) => {
          c.experiments.ipsteady_promo.variant.style = 'compact';
        },
      },
      {
        name: 'copyMode=static 覆盖策略包',
        mutate: (c) => {
          c.experiments.ipsteady_promo.variant.copyMode = 'static';
        },
      },
      {
        name: '臂级 href 覆盖 8 页默认落地页',
        mutate: (c) => {
          c.experiments.ipsteady_promo.variant.href = 'https://ipsteady.com/pricing?c=ipqc';
        },
      },
      {
        name: '臂级静态文案覆盖策略包',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.cta = '随便改按钮';
        },
      },
      {
        name: 'scenarioOverrides 覆写高分实验场景',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.scenarioOverrides = {
            clean_price: { href: 'https://ipsteady.com/static-residential?c=ipqc' },
          };
        },
      },
      {
        name: 'ttlDays=1 违反 28 天预注册',
        mutate: (c) => {
          c.experiments.ipsteady_promo.ttlDays = 1;
        },
      },
      {
        name: '仅 B 臂 placement=after_todos',
        mutate: (c) => {
          c.experiments.ipsteady_promo.variant.placement = 'after_todos';
        },
      },
      {
        name: 'A 臂 onlyWhenScoreBelow=50',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.onlyWhenScoreBelow = 50;
        },
      },
      {
        name: '非结构化 priceAnchor',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.priceAnchor = '任意长文本没有标准价格';
          c.experiments.ipsteady_promo.variant.priceAnchor = '任意长文本没有标准价格';
        },
      },
      {
        name: '历史未限定旧锚点 $3.9/月起·首单95折 禁止用于活跃 r004',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.priceAnchor = '$3.9/月起·首单95折';
          c.experiments.ipsteady_promo.variant.priceAnchor = '$3.9/月起·首单95折';
        },
      },
      {
        name: '零元与越界承诺 $0/月起·老客全部包换 必须被拒绝',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.priceAnchor = '$0/月起·老客全部包换';
          c.experiments.ipsteady_promo.variant.priceAnchor = '$0/月起·老客全部包换';
        },
      },
      {
        name: '跨臂不一致 priceAnchor',
        mutate: (c) => {
          c.experiments.ipsteady_promo.control.priceAnchor = '$4.50/月起';
          c.experiments.ipsteady_promo.variant.priceAnchor = '$3.90/月起';
        },
      },
      {
        name: '活跃 r004 切为 mode=aa 必须拒绝（防价格页挂 B 臂 UTM）',
        mutate: (c) => {
          c.experiments.ipsteady_promo.mode = 'aa';
        },
      },
      {
        name: '活跃 r004 切为 mode=off + triggerMode=all 必须拒绝',
        mutate: (c) => {
          c.experiments.ipsteady_promo.mode = 'off';
          c.experiments.ipsteady_promo.triggerMode = 'all';
        },
      },
    ];

    for (const tc of mutateCases) {
      const bad = structuredClone(valid);
      tc.mutate(bad);
      expect(runtimeExperimentsConfigSchema.safeParse(bad).success, tc.name).toBe(false);
      expect(validateActiveR004ReleaseConfig(bad).valid, `releaseCheck 应拒绝: ${tc.name}`).toBe(false);
      bad.version = 2;
      const badPath = path.join(cacheDir, 'bad-r004.json');
      fs.writeFileSync(badPath, JSON.stringify(bad), 'utf8');
      expect(
        () =>
          execFileSync(
            process.execPath,
            [
              'deploy/apply-experiments-config.mjs',
              '--file',
              badPath,
              '--expected-version',
              '1',
              '--target',
              path.join(cacheDir, 'experiments.json'),
            ],
            { stdio: 'pipe' },
          ),
        `apply 应拒绝: ${tc.name}`,
      ).toThrow();
    }

    // 历史 r003 携带旧锚点 $3.9/月起·首单95折 仍可正常读取、关停，并在 --enable-r004 时自动规范化为合规渠道锚点
    const legacyR003 = buildDefaultRuntimeConfig();
    legacyR003.experiments.ipsteady_promo.enabled = true;
    legacyR003.experiments.ipsteady_promo.mode = 'ab';
    legacyR003.experiments.ipsteady_promo.runId = 'r003';
    legacyR003.experiments.ipsteady_promo.triggerMode = 'issue_only';
    legacyR003.experiments.ipsteady_promo.control.visible = true;
    legacyR003.experiments.ipsteady_promo.variant.visible = true;
    legacyR003.experiments.ipsteady_promo.control.priceAnchor = '$3.9/月起·首单95折';
    legacyR003.experiments.ipsteady_promo.variant.priceAnchor = '$3.9/月起·首单95折';
    expect(runtimeExperimentsConfigSchema.safeParse(legacyR003).success).toBe(true);
    const upgradedFromR003 = buildR004ActivationConfig(legacyR003);
    expect(upgradedFromR003.experiments.ipsteady_promo.control.priceAnchor).toContain('本渠道注册新客首单月付首条可享95折');
    expect(validateActiveR004ReleaseConfig(upgradedFromR003).valid).toBe(true);

    // 统一结构化调价（如 $4.50/月起）两臂一致时允许通过
    const repriced = structuredClone(valid);
    repriced.experiments.ipsteady_promo.control.priceAnchor = '$4.50/月起';
    repriced.experiments.ipsteady_promo.variant.priceAnchor = '$4.50/月起';
    expect(runtimeExperimentsConfigSchema.safeParse(repriced).success).toBe(true);

    // CLI 全链路：基线 -> --enable-r004 -> --verify-r004 -> --kill ipsteady_promo（旧版兼容关闭配置）
    const baseCfg = buildDefaultRuntimeConfig();
    baseCfg.experiments.home_mobile.mode = 'ab';
    const basePath = path.join(cacheDir, 'base-standby.json');
    const enabledPath = path.join(cacheDir, 'enabled-r004.json');
    const killedPath = path.join(cacheDir, 'killed-r004.json');
    fs.writeFileSync(basePath, JSON.stringify(baseCfg), 'utf8');

    const enableOut = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'scripts/ab-config.mjs',
          '--enable-r004',
          '--base-file',
          basePath,
          '--out',
          enabledPath,
        ],
        { encoding: 'utf8' },
      ),
    );
    expect(enableOut.ok).toBe(true);
    expect(enableOut.nextVersion).toBe(2);
    expect(enableOut.resolvedDestinations).toHaveLength(10);

    const verifyOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/ab-config.mjs', '--verify-r004', '--file', enabledPath],
        { encoding: 'utf8' },
      ),
    );
    expect(verifyOut.ok).toBe(true);
    expect(verifyOut.resolvedDestinations.find((d: { page: string }) => d.page === 'claude')).toEqual({
      page: 'claude',
      controlHref: 'https://ipsteady.com/pricing?c=ipqc',
      variantHref: 'https://ipsteady.com/use-cases/ai?c=ipqc',
    });
    expect(verifyOut.resolvedDestinations.find((d: { page: string }) => d.page === 'home')).toEqual({
      page: 'home',
      controlHref: 'https://ipsteady.com/pricing?c=ipqc',
      variantHref: 'https://ipsteady.com/static-residential?c=ipqc',
    });

    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'scripts/ab-config.mjs',
        '--kill',
        'ipsteady_promo',
        '--base-file',
        enabledPath,
        '--out',
        killedPath,
      ],
      { stdio: 'pipe' },
    );
    const killed = JSON.parse(fs.readFileSync(killedPath, 'utf8'));
    expect(killed.version).toBe(3);
    expect(killed.experiments.home_mobile.mode).toBe('ab');
    expect(killed.experiments.ipsteady_promo.enabled).toBe(false);
    expect(killed.experiments.ipsteady_promo.mode).toBe('off');
    expect(killed.experiments.ipsteady_promo.triggerMode).toBe('issue_only');
    expect(killed.experiments.ipsteady_promo.control.visible).toBe(false);
    expect(killed.experiments.ipsteady_promo.variant.visible).toBe(false);
    expect(killed.experiments.ipsteady_promo.control.style).toBe('compact');
    expect(killed.experiments.ipsteady_promo.variant.style).toBe('compact');
    expect(killed.experiments.ipsteady_promo.control.cleanAngle).toBeUndefined();
    expect(killed.experiments.ipsteady_promo.variant.cleanAngle).toBeUndefined();
    expect(runtimeExperimentsConfigSchema.safeParse(killed).success).toBe(true);
  });

  it('P0-01 / P0-02：PUT 永远返回 405 Method Not Allowed', async () => {
    vi.stubEnv('IPQC_CACHE_DIR', makeTempCache());
    const res = await PUT();
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET');
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('P0-R2-01：覆盖文件损坏为 `{` 或超限 >16KB 时，GET 返回 503 且内部 fail-closed 关闭推广（绝不 200 恢复展示）', async () => {
    const cacheDir = makeTempCache();
    vi.stubEnv('IPQC_CACHE_DIR', cacheDir);
    const filePath = path.join(cacheDir, 'experiments.json');

    // 1) JSON 损坏为 `{`
    fs.writeFileSync(filePath, '{', 'utf8');
    resetExperimentsStoreCache();
    const corruptState = getRuntimeExperimentsConfig({ forceReload: true });
    expect(corruptState.source).toBe('corrupt_fallback');
    expect(corruptState.config.experiments.ipsteady_promo.enabled).toBe(false);
    expect(corruptState.config.experiments.ipsteady_promo.control.visible).toBe(false);
    const resCorrupt = await GET();
    expect(resCorrupt.status).toBe(503);
    expect(resCorrupt.headers.get('x-experiments-source')).toBe('corrupt_fallback');

    // 2) 超出 16KB 上限
    fs.writeFileSync(filePath, ' '.repeat(MAX_EXPERIMENTS_CONFIG_BYTES + 100), 'utf8');
    resetExperimentsStoreCache();
    const bigState = getRuntimeExperimentsConfig({ forceReload: true });
    expect(bigState.source).toBe('corrupt_fallback');
    expect(bigState.config.experiments.ipsteady_promo.enabled).toBe(false);
    const resBig = await GET();
    expect(resBig.status).toBe(503);

    // 3) P0-R2-01 热缓存绕过回归：首次 200 成功读取后撤销读权限（chmod 000，mtime 与 size 不变），推进 >5s 复检必须返回 corrupt_fallback 与 503
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const okCfg = buildDefaultRuntimeConfig();
      okCfg.version = 4;
      fs.writeFileSync(filePath, `${JSON.stringify(okCfg, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      resetExperimentsStoreCache();
      const baseNow = 1_800_000_000_000;
      const warm = getRuntimeExperimentsConfig({ nowMs: baseNow });
      expect(warm.source).toBe('override');
      expect(warm.config.version).toBe(4);

      const stBefore = fs.statSync(filePath);
      fs.chmodSync(filePath, 0o000);
      try {
        // 保持 mtime 不变，推进 8s 超过 5s RECHECK_INTERVAL_MS，不传 forceReload 也必须检测到 EACCES
        const rechecked = getRuntimeExperimentsConfig({ nowMs: baseNow + 8_000 });
        expect(rechecked.source).toBe('corrupt_fallback');
        expect(rechecked.config.experiments.ipsteady_promo.enabled).toBe(false);
        expect(rechecked.config.experiments.ipsteady_promo.control.visible).toBe(false);
        expect(stBefore.size).toBeGreaterThan(0);

        const resRevoked = await GET();
        expect(resRevoked.status).toBe(503);
      } finally {
        fs.chmodSync(filePath, 0o600);
      }
    }
  });

  it('P1-01 / P1-02 / P1-08：逐项独立校验非法渠道链接、非预期端口/路径、HTML 注入、字符串 "false"、实验键错配与未实现 placement', () => {
    const base = buildDefaultRuntimeConfig();

    const badPort = structuredClone(base);
    (badPort.experiments.ipsteady_promo.variant as Record<string, unknown>).href =
      'https://ipsteady.com:8443/?c=ipqc';
    expect(runtimeExperimentsConfigSchema.safeParse(badPort).success).toBe(false);

    const badQuery = structuredClone(base);
    (badQuery.experiments.ipsteady_promo.variant as Record<string, unknown>).href =
      'https://ipsteady.com/other?c=hijack';
    expect(runtimeExperimentsConfigSchema.safeParse(badQuery).success).toBe(false);

    const badHtml = structuredClone(base);
    badHtml.experiments.home_mobile.variant.cta = '<script>alert(1)</script>';
    expect(runtimeExperimentsConfigSchema.safeParse(badHtml).success).toBe(false);

    const badVisible = structuredClone(base);
    (badVisible.experiments.ipsteady_promo.control as Record<string, unknown>).visible = 'false';
    expect(runtimeExperimentsConfigSchema.safeParse(badVisible).success).toBe(false);

    const badId = structuredClone(base);
    (badId.experiments.home_mobile as Record<string, unknown>).id = 'claude_desktop';
    expect(runtimeExperimentsConfigSchema.safeParse(badId).success).toBe(false);

    const badPlacement = structuredClone(base);
    (badPlacement.experiments.ipsteady_promo.variant as Record<string, unknown>).placement =
      'top_banner';
    expect(runtimeExperimentsConfigSchema.safeParse(badPlacement).success).toBe(false);
  });

  it('P0-03 / P1-03 / P1-R2-01：本地原子写入强制 expectedVersion 且强制版本严格递增（拒绝省略版本与版本回退）', async () => {
    const cacheDir = makeTempCache();
    vi.stubEnv('IPQC_CACHE_DIR', cacheDir);

    const v2 = buildDefaultRuntimeConfig();
    v2.version = 2;
    v2.updatedAt = '2026-12-20T22:30:00+08:00';
    v2.experiments.ipsteady_promo.mode = 'ab';
    v2.experiments.ipsteady_promo.runId = 'r001';
    v2.experiments.ipsteady_promo.trafficPercent = 20;
    v2.experiments.ipsteady_promo.variant.onlyWhenScoreBelow = 80;
    v2.experiments.ipsteady_promo.variant.cta = '试试独享静态家宽';

    writeRuntimeExperimentsConfig(v2, { expectedVersion: 1 });
    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('x-experiments-source')).toBe('override');
    const live = await getRes.json();
    expect(live.version).toBe(2);

    // 1) 乐观锁冲突（基于旧 version=1 写入必须抛出 ConfigVersionConflictError）
    const staleWrite = structuredClone(v2);
    staleWrite.version = 3;
    expect(() => writeRuntimeExperimentsConfig(staleWrite, { expectedVersion: 1 })).toThrow(
      ConfigVersionConflictError,
    );

    // 2) P1-R2-01：即使 expectedVersion=2 匹配，回退到 version=1 或重复 version=2 也必须被拒绝
    const rollback = structuredClone(v2);
    rollback.version = 1;
    expect(() => writeRuntimeExperimentsConfig(rollback, { expectedVersion: 2 })).toThrow(
      ConfigVersionConflictError,
    );
    expect(() => writeRuntimeExperimentsConfig(v2, { expectedVersion: 2 })).toThrow(
      ConfigVersionConflictError,
    );
  });

  it('P0-R2-03：ab-config.mjs --kill 在无覆盖基线时拒绝误关线上实验；传入真实基线时只关闭目标实验并保留其余 ab 实验', () => {
    const cacheDir = makeTempCache();
    const repoRoot = process.cwd();

    // 1) 空缓存目录直接 --kill ipsteady_promo 必须退出非 0，绝不静默生成 home_mobile=off / claude_desktop=off
    let failedWithoutBaseline = false;
    try {
      execFileSync(process.execPath, ['--import', 'tsx', 'scripts/ab-config.mjs', '--kill', 'ipsteady_promo'], {
        cwd: repoRoot,
        env: { ...process.env, IPQC_CACHE_DIR: cacheDir },
        stdio: 'pipe',
      });
    } catch {
      failedWithoutBaseline = true;
    }
    expect(failedWithoutBaseline).toBe(true);
    expect(fs.existsSync(path.join(cacheDir, 'experiments.json'))).toBe(false);

    // 2) 提供真实基线文件（home_mobile=ab, claude_desktop=ab）并输出到目标文件
    const baseCfg = buildDefaultRuntimeConfig();
    baseCfg.experiments.home_mobile.mode = 'ab';
    baseCfg.experiments.claude_desktop.mode = 'ab';
    const basePath = path.join(cacheDir, 'prod-baseline.json');
    const outPath = path.join(cacheDir, 'killed.json');
    fs.writeFileSync(basePath, JSON.stringify(baseCfg, null, 2), 'utf8');

    execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/ab-config.mjs', '--kill', 'ipsteady_promo', '--base-file', basePath, '--out', outPath],
      {
        cwd: repoRoot,
        env: { ...process.env, IPQC_CACHE_DIR: cacheDir },
        stdio: 'pipe',
      },
    );
    const killed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    expect(killed.version).toBe(2);
    expect(killed.experiments.home_mobile.mode).toBe('ab');
    expect(killed.experiments.claude_desktop.mode).toBe('ab');
    expect(killed.experiments.ipsteady_promo.enabled).toBe(false);
    expect(killed.experiments.ipsteady_promo.control.visible).toBe(false);

    // 3) P0-R2-03 / P1-R2-01：--out 严禁指向正在生效的活动 experiments.json（或其符号链接），杜绝绕过版本保护回退
    const activePath = path.join(cacheDir, 'experiments.json');
    const activeV9 = buildDefaultRuntimeConfig();
    activeV9.version = 9;
    activeV9.experiments.home_mobile.mode = 'ab';
    fs.writeFileSync(activePath, `${JSON.stringify(activeV9, null, 2)}\n`, 'utf8');

    let blockedDirectOut = false;
    try {
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'scripts/ab-config.mjs',
          '--kill',
          'ipsteady_promo',
          '--base-file',
          basePath,
          '--out',
          activePath,
        ],
        {
          cwd: repoRoot,
          env: { ...process.env, IPQC_CACHE_DIR: cacheDir },
          stdio: 'pipe',
        },
      );
    } catch {
      blockedDirectOut = true;
    }
    expect(blockedDirectOut).toBe(true);
    expect(JSON.parse(fs.readFileSync(activePath, 'utf8')).version).toBe(9);
  });

  it('P0-R2-03 / P1-R2-03：受限 SSH 原子应用脚本 deploy/apply-experiments-config.mjs 端到端校验 + 存储锁不抢占存活进程', () => {
    const cacheDir = makeTempCache();
    const repoRoot = process.cwd();
    const targetPath = path.join(cacheDir, 'experiments.json');
    const incomingPath = path.join(cacheDir, 'incoming.json');

    // 1) 合法 v1 -> v2 应用成功（纯 node 零 tsx 依赖）
    const v2 = buildDefaultRuntimeConfig();
    v2.version = 2;
    v2.experiments.home_mobile.mode = 'ab';
    v2.experiments.ipsteady_promo.enabled = false;
    v2.experiments.ipsteady_promo.control.visible = false;
    fs.writeFileSync(incomingPath, `${JSON.stringify(v2, null, 2)}\n`, 'utf8');

    const out = execFileSync(
      process.execPath,
      [
        'deploy/apply-experiments-config.mjs',
        '--file',
        incomingPath,
        '--expected-version',
        '1',
        '--target',
        targetPath,
      ],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(JSON.parse(out)).toMatchObject({ ok: true, version: 2 });
    expect(JSON.parse(fs.readFileSync(targetPath, 'utf8')).version).toBe(2);

    // 2) expectedVersion 不匹配被拒绝
    const v3 = structuredClone(v2);
    v3.version = 3;
    fs.writeFileSync(incomingPath, `${JSON.stringify(v3, null, 2)}\n`, 'utf8');
    expect(() =>
      execFileSync(
        process.execPath,
        [
          'deploy/apply-experiments-config.mjs',
          '--file',
          incomingPath,
          '--expected-version',
          '1',
          '--target',
          targetPath,
        ],
        { cwd: repoRoot, stdio: 'pipe' },
      ),
    ).toThrow();

    // 3) 版本回退（version=1, expectedVersion=2）与非法 href / HTML 注入全部被拒绝
    for (const mutate of [
      (c: ReturnType<typeof buildDefaultRuntimeConfig>) => {
        c.version = 1;
      },
      (c: ReturnType<typeof buildDefaultRuntimeConfig>) => {
        c.version = 3;
        (c.experiments.ipsteady_promo.control as Record<string, unknown>).href =
          'https://evil.example/?c=ipqc';
      },
      (c: ReturnType<typeof buildDefaultRuntimeConfig>) => {
        c.version = 3;
        c.experiments.home_mobile.variant.cta = '<script>alert(1)</script>';
      },
    ]) {
      const bad = structuredClone(v2);
      mutate(bad);
      fs.writeFileSync(incomingPath, `${JSON.stringify(bad, null, 2)}\n`, 'utf8');
      expect(() =>
        execFileSync(
          process.execPath,
          [
            'deploy/apply-experiments-config.mjs',
            '--file',
            incomingPath,
            '--expected-version',
            '2',
            '--target',
            targetPath,
          ],
          { cwd: repoRoot, stdio: 'pipe' },
        ),
      ).toThrow();
    }
    expect(JSON.parse(fs.readFileSync(targetPath, 'utf8')).version).toBe(2);

    // 4) P1-R2-03：存活 PID 持有的配置写锁绝不被抢占，而死 PID 遗留锁可安全自愈
    vi.stubEnv('IPQC_CACHE_DIR', cacheDir);
    const lockPath = `${targetPath}.lock`;
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, token: 'alive-holder', startedAt: 1_000 }),
      'utf8',
    );
    expect(() =>
      writeRuntimeExperimentsConfig(v3, { expectedVersion: 2, nowFn: () => 1_000 + 60_000 }),
    ).toThrow(/配置写锁被占用/);
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8')).token).toBe('alive-holder');

    // 切换为已死 PID 遗留锁 -> 自动清理并成功写入 v3
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, token: 'dead-holder', startedAt: 1_000 }),
      'utf8',
    );
    const savedV3 = writeRuntimeExperimentsConfig(v3, {
      expectedVersion: 2,
      nowFn: () => 2_000,
    });
    expect(savedV3.version).toBe(3);
  });

  it('热配支持 priceAnchor / copyMode / scenarioOverrides 且同步通过部署脚本校验，同时拦截非法场景键与 HTML 注入', () => {
    const cacheDir = makeTempCache();
    const repoRoot = process.cwd();
    const incomingPath = path.join(cacheDir, 'incoming-scenarios.json');
    const targetPath = path.join(cacheDir, 'experiments.json');

    const v2 = buildDefaultRuntimeConfig();
    v2.version = 2;
    v2.experiments.ipsteady_promo.mode = 'ab';
    v2.experiments.ipsteady_promo.runId = 'price01';
    v2.experiments.ipsteady_promo.variant.copyMode = 'contextual';
    v2.experiments.ipsteady_promo.variant.priceAnchor = '$4.50/月起';
    v2.experiments.ipsteady_promo.variant.href = 'https://ipsteady.com/pricing?c=ipqc';
    v2.experiments.ipsteady_promo.variant.scenarioOverrides = {
      ai_risk: {
        href: 'https://ipsteady.com/use-cases/ai?c=ipqc',
        headline: '主力 AI 账号，给它配一条独享静态家宽',
        cta: '限时体验',
      },
      res_fail: {
        href: 'https://ipsteady.com/quality?c=ipqc#delivery-checks',
      },
      blacklist_hit: {
        href: 'https://ipsteady.com/quality?c=ipqc#risk',
      },
      retest_hopping: {
        href: 'https://ipsteady.com/static-residential?c=ipqc#fixed-exit',
      },
    };

    expect(runtimeExperimentsConfigSchema.safeParse(v2).success).toBe(true);
    fs.writeFileSync(incomingPath, `${JSON.stringify(v2, null, 2)}\n`, 'utf8');
    execFileSync(
      process.execPath,
      [
        'deploy/apply-experiments-config.mjs',
        '--file',
        incomingPath,
        '--expected-version',
        '1',
        '--target',
        targetPath,
      ],
      { cwd: repoRoot, stdio: 'pipe' },
    );
    const applied = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    expect(applied.experiments.ipsteady_promo.variant.href).toBe('https://ipsteady.com/pricing?c=ipqc');
    expect(applied.experiments.ipsteady_promo.variant.priceAnchor).toBe('$4.50/月起');
    expect(applied.experiments.ipsteady_promo.variant.scenarioOverrides.ai_risk.href).toBe(
      'https://ipsteady.com/use-cases/ai?c=ipqc',
    );
    expect(applied.experiments.ipsteady_promo.variant.scenarioOverrides.ai_risk.cta).toBe('限时体验');

    // 非法场景 ID、非白名单落地页与渠道劫持参数均被 schema 与部署脚本双重拒绝
    for (const mutate of [
      (c: ReturnType<typeof buildDefaultRuntimeConfig>) => {
        (c.experiments.ipsteady_promo.variant.scenarioOverrides as Record<string, unknown>).unknown_scene = {
          headline: 'bad',
        };
      },
      (c: ReturnType<typeof buildDefaultRuntimeConfig>) => {
        (c.experiments.ipsteady_promo.variant.scenarioOverrides!.ai_risk as Record<string, unknown>).href =
          'https://ipsteady.com/use-cases/ai?c=hijack';
      },
      (c: ReturnType<typeof buildDefaultRuntimeConfig>) => {
        (c.experiments.ipsteady_promo.variant as Record<string, unknown>).href =
          'https://ipsteady.com/not-allowlisted?c=ipqc';
      },
    ]) {
      const badScenario = structuredClone(v2);
      badScenario.version = 3;
      mutate(badScenario);
      expect(runtimeExperimentsConfigSchema.safeParse(badScenario).success).toBe(false);
      fs.writeFileSync(incomingPath, `${JSON.stringify(badScenario, null, 2)}\n`, 'utf8');
      expect(() =>
        execFileSync(
          process.execPath,
          [
            'deploy/apply-experiments-config.mjs',
            '--file',
            incomingPath,
            '--expected-version',
            '2',
            '--target',
            targetPath,
          ],
          { cwd: repoRoot, stdio: 'pipe' },
        ),
      ).toThrow();
    }
  });

  it('P1（home_mobile r002）全链路：--enable-p1 / --verify-p1 / apply-experiments-config / --kill 兼容与单变量锁', () => {
    const cacheDir = makeTempCache();
    const repoRoot = path.resolve(process.cwd());
    const baseCfg = buildDefaultRuntimeConfig();
    baseCfg.version = 6;
    baseCfg.experiments.ipsteady_promo.enabled = true;
    baseCfg.experiments.ipsteady_promo.mode = 'off';
    baseCfg.experiments.ipsteady_promo.runId = 'v4_price';
    baseCfg.experiments.ipsteady_promo.triggerMode = 'all';
    baseCfg.experiments.ipsteady_promo.control.visible = true;
    baseCfg.experiments.ipsteady_promo.control.style = 'responsive';
    baseCfg.experiments.ipsteady_promo.control.cleanAngle = 'price';

    const p1 = buildP1ActivationConfig(baseCfg);
    expect(p1.version).toBe(7);
    expect(validateActiveP1ReleaseConfig(p1).valid).toBe(true);
    expect(p1.experiments.home_mobile.runId).toBe('r002');
    expect(p1.experiments.home_mobile.control.mobileTopSlot).toBe('network_boost');
    expect(p1.experiments.home_mobile.variant.mobileTopSlot).toBe('residential');
    expect(p1.experiments.home_mobile.control.showClaude).toBe(false);
    expect(p1.experiments.home_mobile.variant.showClaude).toBe(false);
    expect(p1.experiments.ipsteady_promo.runId).toBe('v4_price');
    expect(p1.experiments.ipsteady_promo.enabled).toBe(true);

    // 冲突校验：若 ipsteady_promo 同时开启 ab 或反转槽位，validateActiveP1ReleaseConfig 必须拒绝
    const conflictPromo = structuredClone(p1);
    conflictPromo.experiments.ipsteady_promo.mode = 'ab';
    expect(validateActiveP1ReleaseConfig(conflictPromo).valid).toBe(false);

    const flipped = structuredClone(p1);
    flipped.experiments.home_mobile.variant.mobileTopSlot = 'network_boost';
    expect(validateActiveP1ReleaseConfig(flipped).valid).toBe(false);

    // CLI + deploy/apply-experiments-config.mjs 原子部署与回滚全链路
    const basePath = path.join(cacheDir, 'v6.json');
    const draftPath = path.join(cacheDir, 'v7-p1.json');
    const killedPath = path.join(cacheDir, 'v8-kill.json');
    const targetPath = path.join(cacheDir, 'experiments.json');
    fs.writeFileSync(basePath, JSON.stringify(baseCfg, null, 2), 'utf8');
    fs.writeFileSync(targetPath, JSON.stringify(baseCfg, null, 2), 'utf8');

    const enableOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/ab-config.mjs', '--enable-p1', '--base-file', basePath, '--out', draftPath],
        { cwd: repoRoot, encoding: 'utf8' },
      ),
    );
    expect(enableOut.ok).toBe(true);
    expect(enableOut.nextVersion).toBe(7);

    const verifyOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/ab-config.mjs', '--verify-p1', '--file', draftPath],
        { cwd: repoRoot, encoding: 'utf8' },
      ),
    );
    expect(verifyOut.ok).toBe(true);

    execFileSync(
      process.execPath,
      ['deploy/apply-experiments-config.mjs', '--file', draftPath, '--expected-version', '6', '--target', targetPath],
      { cwd: repoRoot, stdio: 'pipe' },
    );
    const liveV7 = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    expect(liveV7.version).toBe(7);
    expect(liveV7.experiments.home_mobile.variant.mobileTopSlot).toBe('residential');

    execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/ab-config.mjs', '--kill', 'home_mobile', '--base-file', draftPath, '--out', killedPath],
      { cwd: repoRoot, stdio: 'pipe' },
    );
    const killed = JSON.parse(fs.readFileSync(killedPath, 'utf8'));
    expect(killed.version).toBe(8);
    expect(killed.experiments.home_mobile.mode).toBe('off');
    expect(killed.experiments.home_mobile.control.mobileTopSlot).toBeUndefined();
    expect(killed.experiments.home_mobile.variant.mobileTopSlot).toBeUndefined();
    expect(killed.experiments.ipsteady_promo.enabled).toBe(true);

    // P1 胜出全量放量（--ship-p1）：mode=off、control/variant.mobileTopSlot=residential、保留常驻广告
    const shippedPath = path.join(cacheDir, 'v8-ship-p1.json');
    const shipOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/ab-config.mjs', '--ship-p1', '--base-file', draftPath, '--out', shippedPath],
        { cwd: repoRoot, encoding: 'utf8' },
      ),
    );
    expect(shipOut.ok).toBe(true);
    expect(shipOut.nextVersion).toBe(8);
    const shipped = JSON.parse(fs.readFileSync(shippedPath, 'utf8'));
    expect(shipped.experiments.home_mobile.mode).toBe('off');
    expect(shipped.experiments.home_mobile.runId).toBe('p1_residential');
    expect(shipped.experiments.home_mobile.control.mobileTopSlot).toBe('residential');
    expect(shipped.experiments.home_mobile.variant.mobileTopSlot).toBe('residential');
    expect(shipped.experiments.ipsteady_promo.enabled).toBe(true);
    expect(shipped.experiments.ipsteady_promo.runId).toBe('v4_price');
    expect(buildP1ShipConfig(baseCfg).experiments.home_mobile.control.mobileTopSlot).toBe('residential');
  });

  it('C1（ipsteady_promo r006 / ai_risk_ab）全链路：--enable-c1 / --verify-c1 / --validate / apply-experiments-config / --ship-c1 / --kill-c1 回退 v4_price 不关广告', () => {
    const cacheDir = makeTempCache();
    const repoRoot = process.cwd();
    const baseCfg = buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), {
      incrementVersion: false,
    });
    baseCfg.version = 8;

    const c1 = buildC1ActivationConfig(baseCfg);
    expect(c1.version).toBe(9);
    expect(c1.experiments.ipsteady_promo.enabled).toBe(true);
    expect(c1.experiments.ipsteady_promo.mode).toBe('ab');
    expect(c1.experiments.ipsteady_promo.runId).toBe('r006');
    expect(c1.experiments.ipsteady_promo.triggerMode).toBe('ai_risk_ab');
    expect(c1.experiments.ipsteady_promo.control.style).toBe('responsive');
    expect(c1.experiments.ipsteady_promo.variant.style).toBe('responsive');
    expect(c1.experiments.ipsteady_promo.control.scenarioOverrides).toBeUndefined();
    expect(c1.experiments.ipsteady_promo.variant.scenarioOverrides).toEqual({
      ai_risk: {
        cta: '查看 AI 线路选型表',
        compactCta: '看线路选型',
      },
    });
    const c1Check = validateActiveC1ReleaseConfig(c1);
    expect(c1Check.valid).toBe(true);
    expect(c1Check.resolvedAiPages).toHaveLength(3);
    for (const row of c1Check.resolvedAiPages) {
      expect(row.href).toBe('https://ipsteady.com/use-cases/ai?c=ipqc');
      expect(row.controlCta).toBe('查看 AI 独享方案');
      expect(row.controlCompactCta).toBe('看 AI 独享');
      expect(row.variantCta).toBe('查看 AI 线路选型表');
      expect(row.variantCompactCta).toBe('看线路选型');
    }

    // 篡改单变量锁必须被 Zod 与 apply-experiments-config.mjs 双端拦截
    const invalidMutators: Array<(x: typeof c1) => void> = [
      (x) => {
        x.experiments.ipsteady_promo.variant.scenarioOverrides!.ai_risk!.headline = '改标题违规';
      },
      (x) => {
        x.experiments.ipsteady_promo.variant.scenarioOverrides!.clean_price = { cta: '越界改高分' };
      },
      (x) => {
        x.experiments.ipsteady_promo.control.scenarioOverrides = { ai_risk: { cta: '篡改 A 臂' } };
      },
      (x) => {
        x.experiments.ipsteady_promo.variant.scenarioOverrides!.ai_risk!.cta = '乱写文案';
      },
      (x) => {
        x.experiments.ipsteady_promo.variant.style = 'card';
      },
    ];
    for (const [idx, mutate] of invalidMutators.entries()) {
      const bad = structuredClone(c1);
      mutate(bad);
      expect(runtimeExperimentsConfigSchema.safeParse(bad).success).toBe(false);
      const badPath = path.join(cacheDir, `bad-c1-${idx}.json`);
      fs.writeFileSync(badPath, JSON.stringify(bad, null, 2), 'utf8');
      expect(() =>
        execFileSync(
          process.execPath,
          ['deploy/apply-experiments-config.mjs', '--file', badPath, '--expected-version', '8', '--target', path.join(cacheDir, 'never.json')],
          { cwd: repoRoot, stdio: 'pipe' },
        ),
      ).toThrow();
    }

    // CLI 全链路：基线 v8 -> --enable-c1 -> --verify-c1 -> --validate -> apply-experiments-config -> --ship-c1 -> --kill-c1
    const basePath = path.join(cacheDir, 'v8-base.json');
    const c1DraftPath = path.join(cacheDir, 'v9-c1.json');
    const shippedPath = path.join(cacheDir, 'v10-ship-c1.json');
    const restoredPath = path.join(cacheDir, 'v10-restore-v4.json');
    const targetPath = path.join(cacheDir, 'experiments.json');
    fs.writeFileSync(basePath, JSON.stringify(baseCfg, null, 2), 'utf8');
    fs.writeFileSync(targetPath, JSON.stringify(baseCfg, null, 2), 'utf8');

    const enableOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/ab-config.mjs', '--enable-c1', '--base-file', basePath, '--out', c1DraftPath],
        { cwd: repoRoot, encoding: 'utf8' },
      ),
    );
    expect(enableOut.ok).toBe(true);
    expect(enableOut.nextVersion).toBe(9);
    expect(enableOut.resolvedAiPages).toHaveLength(3);

    const verifyOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/ab-config.mjs', '--verify-c1', '--file', c1DraftPath],
        { cwd: repoRoot, encoding: 'utf8' },
      ),
    );
    expect(verifyOut.ok).toBe(true);

    execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/ab-config.mjs', '--validate', c1DraftPath],
      { cwd: repoRoot, stdio: 'pipe' },
    );

    execFileSync(
      process.execPath,
      ['deploy/apply-experiments-config.mjs', '--file', c1DraftPath, '--expected-version', '8', '--target', targetPath],
      { cwd: repoRoot, stdio: 'pipe' },
    );
    const liveV9 = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    expect(liveV9.version).toBe(9);
    expect(liveV9.experiments.ipsteady_promo.triggerMode).toBe('ai_risk_ab');
    expect(liveV9.experiments.ipsteady_promo.runId).toBe('r006');

    // --ship-c1：零代码永久放量，全站常驻且 ai_risk 永久用新选型表按钮
    const shipOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/ab-config.mjs', '--ship-c1', '--base-file', c1DraftPath, '--out', shippedPath],
        { cwd: repoRoot, encoding: 'utf8' },
      ),
    );
    expect(shipOut.ok).toBe(true);
    expect(shipOut.nextVersion).toBe(10);
    const shipped = JSON.parse(fs.readFileSync(shippedPath, 'utf8'));
    expect(shipped.experiments.ipsteady_promo.enabled).toBe(true);
    expect(shipped.experiments.ipsteady_promo.mode).toBe('off');
    expect(shipped.experiments.ipsteady_promo.triggerMode).toBe('all');
    expect(shipped.experiments.ipsteady_promo.runId).toBe('v5_ai_cta');
    expect(shipped.experiments.ipsteady_promo.control.style).toBe('responsive');
    expect(shipped.experiments.ipsteady_promo.control.cleanAngle).toBe('price');
    expect(shipped.experiments.ipsteady_promo.control.scenarioOverrides).toEqual({
      ai_risk: { cta: '查看 AI 线路选型表', compactCta: '看线路选型' },
    });
    expect(buildC1ShipConfig(baseCfg).experiments.ipsteady_promo.runId).toBe('v5_ai_cta');

    // --kill-c1：保留原版切回 v4_price 全站常驻基线，绝不误关 ipsteady_promo
    const killOut = JSON.parse(
      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/ab-config.mjs', '--kill-c1', '--base-file', c1DraftPath, '--out', restoredPath],
        { cwd: repoRoot, encoding: 'utf8' },
      ),
    );
    expect(killOut.ok).toBe(true);
    expect(killOut.promoEnabled).toBe(true);
    const restored = JSON.parse(fs.readFileSync(restoredPath, 'utf8'));
    expect(restored.version).toBe(10);
    expect(restored.experiments.ipsteady_promo.enabled).toBe(true);
    expect(restored.experiments.ipsteady_promo.mode).toBe('off');
    expect(restored.experiments.ipsteady_promo.triggerMode).toBe('all');
    expect(restored.experiments.ipsteady_promo.runId).toBe('v4_price');
    expect(restored.experiments.ipsteady_promo.control.style).toBe('responsive');
    expect(restored.experiments.ipsteady_promo.control.cleanAngle).toBe('price');
    expect(restored.experiments.ipsteady_promo.control.scenarioOverrides).toBeUndefined();
    expect(restored.experiments.ipsteady_promo.variant.scenarioOverrides).toBeUndefined();
    execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/ab-config.mjs', '--validate', restoredPath],
      { cwd: repoRoot, stdio: 'pipe' },
    );
  });
});
