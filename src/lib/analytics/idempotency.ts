/**
 * 服务端跨重启/崩溃安全短期单事件幂等记账（闭环关口 B B05）：
 * - 共享保留期 DEDUPE_TTL_MS = 10 分钟（严格大于客户端 5 分钟最大重试窗）；
 * - 崩溃安全原子发布：
 *   1. 发送上游前，先将完整 JSON 写入临时文件，再通过 POSIX 原子硬链 `fs.linkSync(tmp, filePath)` 发布占位，
 *      确保磁盘永不出现空白或半写入文件；
 *   2. 占位的禁止重发期（expiresAtMs）直接覆盖完整 10 分钟窗口（而非 15 秒！）：
 *      - 若原进程在“上游已写入、本机确认尚未落盘”期间崩溃，10 分钟内任何重试（包括第 16 秒）都会读到未过期
 *        in_flight / unknown_upstream 或异常占位，一律返回 uncertain，绝不再次转发上游制造双写！
 *   3. 所有权令牌（ownerToken）校验 + 最终落盘校验：
 *      - 仅当当前持有者仍是 ownerToken 且最终 confirmed 记录原子写盘成功后，才返回 confirmed；
 *      - 写盘失败、读盘损坏或所有权变化时一律 fail-closed 返回 uncertain；
 *   4. 仅当记录严格过期（nowMs >= expiresAtMs）后，惰性清扫或替换才允许移除旧文件；
 * - dedupe_key 经 SHA-256 单向哈希用作文件名，原始键绝不写入 Umami 或长期日志。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEDUPE_TTL_MS = 10 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60_000;

export type IdempotentRelayResult =
  | { status: 'confirmed'; ok: true; confirmed: true; deduplicated: boolean; cache?: string }
  | { status: 'uncertain'; ok: false; confirmed: false; uncertain: true; deduplicated: boolean };

interface StoredDiskRecord {
  kind: 'in_flight' | 'confirmed' | 'unknown_upstream';
  ownerToken: string;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
  cache?: string;
}

const inFlightMap = new Map<string, Promise<IdempotentRelayResult>>();
let lastSweepAtMs = 0;

export function resolveIdempotencyDir(env: Record<string, string | undefined> = process.env): string {
  const explicit = env.IPQC_IDEMPOTENCY_DIR?.trim();
  if (explicit) return explicit;
  const cacheDir = env.IPQC_CACHE_DIR?.trim();
  if (cacheDir) return path.join(cacheDir, 'retention-idempotency');
  return path.join(os.tmpdir(), 'ipqc-retention-idempotency');
}

function keyFilePath(dir: string, dedupeKey: string): string {
  const hash = crypto.createHash('sha256').update(dedupeKey).digest('hex');
  return path.join(dir, `${hash}.json`);
}

function readDiskRecord(filePath: string): { exists: boolean; record: StoredDiskRecord | null } {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return { exists: false, record: null };
    return { exists: true, record: null };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDiskRecord>;
    if (
      (parsed.kind === 'in_flight' ||
        parsed.kind === 'confirmed' ||
        parsed.kind === 'unknown_upstream') &&
      typeof parsed.expiresAtMs === 'number' &&
      Number.isFinite(parsed.expiresAtMs) &&
      typeof parsed.ownerToken === 'string' &&
      parsed.ownerToken.length > 0
    ) {
      return {
        exists: true,
        record: {
          kind: parsed.kind,
          ownerToken: parsed.ownerToken,
          createdAtMs: typeof parsed.createdAtMs === 'number' ? parsed.createdAtMs : 0,
          expiresAtMs: parsed.expiresAtMs,
          updatedAtMs: typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : 0,
          ...(typeof parsed.cache === 'string' && parsed.cache.length > 0 ? { cache: parsed.cache } : {}),
        },
      };
    }
    return { exists: true, record: null };
  } catch {
    return { exists: true, record: null };
  }
}

function atomicPublishNewClaim(filePath: string, claim: StoredDiskRecord): boolean {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.claim.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(claim), { encoding: 'utf8', mode: 0o600 });
    fs.linkSync(tmp, filePath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') return false;
    throw err;
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
  }
}

function atomicReplaceOwnedRecord(filePath: string, ownerToken: string, record: StoredDiskRecord): boolean {
  const current = readDiskRecord(filePath);
  if (!current.exists || !current.record || current.record.ownerToken !== ownerToken) {
    return false;
  }
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.upd.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
    const verify = readDiskRecord(filePath);
    return (
      verify.exists &&
      verify.record !== null &&
      verify.record.ownerToken === ownerToken &&
      verify.record.kind === record.kind
    );
  } catch {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    return false;
  }
}

function tryAcquireDiskClaim(
  filePath: string,
  nowMs: number,
  ownerToken: string,
): { acquired: boolean; existing: StoredDiskRecord | null; corruptExisting: boolean } {
  const claim: StoredDiskRecord = {
    kind: 'in_flight',
    ownerToken,
    createdAtMs: nowMs,
    // 闭环 B05：发送前占位即覆盖完整 10 分钟禁重发窗，进程崩溃后第 16 秒绝不可抢占重发上游！
    expiresAtMs: nowMs + DEDUPE_TTL_MS,
    updatedAtMs: nowMs,
  };

  if (atomicPublishNewClaim(filePath, claim)) {
    return { acquired: true, existing: null, corruptExisting: false };
  }

  const read = readDiskRecord(filePath);
  if (!read.exists) {
    // 刚被其他进程清理过期项，重试一次原子发布
    if (atomicPublishNewClaim(filePath, claim)) {
      return { acquired: true, existing: null, corruptExisting: false };
    }
    const reread = readDiskRecord(filePath);
    return { acquired: false, existing: reread.record, corruptExisting: reread.exists && !reread.record };
  }

  // 文件存在但无法解析（损坏/异常）：fail-closed 绝不删除重发上游！
  if (!read.record) {
    return { acquired: false, existing: null, corruptExisting: true };
  }

  // 仅当记录严格过期（满完整 10m 窗：nowMs >= expiresAtMs）才允许安全移除并重新占位
  if (nowMs >= read.record.expiresAtMs) {
    // 校验原记录代次未变化后才移除（防竞争删掉刚被他人写入的新记录）
    const check = readDiskRecord(filePath);
    if (check.record && check.record.ownerToken === read.record.ownerToken && nowMs >= check.record.expiresAtMs) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // another process may have removed or replaced it
      }
      if (atomicPublishNewClaim(filePath, claim)) {
        return { acquired: true, existing: null, corruptExisting: false };
      }
    }
    const reread = readDiskRecord(filePath);
    return { acquired: false, existing: reread.record, corruptExisting: reread.exists && !reread.record };
  }

  return { acquired: false, existing: read.record, corruptExisting: false };
}

function sweepExpiredDiskRecords(dir: string, nowMs: number): void {
  if (nowMs - lastSweepAtMs < SWEEP_INTERVAL_MS) return;
  lastSweepAtMs = nowMs;
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) return;
    const files = fs.readdirSync(/*turbopackIgnore: true*/ dir);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const full = path.join(/*turbopackIgnore: true*/ dir, file);
      const read = readDiskRecord(full);
      if (read.record && nowMs >= read.record.expiresAtMs) {
        try {
          fs.unlinkSync(/*turbopackIgnore: true*/ full);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore sweep errors
  }
}

