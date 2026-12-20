import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDefaultRuntimeConfig,
  MAX_EXPERIMENTS_CONFIG_BYTES,
  runtimeExperimentsConfigSchema,
  type RuntimeExperimentsConfig,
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

let cachedState: CachedState | null = null;

export function resolveExperimentsConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const cacheDir = env.IPQC_CACHE_DIR?.trim() || path.join(process.cwd(), '.cache');
  return path.join(cacheDir, 'experiments.json');
}

export function resetExperimentsStoreCache(): void {
  cachedState = null;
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
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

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
}
