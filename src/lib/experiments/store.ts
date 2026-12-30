import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDefaultRuntimeConfig,
  buildDefaultRuntimeV2Config,
  MAX_EXPERIMENTS_CONFIG_BYTES,
  projectV2ToV1Config,
  runtimeExperimentsConfigSchema,
  runtimeExperimentsV2ConfigSchema,
  type ExperimentSchemaVersion,
  type RuntimeExperimentsConfig,
  type RuntimeExperimentsV2Config,
} from './schema';

const RECHECK_INTERVAL_MS = 5_000;
const LOCK_RELEASE_FENCE_MS = 25_000;
const RECLAIM_LOCK_STALE_MS = 5_000;
const RECLAIM_RELEASE_FENCE_MS = 4_000;

export type ExperimentsConfigSource = 'override' | 'default' | 'corrupt_fallback';

interface CachedState {
  filePath: string;
  checkedAtMs: number;
  source: ExperimentsConfigSource;
  config: RuntimeExperimentsConfig;
  error: string | null;
}

interface CachedV2State {
  v2Path: string;
  v1Path: string;
  checkedAtMs: number;
  source: ExperimentsConfigSource;
  sourceSchemaVersion: ExperimentSchemaVersion;
  rawV2: RuntimeExperimentsV2Config | null;
  rawV1: RuntimeExperimentsConfig | null;
  error: string | null;
}

let cachedState: CachedState | null = null;
let cachedV2State: CachedV2State | null = null;

export function resolveExperimentsConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const cacheDir = env.IPQC_CACHE_DIR?.trim() || path.join(process.cwd(), '.cache');
  return path.join(cacheDir, 'experiments.json');
}

export function resolveExperimentsV2ConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const cacheDir = env.IPQC_CACHE_DIR?.trim() || path.join(process.cwd(), '.cache');
  return path.join(cacheDir, 'experiments.v2.json');
}

/** 跨 v1/v2 统一目录级写锁路径（闭环 B03：写入、迁移、回滚共用同一把锁） */
export function resolveExperimentsGlobalLockPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const cacheDir = env.IPQC_CACHE_DIR?.trim() || path.join(process.cwd(), '.cache');
  return path.join(cacheDir, '.experiments.global.lock');
}

/** 独立商业变现实验 v3 配置文件路径（与 v1/v2 物理分离） */
export function resolvePromoAbV3ConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const cacheDir = env.IPQC_CACHE_DIR?.trim() || path.join(process.cwd(), '.cache');
  return path.join(cacheDir, 'experiments.promo-ab.v3.json');
}

/** 复用跨 v1/v2/v3 全局写锁执行原子操作（闭环 P0-8） */
export function withGlobalExperimentsLock<T>(
  fn: () => T,
  options?: { env?: Record<string, string | undefined>; nowFn?: () => number },
): T {
  const env = options?.env ?? process.env;
  const nowFn = options?.nowFn ?? (() => Date.now());
  const globalLockPath = resolveExperimentsGlobalLockPath(env);
  const lockHandle = acquireGlobalExperimentsLock(globalLockPath, nowFn);
  try {
    return fn();
  } finally {
    releaseGlobalExperimentsLock(globalLockPath, lockHandle, nowFn);
  }
}

function acquireGlobalExperimentsLock(
  lockPath: string,
  nowFn: () => number,
): { token: string; acquiredAt: number; ino: number | null } {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const lockToken = crypto.randomBytes(12).toString('hex');
  const acquiredAt = nowFn();
  const lockPayload = JSON.stringify({ pid: process.pid, token: lockToken, startedAt: acquiredAt });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const lockTmp = `${lockPath}.tmp.${process.pid}.${lockToken}.${attempt}`;
    try {
      fs.writeFileSync(lockTmp, lockPayload, { encoding: 'utf8', mode: 0o600 });
      fs.linkSync(lockTmp, lockPath);
      let ino: number | null = null;
      try {
        ino = fs.lstatSync(lockPath).ino ?? null;
      } catch {
        ino = null;
      }
      try {
        fs.unlinkSync(lockTmp);
      } catch {
        // ignore
      }
      return { token: lockToken, acquiredAt, ino };
    } catch (err) {
      try {
        if (fs.existsSync(lockTmp)) fs.unlinkSync(lockTmp);
      } catch {
        // ignore
      }
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      let staleToken: string | null = null;
      let canReclaim = false;
      try {
        const mtimeAge = Math.max(0, Date.now() - fs.statSync(lockPath).mtimeMs);
        let parsedLock: { pid?: unknown; token?: unknown } | null = null;
        try {
          parsedLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        } catch {
          parsedLock = null;
        }
        const alive = parsedLock?.pid ? isPidAlive(Number(parsedLock.pid)) : false;
        canReclaim = parsedLock ? !alive : mtimeAge > 2_000;
        staleToken = typeof parsedLock?.token === 'string' ? parsedLock.token : null;
      } catch {
        canReclaim = false;
      }
      if (canReclaim && tryReclaimDeadLock(lockPath, staleToken, nowFn)) {
        continue;
      }
      throw new Error('配置全局写锁被占用，请稍后重试');
    }
  }
  throw new Error('无法获取配置全局写锁');
}

function releaseGlobalExperimentsLock(
  lockPath: string,
  handle: { token: string; acquiredAt: number; ino: number | null },
  nowFn: () => number,
): void {
  if (nowFn() - handle.acquiredAt < LOCK_RELEASE_FENCE_MS) {
    try {
      const st = fs.lstatSync(lockPath);
      const curLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      const sameIno = handle.ino === null || st.ino === handle.ino;
      if (sameIno && curLock?.token === handle.token && nowFn() - handle.acquiredAt < LOCK_RELEASE_FENCE_MS) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // ignore
    }
  }
}