export function resetAnalyticsIdempotencyStoreForTests(dir?: string): void {
  inFlightMap.clear();
  lastSweepAtMs = 0;
  const targetDir = dir ?? resolveIdempotencyDir();
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ targetDir)) {
      for (const file of fs.readdirSync(/*turbopackIgnore: true*/ targetDir)) {
        if (file.endsWith('.json') || file.includes('.claim.') || file.includes('.upd.')) {
          try {
            fs.unlinkSync(/*turbopackIgnore: true*/ path.join(targetDir, file));
          } catch {
            // ignore
          }
        }
      }
    }
  } catch {
    // ignore
  }
}

export function getAnalyticsIdempotencySizeForTests(dir?: string, nowMs: number = Date.now()): number {
  const targetDir = dir ?? resolveIdempotencyDir();
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ targetDir)) return 0;
    let count = 0;
    for (const file of fs.readdirSync(/*turbopackIgnore: true*/ targetDir)) {
      if (!file.endsWith('.json')) continue;
      const read = readDiskRecord(/*turbopackIgnore: true*/ path.join(targetDir, file));
      if (read.record && read.record.expiresAtMs > nowMs) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

export async function executeIdempotentRelay(
  dedupeKey: string,
  relayFn: () => Promise<{ confirmed: boolean; cache?: string }>,
  nowMs: number = Date.now(),
  options?: { dir?: string },
): Promise<IdempotentRelayResult> {
  const dir = options?.dir ?? resolveIdempotencyDir();
  const filePath = keyFilePath(dir, dedupeKey);
  sweepExpiredDiskRecords(dir, nowMs);

  // 同进程并发共享 Promise
  const running = inFlightMap.get(filePath);
  if (running) {
    const res = await running;
    return { ...res, deduplicated: true };
  }

  const ownerToken = crypto.randomBytes(12).toString('hex');
  let claim: { acquired: boolean; existing: StoredDiskRecord | null; corruptExisting: boolean };
  try {
    claim = tryAcquireDiskClaim(filePath, nowMs, ownerToken);
  } catch {
    // 持久化存储不可写时 fail-closed：拒绝在无幂等保障下转发上游
    return {
      status: 'uncertain',
      ok: false,
      confirmed: false,
      uncertain: true,
      deduplicated: false,
    };
  }

  if (!claim.acquired) {
    const existing = claim.existing;
    if (!claim.corruptExisting && existing && existing.kind === 'confirmed' && nowMs < existing.expiresAtMs) {
      return {
        status: 'confirmed',
        ok: true,
        confirmed: true,
        deduplicated: true,
        ...(existing.cache ? { cache: existing.cache } : {}),
      };
    }
    // 未过期 in_flight（含崩溃遗留）/ unknown_upstream / 损坏文件：完整 10 分钟内严禁再次转发上游！
    return {
      status: 'uncertain',
      ok: false,
      confirmed: false,
      uncertain: true,
      deduplicated: true,
    };
  }

  const promise = (async (): Promise<IdempotentRelayResult> => {
    try {
      const outcome = await relayFn();
      const doneAt = Math.max(nowMs, Date.now());
      if (outcome.confirmed) {
        const persisted = atomicReplaceOwnedRecord(filePath, ownerToken, {
          kind: 'confirmed',
          ownerToken,
          createdAtMs: nowMs,
          expiresAtMs: doneAt + DEDUPE_TTL_MS,
          updatedAtMs: doneAt,
          ...(outcome.cache ? { cache: outcome.cache } : {}),
        });
        // 闭环 B05：若最终确认落盘失败或所有权已变，fail-closed 返回 uncertain 而非 confirmed
        if (!persisted) {
          return {
            status: 'uncertain',
            ok: false,
            confirmed: false,
            uncertain: true,
            deduplicated: false,
          };
        }
        return {
          status: 'confirmed',
          ok: true,
          confirmed: true,
          deduplicated: false,
          ...(outcome.cache ? { cache: outcome.cache } : {}),
        };
      }
      atomicReplaceOwnedRecord(filePath, ownerToken, {
        kind: 'unknown_upstream',
        ownerToken,
        createdAtMs: nowMs,
        expiresAtMs: doneAt + DEDUPE_TTL_MS,
        updatedAtMs: doneAt,
      });
      return {
        status: 'uncertain',
        ok: false,
        confirmed: false,
        uncertain: true,
        deduplicated: false,
      };
    } catch {
      const doneAt = Math.max(nowMs, Date.now());
      atomicReplaceOwnedRecord(filePath, ownerToken, {
        kind: 'unknown_upstream',
        ownerToken,
        createdAtMs: nowMs,
        expiresAtMs: doneAt + DEDUPE_TTL_MS,
        updatedAtMs: doneAt,
      });
      return {
        status: 'uncertain',
        ok: false,
        confirmed: false,
        uncertain: true,
        deduplicated: false,
      };
    } finally {
      inFlightMap.delete(filePath);
    }
  })();

  inFlightMap.set(filePath, promise);
  return promise;
}