function readCrossVersionMaxDiskVersion(
  env: Record<string, string | undefined>,
  nowMs: number,
): { version: number; hasV2File: boolean; curV2: ReturnType<typeof getRuntimeExperimentsV2Config>; curV1: ReturnType<typeof getRuntimeExperimentsConfig> } {
  const v2Path = resolveExperimentsV2ConfigPath(env);
  const hasV2File = fs.existsSync(v2Path);
  const curV2 = getRuntimeExperimentsV2Config({ forceReload: true, env, nowMs });
  const curV1 = getRuntimeExperimentsConfig({ forceReload: true, env, nowMs });
  if (curV2.source === 'corrupt_fallback' || curV1.source === 'corrupt_fallback') {
    throw new ConfigVersionConflictError(
      `当前磁盘配置处于损坏状态（v2=${curV2.error ?? 'ok'}, v1=${curV1.error ?? 'ok'}），请先人工核查备份后再修复`,
    );
  }
  const v2Ver = curV2.rawV2?.version ?? 0;
  const v1Ver = curV1.config.version ?? 1;
  return {
    version: Math.max(v1Ver, v2Ver),
    hasV2File,
    curV2,
    curV1,
  };
}

export function resetExperimentsStoreCache(): void {
  cachedState = null;
  cachedV2State = null;
}

/** 配置文件已存在但损坏/超限/无权限/schema 失败时的 fail-closed 回退配置（推广位强制关闭，回应 P0-R2-01） */
export function buildFailClosedRuntimeConfig(): RuntimeExperimentsConfig {
  const cfg = buildDefaultRuntimeConfig();
  cfg.experiments.ipsteady_promo.enabled = false;
  cfg.experiments.ipsteady_promo.mode = 'off';
  cfg.experiments.ipsteady_promo.control.visible = false;
  cfg.experiments.ipsteady_promo.variant.visible = false;
  return cfg;
}

/**
 * 读取服务端运行时实验配置：
 * - 严格区分 ENOENT（首次无覆盖文件 -> 返回内置 default）与文件异常（损坏/超限/无权/schema 非法 -> 返回 corrupt_fallback，API 返回 503）
 * - 每 5 秒真正重新 stat + 读取这份 <= 16KB 的配置（不再仅凭 mtime+size 跳过读取，回应 P0-R2-01 权限撤销场景）
 */
export function getRuntimeExperimentsConfig(
  options: {
    forceReload?: boolean;
    env?: Record<string, string | undefined>;
    nowMs?: number;
  } = {},
): {
  config: RuntimeExperimentsConfig;
  source: ExperimentsConfigSource;
  error: string | null;
} {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const filePath = resolveExperimentsConfigPath(env);

  if (
    !options.forceReload &&
    cachedState &&
    cachedState.filePath === filePath &&
    nowMs - cachedState.checkedAtMs < RECHECK_INTERVAL_MS
  ) {
    return {
      config: cachedState.config,
      source: cachedState.source,
      error: cachedState.error,
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      const fallback = buildDefaultRuntimeConfig();
      cachedState = {
        filePath,
        checkedAtMs: nowMs,
        source: 'default',
        config: fallback,
        error: null,
      };
      return { config: fallback, source: 'default', error: null };
    }
    const failClosed = buildFailClosedRuntimeConfig();
    cachedState = {
      filePath,
      checkedAtMs: nowMs,
      source: 'corrupt_fallback',
      config: failClosed,
      error: 'CONFIG_STAT_ERROR',
    };
    return { config: failClosed, source: 'corrupt_fallback', error: 'CONFIG_STAT_ERROR' };
  }

  if (!stat.isFile() || stat.size > MAX_EXPERIMENTS_CONFIG_BYTES) {
    const errCode = !stat.isFile() ? 'CONFIG_NOT_A_FILE' : 'CONFIG_TOO_LARGE';
    const failClosed = buildFailClosedRuntimeConfig();
    cachedState = {
      filePath,
      checkedAtMs: nowMs,
      source: 'corrupt_fallback',
      config: failClosed,
      error: errCode,
    };
    return { config: failClosed, source: 'corrupt_fallback', error: errCode };
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsedJson = JSON.parse(raw);
    const validated = runtimeExperimentsConfigSchema.safeParse(parsedJson);
    if (validated.success) {
      cachedState = {
        filePath,
        checkedAtMs: nowMs,
        source: 'override',
        config: validated.data,
        error: null,
      };
      return { config: validated.data, source: 'override', error: null };
    }
    const failClosed = buildFailClosedRuntimeConfig();
    cachedState = {
      filePath,
      checkedAtMs: nowMs,
      source: 'corrupt_fallback',
      config: failClosed,
      error: 'CONFIG_SCHEMA_INVALID',
    };
    return { config: failClosed, source: 'corrupt_fallback', error: 'CONFIG_SCHEMA_INVALID' };
  } catch {
    const failClosed = buildFailClosedRuntimeConfig();
    cachedState = {
      filePath,
      checkedAtMs: nowMs,
      source: 'corrupt_fallback',
      config: failClosed,
      error: 'CONFIG_READ_OR_PARSE_ERROR',
    };
    return { config: failClosed, source: 'corrupt_fallback', error: 'CONFIG_READ_OR_PARSE_ERROR' };
  }
}

export class ConfigVersionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigVersionConflictError';
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // 仅 ESRCH 表示进程不存在；EPERM 表示进程仍存活但无权限发信号
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

/**
 * 仅针对已死亡进程（!isPidAlive）或损坏空锁的串行化清理（回应 P1-R2-03）：
 * - 绝不从仍在存活的进程手中抢夺 .reclaim 或主锁（写配置为 <2ms 纯同步操作），
 *   彻底消除存活进程暂停后恢复执行导致双持锁或误删竞争者新锁的竞态。
 */
function tryReclaimDeadLock(
  lockPath: string,
  expectedStaleToken: string | null,
  nowFn: () => number,
): boolean {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = crypto.randomBytes(8).toString('hex');
  const reclaimStart = nowFn();
  const reclaimTmp = `${reclaimPath}.tmp.${process.pid}.${reclaimToken}`;
  let guardAcquired = false;
  try {
    fs.writeFileSync(
      reclaimTmp,
      JSON.stringify({ pid: process.pid, token: reclaimToken, startedAt: reclaimStart }),
      { encoding: 'utf8', mode: 0o600 },
    );
    try {
      fs.linkSync(reclaimTmp, reclaimPath);
      guardAcquired = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        try {
          let parsed: { pid?: unknown; startedAt?: unknown } | null = null;
          let mtimeAge = Infinity;
          try {
            mtimeAge = Math.max(0, Date.now() - fs.statSync(reclaimPath).mtimeMs);
            parsed = JSON.parse(fs.readFileSync(reclaimPath, 'utf8'));
          } catch {
            parsed = null;
          }
          const alive = parsed?.pid ? isPidAlive(Number(parsed.pid)) : false;
          // 仅允许清理已死亡进程的 .reclaim，或超过 5s 的损坏文件；存活进程绝不抢占
          const canCleanReclaim = parsed ? !alive : mtimeAge > RECLAIM_LOCK_STALE_MS;
          if (canCleanReclaim) {
            fs.unlinkSync(reclaimPath);
            fs.linkSync(reclaimTmp, reclaimPath);
            guardAcquired = true;
          }
        } catch {
          return false;
        }
      }
    }
  } finally {
    try {
      if (fs.existsSync(reclaimTmp)) fs.unlinkSync(reclaimTmp);
    } catch {
      // ignore
    }
  }
  if (!guardAcquired) return false;

  try {
    if (nowFn() - reclaimStart >= RECLAIM_RELEASE_FENCE_MS) return false;
    if (!fs.existsSync(lockPath)) return true;
    let parsed: { pid?: unknown; token?: unknown } | null = null;
    let lockMtimeAge = Infinity;
    try {
      lockMtimeAge = Math.max(0, Date.now() - fs.statSync(lockPath).mtimeMs);
      parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch {
      parsed = null;
    }
    const curToken = typeof parsed?.token === 'string' ? parsed.token : null;
    if (expectedStaleToken !== null && curToken !== expectedStaleToken) {
      return false;
    }
    const alive = parsed?.pid ? isPidAlive(Number(parsed.pid)) : false;
    if (parsed && alive) return false;
    if (!parsed && lockMtimeAge < 2_000) return false;
    if (nowFn() - reclaimStart >= RECLAIM_RELEASE_FENCE_MS) return false;
    fs.unlinkSync(lockPath);
    return true;
  } catch {
    return false;
  } finally {
    if (nowFn() - reclaimStart < RECLAIM_RELEASE_FENCE_MS) {
      try {
        const cur = JSON.parse(fs.readFileSync(reclaimPath, 'utf8'));
        if (cur?.token === reclaimToken) fs.unlinkSync(reclaimPath);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 本地受控原子写入运行时实验配置：
 * - 强制要求 expectedVersion 且新版本严格递增（P1-R2-01）
 * - linkSync 原子锁：绝不从存活 PID 抢锁，仅清理已死进程遗留锁；落盘前复验 token 与时间围栏（回应 P1-R2-03）
 * - 校验序列化后字节数 <= 16KB（P0-03）
 */
export function writeRuntimeExperimentsConfig(
  input: unknown,
  options: {
    env?: Record<string, string | undefined>;
    expectedVersion: number;
    nowFn?: () => number;
  },
): RuntimeExperimentsConfig {
  if (!Number.isInteger(options?.expectedVersion) || options.expectedVersion < 1) {
    throw new ConfigVersionConflictError('必须显式传入合法的正整数 expectedVersion 乐观锁版本');
  }
  const nowFn = options.nowFn ?? (() => Date.now());
  const parsed = runtimeExperimentsConfigSchema.parse(input);
  const env = options.env ?? process.env;
  const filePath = resolveExperimentsConfigPath(env);
  const v2Path = resolveExperimentsV2ConfigPath(env);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  // 闭环 B03：与 v2 写/迁移/回滚共用跨版本全局锁；若已迁移至 v2 则禁止旧 v1 路径擅自修改回滚垫
  const globalLockPath = resolveExperimentsGlobalLockPath(env);
  const globalLock = acquireGlobalExperimentsLock(globalLockPath, nowFn);
  try {
    if (fs.existsSync(v2Path)) {
      throw new ConfigVersionConflictError(
        '磁盘已启用 experiments.v2.json，禁止旧 v1 写路径修改回滚垫 experiments.json；请改用 v2 写路径或受控回滚',
      );
    }

  const lockPath = `${filePath}.lock`;
  const lockToken = crypto.randomBytes(12).toString('hex');
  const acquiredAt = nowFn();
  const lockPayload = JSON.stringify({ pid: process.pid, token: lockToken, startedAt: acquiredAt });
  let lockAcquired = false;
  let acquiredIno: number | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const lockTmp = `${lockPath}.tmp.${process.pid}.${lockToken}.${attempt}`;
    try {
      fs.writeFileSync(lockTmp, lockPayload, { encoding: 'utf8', mode: 0o600 });
      fs.linkSync(lockTmp, lockPath);
      try {
        acquiredIno = fs.lstatSync(lockPath).ino ?? null;
      } catch {
        acquiredIno = null;
      }
      try {
        fs.unlinkSync(lockTmp);
      } catch {
        // ignore
      }
      lockAcquired = true;
      break;
    } catch (err) {
      try {
        if (fs.existsSync(lockTmp)) fs.unlinkSync(lockTmp);
      } catch {
        // ignore
      }
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      let staleToken: string | null = null;
      let canReclaim = false;
      try {
        const mtimeAge = Math.max(0, Date.now() - fs.statSync(lockPath).mtimeMs);
        let parsedLock: { pid?: unknown; token?: unknown } | null = null;
        try {
          parsedLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        } catch {
          parsedLock = null;
        }
        const alive = parsedLock?.pid ? isPidAlive(Number(parsedLock.pid)) : false;
        canReclaim = parsedLock ? !alive : mtimeAge > 2_000;
        staleToken = typeof parsedLock?.token === 'string' ? parsedLock.token : null;
      } catch {
        canReclaim = false;
      }
      if (canReclaim && tryReclaimDeadLock(lockPath, staleToken, nowFn)) {
        continue;
      }
      throw new Error('配置写锁被占用，请稍后重试');
    }
  }
  if (!lockAcquired) {
    throw new Error('无法获取配置写锁');
  }

  try {
    if (nowFn() - acquiredAt >= LOCK_RELEASE_FENCE_MS) {
      throw new Error('配置写锁租约已过期，已中止写入以防覆盖并发更新');
    }
    const curState = getRuntimeExperimentsConfig({ forceReload: true, env, nowMs: nowFn() });
    if (curState.source === 'corrupt_fallback') {
      throw new ConfigVersionConflictError(
        `当前磁盘配置处于损坏状态（${curState.error}），请先人工核查备份后再修复`,
      );
    }
    const current = curState.config;
    if (current.version !== options.expectedVersion) {
      throw new ConfigVersionConflictError(
        `版本冲突：预期 version=${options.expectedVersion}，当前磁盘 version=${current.version}`,
      );
    }
    if (parsed.version <= current.version) {
      throw new ConfigVersionConflictError(
        `版本回退/重复被拒绝：输入 version=${parsed.version} 必须严格大于当前磁盘 version=${current.version}`,
      );
    }

    const body = `${JSON.stringify(parsed, null, 2)}\n`;
    if (Buffer.byteLength(body, 'utf8') > MAX_EXPERIMENTS_CONFIG_BYTES) {
      throw new Error(`配置序列化后超过 ${MAX_EXPERIMENTS_CONFIG_BYTES} 字节上限`);
    }

    const tmpPath = `${filePath}.tmp.${process.pid}.${nowFn()}.${Math.random().toString(16).slice(2, 8)}`;
    fs.writeFileSync(tmpPath, body, { encoding: 'utf8', mode: 0o600 });

    // 临时文件落盘后、rename 前最后一次核对锁所有权与时间围栏
    const preRenameLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (preRenameLock?.token !== lockToken || nowFn() - acquiredAt >= LOCK_RELEASE_FENCE_MS) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      throw new ConfigVersionConflictError('配置写锁在提交前已失效，已中止写入');
    }

    fs.renameSync(tmpPath, filePath);

    cachedState = {
      filePath,
      checkedAtMs: nowFn(),
      source: 'override',
      config: parsed,
      error: null,
    };
    cachedV2State = null;
    return parsed;
  } finally {
    if (nowFn() - acquiredAt < LOCK_RELEASE_FENCE_MS) {
      try {
        const st = fs.lstatSync(lockPath);
        const curLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        const sameIno = acquiredIno === null || st.ino === acquiredIno;
        if (sameIno && curLock?.token === lockToken && nowFn() - acquiredAt < LOCK_RELEASE_FENCE_MS) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // ignore
      }
    }
  }
  } finally {
    releaseGlobalExperimentsLock(globalLockPath, globalLock, nowFn);
  }
}

/**
 * 读取原生 v2 运行时配置（严格区分磁盘真实来源 sourceSchemaVersion，绝不在服务端伪补 home_baseline=off）：
 * - 优先读取独立版本文件 experiments.v2.json（4 项原生 v2）；
 * - 若 experiments.v2.json 为 ENOENT，回退读取 experiments.json（3 项旧盘）并如实返回 sourceSchemaVersion='v1'（不含 home_baseline）；
 * - 若两者均 ENOENT，返回默认 3 项 v1 兼容状态（source='default', sourceSchemaVersion='v1'），确保未正式迁移 v2 前管理端不会误把未就绪盘当原生 v2；
 * - 若任一存在文件损坏/超限/无权/违反双互斥，返回 corrupt_fallback（API 返 503）。
 */
export function getRuntimeExperimentsV2Config(
  options: {
    forceReload?: boolean;
    env?: Record<string, string | undefined>;
    nowMs?: number;
  } = {},
): {
  source: ExperimentsConfigSource;
  sourceSchemaVersion: ExperimentSchemaVersion;
  rawV2: RuntimeExperimentsV2Config | null;
  rawV1: RuntimeExperimentsConfig | null;
  error: string | null;
} {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const v2Path = resolveExperimentsV2ConfigPath(env);
  const v1Path = resolveExperimentsConfigPath(env);

  if (
    !options.forceReload &&
    cachedV2State &&
    cachedV2State.v2Path === v2Path &&
    cachedV2State.v1Path === v1Path &&
    nowMs - cachedV2State.checkedAtMs < RECHECK_INTERVAL_MS
  ) {
    return {
      source: cachedV2State.source,
      sourceSchemaVersion: cachedV2State.sourceSchemaVersion,
      rawV2: cachedV2State.rawV2,
      rawV1: cachedV2State.rawV1,
      error: cachedV2State.error,
    };
  }

  let v2Stat: fs.Stats | null = null;
  let v2StatErr: NodeJS.ErrnoException | null = null;
  try {
    v2Stat = fs.statSync(v2Path);
  } catch (err) {
    v2StatErr = err as NodeJS.ErrnoException;
  }

  if (v2Stat) {
    if (!v2Stat.isFile() || v2Stat.size > MAX_EXPERIMENTS_CONFIG_BYTES) {
      const errCode = !v2Stat.isFile() ? 'CONFIG_V2_NOT_A_FILE' : 'CONFIG_V2_TOO_LARGE';
      cachedV2State = {
        v2Path,
        v1Path,
        checkedAtMs: nowMs,
        source: 'corrupt_fallback',
        sourceSchemaVersion: 'v2',
        rawV2: null,
        rawV1: null,
        error: errCode,
      };
      return {
        source: 'corrupt_fallback',
        sourceSchemaVersion: 'v2',
        rawV2: null,
        rawV1: null,
        error: errCode,
      };
    }
    try {
      const parsedJson = JSON.parse(fs.readFileSync(v2Path, 'utf8'));
      const validated = runtimeExperimentsV2ConfigSchema.safeParse(parsedJson);
      if (validated.success) {
        const v1Projection = projectV2ToV1Config(validated.data);
        cachedV2State = {
          v2Path,
          v1Path,
          checkedAtMs: nowMs,
          source: 'override',
          sourceSchemaVersion: 'v2',
          rawV2: validated.data,
          rawV1: v1Projection,
          error: null,
        };
        return {
          source: 'override',
          sourceSchemaVersion: 'v2',
          rawV2: validated.data,
          rawV1: v1Projection,
          error: null,
        };
      }
      cachedV2State = {
        v2Path,
        v1Path,
        checkedAtMs: nowMs,
        source: 'corrupt_fallback',
        sourceSchemaVersion: 'v2',
        rawV2: null,
        rawV1: null,
        error: 'CONFIG_V2_SCHEMA_INVALID',
      };
      return {
        source: 'corrupt_fallback',
        sourceSchemaVersion: 'v2',
        rawV2: null,
        rawV1: null,
        error: 'CONFIG_V2_SCHEMA_INVALID',
      };
    } catch {
      cachedV2State = {
        v2Path,
        v1Path,
        checkedAtMs: nowMs,
        source: 'corrupt_fallback',
        sourceSchemaVersion: 'v2',
        rawV2: null,
        rawV1: null,
        error: 'CONFIG_V2_READ_OR_PARSE_ERROR',
      };
      return {
        source: 'corrupt_fallback',
        sourceSchemaVersion: 'v2',
        rawV2: null,
        rawV1: null,
        error: 'CONFIG_V2_READ_OR_PARSE_ERROR',
      };
    }
  }

  if (v2StatErr && v2StatErr.code !== 'ENOENT') {
    cachedV2State = {
      v2Path,
      v1Path,
      checkedAtMs: nowMs,
      source: 'corrupt_fallback',
      sourceSchemaVersion: 'v2',
      rawV2: null,
      rawV1: null,
      error: 'CONFIG_V2_STAT_ERROR',
    };
    return {
      source: 'corrupt_fallback',
      sourceSchemaVersion: 'v2',
      rawV2: null,
      rawV1: null,
      error: 'CONFIG_V2_STAT_ERROR',
    };
  }

  // experiments.v2.json 不存在 -> 读取 3 项旧盘 experiments.json，绝不伪补 home_baseline=off
  const v1State = getRuntimeExperimentsConfig({ forceReload: true, env, nowMs });
  if (v1State.source === 'corrupt_fallback') {
    cachedV2State = {
      v2Path,
      v1Path,
      checkedAtMs: nowMs,
      source: 'corrupt_fallback',
      sourceSchemaVersion: 'v1',
      rawV2: null,
      rawV1: null,
      error: v1State.error,
    };
    return {
      source: 'corrupt_fallback',
      sourceSchemaVersion: 'v1',
      rawV2: null,
      rawV1: null,
      error: v1State.error,
    };
  }

  cachedV2State = {
    v2Path,
    v1Path,
    checkedAtMs: nowMs,
    source: v1State.source,
    sourceSchemaVersion: 'v1',
    rawV2: null,
    rawV1: v1State.config,
    error: null,
  };
  return {
    source: v1State.source,
    sourceSchemaVersion: 'v1',
    rawV2: null,
    rawV1: v1State.config,
    error: null,
  };
}

function assertC1FourConditionsClosed(v1: RuntimeExperimentsConfig): void {
  const promo = v1.experiments.ipsteady_promo;
  if (
    promo.enabled !== true ||
    promo.mode !== 'off' ||
    promo.triggerMode !== 'all' ||
    promo.control.visible !== true ||
    promo.variant.visible !== true
  ) {
    throw new ConfigVersionConflictError(
      '现有 v1 配置中 C1（ipsteady_promo）未满足 4 条件收口要求（enabled=true, mode=off, triggerMode=all, control/variant.visible=true），拒绝迁移至 v2',
    );
  }
}

function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableCanonicalJson(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableCanonicalJson(obj[k])}`).join(',')}}`;
}

function assertSameThreeV1Experiments(
  curV1: RuntimeExperimentsConfig,
  nextV2: RuntimeExperimentsV2Config,
): void {
  const keys = ['home_mobile', 'claude_desktop', 'ipsteady_promo'] as const;
  for (const key of keys) {
    const a = stableCanonicalJson(curV1.experiments[key]);
    const b = stableCanonicalJson(nextV2.experiments[key]);
    if (a !== b) {
      throw new ConfigVersionConflictError(
        `首次迁移至 v2 严禁修改既有 v1 实验基线（${key} 与当前磁盘 experiments.json 不一致）`,
      );
    }
  }
}

function writeV2AndV1PadAtomically(params: {
  v2Path: string;
  v1Path: string;
  parsed: RuntimeExperimentsV2Config;
  syncV1SafetyPad: boolean;
  nowFn: () => number;
}): void {
  const { v2Path, v1Path, parsed, syncV1SafetyPad, nowFn } = params;
  const body = `${JSON.stringify(parsed, null, 2)}\n`;
  if (Buffer.byteLength(body, 'utf8') > MAX_EXPERIMENTS_CONFIG_BYTES) {
    throw new Error(`v2 配置序列化后超过 ${MAX_EXPERIMENTS_CONFIG_BYTES} 字节上限`);
  }

  const prevV2Raw = fs.existsSync(v2Path) ? fs.readFileSync(v2Path, 'utf8') : null;
  const prevV1Raw = fs.existsSync(v1Path) ? fs.readFileSync(v1Path, 'utf8') : null;

  const nonce = `${process.pid}.${nowFn()}.${Math.random().toString(16).slice(2, 8)}`;
  const tmpV2 = `${v2Path}.tmp.${nonce}`;
  const tmpV1 = `${v1Path}.tmp.${nonce}`;

  const v1Proj = projectV2ToV1Config(parsed);
  const v1Body = `${JSON.stringify(v1Proj, null, 2)}\n`;
  if (syncV1SafetyPad && Buffer.byteLength(v1Body, 'utf8') > MAX_EXPERIMENTS_CONFIG_BYTES) {
    throw new Error(`v1 回滚垫序列化后超过 ${MAX_EXPERIMENTS_CONFIG_BYTES} 字节上限`);
  }

  let v2Renamed = false;
  try {
    fs.writeFileSync(tmpV2, body, { encoding: 'utf8', mode: 0o600 });
    if (syncV1SafetyPad) {
      fs.writeFileSync(tmpV1, v1Body, { encoding: 'utf8', mode: 0o600 });
    }
    fs.renameSync(tmpV2, v2Path);
    v2Renamed = true;

    if (syncV1SafetyPad) {
      fs.renameSync(tmpV1, v1Path);
    }

    // 写后回读一致性复验
    const readV2 = runtimeExperimentsV2ConfigSchema.parse(JSON.parse(fs.readFileSync(v2Path, 'utf8')));
    if (readV2.version !== parsed.version) {
      throw new Error('v2 写后回读版本不一致');
    }
    if (syncV1SafetyPad) {
      const readV1 = runtimeExperimentsConfigSchema.parse(JSON.parse(fs.readFileSync(v1Path, 'utf8')));
      if (readV1.version !== parsed.version) {
        throw new Error('v1 回滚垫写后回读版本不一致');
      }
    }
  } catch (err) {
    // 若第二步 rename 或回读失败，原子恢复旧盘，确保双盘一致
    if (v2Renamed) {
      try {
        if (prevV2Raw !== null) {
          const recV2 = `${v2Path}.recover.${nonce}`;
          fs.writeFileSync(recV2, prevV2Raw, { encoding: 'utf8', mode: 0o600 });
          fs.renameSync(recV2, v2Path);
        } else if (fs.existsSync(v2Path)) {
          fs.unlinkSync(v2Path);
        }
        if (syncV1SafetyPad && prevV1Raw !== null) {
          const recV1 = `${v1Path}.recover.${nonce}`;
          fs.writeFileSync(recV1, prevV1Raw, { encoding: 'utf8', mode: 0o600 });
          fs.renameSync(recV1, v1Path);
        }
      } catch {
        // best-effort recovery
      }
    }
    try {
      if (fs.existsSync(tmpV2)) fs.unlinkSync(tmpV2);
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(tmpV1)) fs.unlinkSync(tmpV1);
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * 原子写入独立版本化 v2 配置文件（experiments.v2.json），闭环 B03：
 * - 与 v1 写入/迁移/回滚共用跨版本全局锁 `.experiments.global.lock`；
 * - 强制跨文件单调版本校验（actualVersion = max(v1.version, v2.version)），绝不允许覆盖高版本 C1；
 * - 首次创建 v2 文件（磁盘尚无 experiments.v2.json）无条件强制要求显式 allowInitialMigration=true、
 *   磁盘已存在合法 v1、C1 满足全部 4 条件收口、首个 v2 的 home_baseline.mode==='off'，且既有 3 项完全一致；
 * - 同步原子维护 3 项只读回滚垫 experiments.json 并带二次 rename 失败恢复与写后回读校验。
 */
export function writeRuntimeExperimentsV2Config(
  input: unknown,
  options: {
    env?: Record<string, string | undefined>;
    expectedVersion: number;
    allowInitialMigration?: boolean;
    syncV1SafetyPad?: boolean;
    nowFn?: () => number;
  },
): RuntimeExperimentsV2Config {
  if (!Number.isInteger(options?.expectedVersion) || options.expectedVersion < 1) {
    throw new ConfigVersionConflictError('必须显式传入合法的正整数 expectedVersion 乐观锁版本');
  }
  const nowFn = options.nowFn ?? (() => Date.now());
  const parsed = runtimeExperimentsV2ConfigSchema.parse(input);
  const env = options.env ?? process.env;
  const v2Path = resolveExperimentsV2ConfigPath(env);
  const v1Path = resolveExperimentsConfigPath(env);
  const globalLockPath = resolveExperimentsGlobalLockPath(env);
  fs.mkdirSync(path.dirname(v2Path), { recursive: true });

  const lockHandle = acquireGlobalExperimentsLock(globalLockPath, nowFn);

  try {
    if (nowFn() - lockHandle.acquiredAt >= LOCK_RELEASE_FENCE_MS) {
      throw new Error('配置全局写锁租约已过期，已中止写入');
    }
    const disk = readCrossVersionMaxDiskVersion(env, nowFn());
    if (!disk.hasV2File) {
      if (options.allowInitialMigration !== true) {
        throw new ConfigVersionConflictError(
          '磁盘尚无 experiments.v2.json：首次创建必须通过显式迁移（migrateV1ToV2Config 或 allowInitialMigration=true）',
        );
      }
      if (!fs.existsSync(v1Path) || disk.curV1.source === 'corrupt_fallback') {
        throw new ConfigVersionConflictError(
          '首次迁移至 v2 要求磁盘存在合法的 experiments.json 基线文件',
        );
      }
      assertC1FourConditionsClosed(disk.curV1.config);
      if (parsed.experiments.home_baseline.mode !== 'off') {
        throw new ConfigVersionConflictError(
          '首次显式迁移至 v2 必须先保持 home_baseline.mode=off，验证迁移完成后再单独激活 L1',
        );
      }
      assertSameThreeV1Experiments(disk.curV1.config, parsed);
    }
    if (disk.version !== options.expectedVersion) {
      throw new ConfigVersionConflictError(
        `跨版本冲突：预期 version=${options.expectedVersion}，当前磁盘最大 version=${disk.version}`,
      );
    }
    if (parsed.version <= disk.version) {
      throw new ConfigVersionConflictError(
        `v2 版本回退/重复被拒绝：输入 version=${parsed.version} 必须严格大于当前磁盘最大 version=${disk.version}`,
      );
    }

    writeV2AndV1PadAtomically({
      v2Path,
      v1Path,
      parsed,
      syncV1SafetyPad: options.syncV1SafetyPad !== false,
      nowFn,
    });

    resetExperimentsStoreCache();
    return parsed;
  } finally {
    releaseGlobalExperimentsLock(globalLockPath, lockHandle, nowFn);
  }
}

/**
 * 显式受控迁移：在同一把全局锁内读取已独立收口的 3 项 v1 磁盘，生成同常驻广告基线、L1=off 的首个原生 v2 文件。
 * 若 experiments.v2.json 已存在，一律拒绝重复迁移（严禁把运行中的 L1 重置为 off）。
 */
export function migrateV1ToV2Config(options: {
  env?: Record<string, string | undefined>;
  expectedVersion: number;
  nowIso?: string;
  nowFn?: () => number;
}): RuntimeExperimentsV2Config {
  if (!Number.isInteger(options?.expectedVersion) || options.expectedVersion < 1) {
    throw new ConfigVersionConflictError('迁移必须显式传入合法的正整数 expectedVersion 乐观锁版本');
  }
  const env = options.env ?? process.env;
  const nowFn = options.nowFn ?? (() => Date.now());
  const v2Path = resolveExperimentsV2ConfigPath(env);
  const v1Path = resolveExperimentsConfigPath(env);
  const globalLockPath = resolveExperimentsGlobalLockPath(env);
  fs.mkdirSync(path.dirname(v2Path), { recursive: true });

  const lockHandle = acquireGlobalExperimentsLock(globalLockPath, nowFn);
  try {
    if (nowFn() - lockHandle.acquiredAt >= LOCK_RELEASE_FENCE_MS) {
      throw new Error('配置全局写锁租约已过期，已中止迁移');
    }
    if (fs.existsSync(v2Path)) {
      throw new ConfigVersionConflictError(
        'experiments.v2.json 已存在，禁止重复迁移（防止重置运行中的 L1 配置）',
      );
    }
    if (!fs.existsSync(v1Path)) {
      throw new ConfigVersionConflictError('当前磁盘不存在 experiments.json，无法执行 v1→v2 迁移');
    }
    const disk = readCrossVersionMaxDiskVersion(env, nowFn());
    if (disk.curV1.source === 'corrupt_fallback') {
      throw new ConfigVersionConflictError(`当前 v1 配置异常（${disk.curV1.error}），无法迁移`);
    }
    if (disk.version !== options.expectedVersion) {
      throw new ConfigVersionConflictError(
        `迁移跨版本冲突：预期 version=${options.expectedVersion}，当前磁盘 version=${disk.version}`,
      );
    }
    assertC1FourConditionsClosed(disk.curV1.config);

    const baseV2 = buildDefaultRuntimeV2Config();
    const nextV2 = runtimeExperimentsV2ConfigSchema.parse({
      version: disk.curV1.config.version + 1,
      updatedAt: options.nowIso ?? new Date(nowFn()).toISOString(),
      experiments: {
        home_mobile: structuredClone(disk.curV1.config.experiments.home_mobile),
        claude_desktop: structuredClone(disk.curV1.config.experiments.claude_desktop),
        ipsteady_promo: structuredClone(disk.curV1.config.experiments.ipsteady_promo),
        home_baseline: baseV2.experiments.home_baseline,
      },
    });

    writeV2AndV1PadAtomically({
      v2Path,
      v1Path,
      parsed: nextV2,
      syncV1SafetyPad: true,
      nowFn,
    });

    resetExperimentsStoreCache();
    return nextV2;
  } finally {
    releaseGlobalExperimentsLock(globalLockPath, lockHandle, nowFn);
  }
}

/**
 * 旧二进制回滚前受控还原流程（闭环 B03）：
 * 强制持跨版本全局锁 + 校验 expectedVersion -> 备份 v2 -> 还原并校验同广告基线 3 项 v1 文件 -> 移除 v2 -> 复验旧 v1 读取器 200。
 */
export function rollbackV2ToV1Config(options: {
  env?: Record<string, string | undefined>;
  expectedVersion: number;
  nowMs?: number;
  nowFn?: () => number;
}): {
  backupPath: string | null;
  restoredV1: RuntimeExperimentsConfig;
  interruptedHomeBaselineRunId: string | null;
} {
  if (!Number.isInteger(options?.expectedVersion) || options.expectedVersion < 1) {
    throw new ConfigVersionConflictError('回滚必须显式传入合法正整数 expectedVersion 乐观锁版本');
  }
  const env = options.env ?? process.env;
  const nowFn = options.nowFn ?? (() => options.nowMs ?? Date.now());
  const nowMs = nowFn();
  const v2Path = resolveExperimentsV2ConfigPath(env);
  const v1Path = resolveExperimentsConfigPath(env);
  const globalLockPath = resolveExperimentsGlobalLockPath(env);

  const lockHandle = acquireGlobalExperimentsLock(globalLockPath, nowFn);
  try {
    const disk = readCrossVersionMaxDiskVersion(env, nowMs);
    if (disk.version !== options.expectedVersion) {
      throw new ConfigVersionConflictError(
        `回滚版本冲突：预期 version=${options.expectedVersion}，当前磁盘最大 version=${disk.version}`,
      );
    }

    let backupPath: string | null = null;
    let interruptedRunId: string | null = null;
    let targetV1: RuntimeExperimentsConfig;

    if (disk.curV2.rawV2) {
      if (disk.curV2.rawV2.experiments.home_baseline.mode !== 'off') {
        interruptedRunId = disk.curV2.rawV2.experiments.home_baseline.runId || 'active';
      }
      targetV1 = projectV2ToV1Config(disk.curV2.rawV2);
      backupPath = `${v2Path}.rollback-backup.${nowMs}.json`;
      fs.copyFileSync(v2Path, backupPath);
    } else {
      targetV1 = disk.curV1.config;
    }

    const validatedV1 = runtimeExperimentsConfigSchema.parse(targetV1);
    const v1Body = `${JSON.stringify(validatedV1, null, 2)}\n`;
    const v1Tmp = `${v1Path}.rollback.${process.pid}.${nowMs}`;
    fs.mkdirSync(path.dirname(v1Path), { recursive: true });
    fs.writeFileSync(v1Tmp, v1Body, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(v1Tmp, v1Path);

    if (fs.existsSync(v2Path)) {
      fs.unlinkSync(v2Path);
    }
    // 闭环 Codex P0-8：回滚旧盘时在同把全局锁内原子关闭 v3 文件，严禁陈旧 v3 配置在回滚后复活
    const v3Path = resolvePromoAbV3ConfigPath(env);
    if (fs.existsSync(v3Path)) {
      try {
        const rawV3 = JSON.parse(fs.readFileSync(v3Path, 'utf8')) as { version?: unknown } | null;
        const curV3Ver =
          rawV3 && typeof rawV3.version === 'number' && Number.isInteger(rawV3.version) && rawV3.version >= 1
            ? rawV3.version
            : 1;
        const disabledV3 = {
          schemaVersion: 'promo-ab-v3',
          version: curV3Ver + 1,
          updatedAt: new Date(nowMs).toISOString(),
          enabled: false,
          baseV2Version: null,
          active: null,
        };
        const v3Tmp = `${v3Path}.rollback.${process.pid}.${nowMs}`;
        fs.writeFileSync(v3Tmp, `${JSON.stringify(disabledV3, null, 2)}\n`, {
          encoding: 'utf8',
          mode: 0o600,
        });
        fs.renameSync(v3Tmp, v3Path);
      } catch {
        // 若原 v3 文件已损坏无法解析，直接移走备份确保 fail-closed 且不复活
        try {
          fs.renameSync(v3Path, `${v3Path}.disabled.${nowMs}.bak`);
        } catch {
          // ignore
        }
      }
    }
    resetExperimentsStoreCache();

    const verified = getRuntimeExperimentsConfig({ forceReload: true, env, nowMs });
    if (verified.source === 'corrupt_fallback') {
      throw new Error(`回滚后复验旧 3 项读取器失败：${verified.error}`);
    }
    return {
      backupPath,
      restoredV1: verified.config,
      interruptedHomeBaselineRunId: interruptedRunId,
    };
  } finally {
    releaseGlobalExperimentsLock(globalLockPath, lockHandle, nowFn);
  }
}
