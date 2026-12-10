/**
 * 独立引擎弹性保障基础设施：
 * 1. 每日全局新查询预算追踪（DailyBudgetTracker，仅计真实对外新请求，缓存命中不消耗）
 * 2. 单源熔断器（CircuitBreaker：连续失败或 429 自动开启冷却，期满半开试探恢复）
 * 3. 在途并发请求合并（coalesceInFlight）
 * 4. 受总超时与响应体大小上限保护的 HTTP 读取器（覆盖整个 fetch + body 读取过程）
 */

export const UTC_MINUS_7_OFFSET_MS = -7 * 60 * 60 * 1000;

/**
 * 按固定偏移 UTC-07:00（proxycheck.io 美国山区时间 12:00 AM 重置）计算当日日期键（YYYY-MM-DD）。
 */
export function getQuotaDayUtcMinus7(nowMs = Date.now()): string {
  return new Date(nowMs + UTC_MINUS_7_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 按固定偏移 UTC-07:00 计算当前小时键（YYYY-MM-DDTHH），用于 shadow 模式按小时峰值统计。
 */
export function getQuotaHourUtcMinus7(nowMs = Date.now()): string {
  return new Date(nowMs + UTC_MINUS_7_OFFSET_MS).toISOString().slice(0, 13);
}

export function summarizeHourlyDemand(hourlyDemand: Record<string, number>): {
  peakHourlyDemand: number;
  peakHour: string | null;
} {
  let peakHourlyDemand = 0;
  let peakHour: string | null = null;
  for (const [hour, rawCount] of Object.entries(hourlyDemand)) {
    const count = Number(rawCount);
    if (!Number.isFinite(count) || count <= 0) continue;
    if (count > peakHourlyDemand || (count === peakHourlyDemand && peakHour !== null && hour < peakHour)) {
      peakHourlyDemand = count;
      peakHour = hour;
    }
  }
  return { peakHourlyDemand, peakHour };
}

export interface BudgetSnapshot {
  day: string;
  used: number;
  limit: number;
  remaining: number;
}

export class DailyBudgetTracker {
  private readonly days = new Map<string, string>();
  private readonly counts = new Map<string, number>();

  constructor(
    private readonly limits: Record<string, number>,
    private readonly dayResolvers: Record<string, (nowMs: number) => string> = {},
  ) {}

  private resolveDay(source: string, nowMs: number): string {
    const resolver = this.dayResolvers[source];
    return resolver ? resolver(nowMs) : new Date(nowMs).toISOString().slice(0, 10);
  }

  private rollDayIfNeeded(source: string, nowMs = Date.now()): string {
    const today = this.resolveDay(source, nowMs);
    if (this.days.get(source) !== today) {
      this.days.set(source, today);
      this.counts.set(source, 0);
    }
    return today;
  }

  public tryConsume(source: string, nowMs = Date.now()): boolean {
    this.rollDayIfNeeded(source, nowMs);
    const limit = this.limits[source] ?? 1000;
    const used = this.counts.get(source) ?? 0;
    if (used >= limit) return false;
    this.counts.set(source, used + 1);
    return true;
  }

  public hasBudget(source: string, nowMs = Date.now()): boolean {
    this.rollDayIfNeeded(source, nowMs);
    const limit = this.limits[source] ?? 1000;
    const used = this.counts.get(source) ?? 0;
    return used < limit;
  }

  public syncExternalUsage(source: string, day: string, used: number): void {
    this.days.set(source, day);
    this.counts.set(source, Math.max(0, Math.floor(used)));
  }

  public getSnapshot(nowMs = Date.now()): Record<string, BudgetSnapshot> {
    const out: Record<string, BudgetSnapshot> = {};
    for (const [source, limit] of Object.entries(this.limits)) {
      const day = this.rollDayIfNeeded(source, nowMs);
      const used = this.counts.get(source) ?? 0;
      out[source] = {
        day,
        used,
        limit,
        remaining: Math.max(0, limit - used),
      };
    }
    return out;
  }

  public resetForTest(): void {
    this.counts.clear();
    this.days.clear();
  }
}

interface BreakerEntry {
  consecutiveFailures: number;
  openUntil: number;
  halfOpenInFlight: boolean;
}

export class CircuitBreaker {
  private readonly entries = new Map<string, BreakerEntry>();

  constructor(
    private readonly failureThreshold = 3,
    private readonly defaultCooldownMs = 60_000,
  ) {}

  public canRequest(source: string, nowMs = Date.now()): boolean {
    const entry = this.entries.get(source);
    if (!entry) return true;
    if (entry.openUntil === 0) return true;
    if (nowMs < entry.openUntil) return false;
    // 冷却期满进入半开：仅放行 1 个试探请求
    if (entry.halfOpenInFlight) return false;
    entry.halfOpenInFlight = true;
    return true;
  }

  public recordSuccess(source: string): void {
    this.entries.delete(source);
  }

  public recordFailure(
    source: string,
    options: { immediateOpen?: boolean; cooldownMs?: number; nowMs?: number } = {},
  ): void {
    const nowMs = options.nowMs ?? Date.now();
    const prev = this.entries.get(source) ?? {
      consecutiveFailures: 0,
      openUntil: 0,
      halfOpenInFlight: false,
    };
    prev.halfOpenInFlight = false;
    prev.consecutiveFailures += 1;

    if (options.immediateOpen || prev.consecutiveFailures >= this.failureThreshold) {
      const cooldown = Math.max(
        5_000,
        Math.min(300_000, options.cooldownMs ?? this.defaultCooldownMs),
      );
      prev.openUntil = nowMs + cooldown;
    }
    this.entries.set(source, prev);
  }

  public getState(source: string, nowMs = Date.now()): 'closed' | 'open' | 'half-open' {
    const entry = this.entries.get(source);
    if (!entry || entry.openUntil === 0) return 'closed';
    if (nowMs < entry.openUntil) return 'open';
    return 'half-open';
  }

  public resetForTest(): void {
    this.entries.clear();
  }
}

export class InFlightCoalescer {
  private readonly pending = new Map<string, Promise<unknown>>();

  public get<T>(key: string): Promise<T> | undefined {
    return this.pending.get(key) as Promise<T> | undefined;
  }

  public run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key) as Promise<T> | undefined;
    if (existing) return existing;

    let promise: Promise<T> | null = null;
    promise = Promise.resolve()
      .then(() => task())
      .finally(() => {
        if (promise && this.pending.get(key) === promise) {
          this.pending.delete(key);
        }
      });
    this.pending.set(key, promise);
    return promise;
  }

  public size(): number {
    return this.pending.size;
  }
}

export class RegistrySemaphore {
  private readonly activeCounts = new Map<string, number>();

  constructor(private readonly maxPerKey = 3) {}

  public async withSlot<T>(key: string, task: () => Promise<T>, deadlineMs?: number): Promise<T> {
    while ((this.activeCounts.get(key) ?? 0) >= this.maxPerKey) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
        const err = new Error('RDAP semaphore wait timeout');
        err.name = 'AbortError';
        throw err;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    this.activeCounts.set(key, (this.activeCounts.get(key) ?? 0) + 1);
    try {
      return await task();
    } finally {
      const next = Math.max(0, (this.activeCounts.get(key) ?? 1) - 1);
      if (next === 0) this.activeCounts.delete(key);
      else this.activeCounts.set(key, next);
    }
  }
}

export interface BoundedReadResult {
  text: string;
  byteLength: number;
}

/**
 * 在单一共享 AbortSignal/超时保护下读取 Response 文本，严格强制 maxBytes 上限。
 * 既支持真实 Node ReadableStream 流式逐块累计字节中止，也兼容测试 mock Response。
 */
export async function readResponseTextBounded(
  response: Response,
  maxBytes: number,
  controller: AbortController,
): Promise<BoundedReadResult> {
  const rawContentLen = response.headers?.get?.('content-length');
  if (rawContentLen) {
    const declared = Number(rawContentLen);
    if (Number.isFinite(declared) && declared > maxBytes) {
      controller.abort();
      throw new Error(`Response Content-Length ${declared} exceeds ${maxBytes} bytes`);
    }
  }

  const abortPromise = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    controller.signal.addEventListener(
      'abort',
      () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      },
      { once: true },
    );
  });

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const readResult = await Promise.race([reader.read(), abortPromise]);
        if (readResult.done) break;
        const chunk = readResult.value;
        if (chunk && chunk.byteLength > 0) {
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) {
            void reader.cancel().catch(() => {});
            controller.abort();
            throw new Error(`Response body exceeds ${maxBytes} bytes limit`);
          }
          chunks.push(chunk);
        }
      }
      const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      return { text: merged.toString('utf8'), byteLength: totalBytes };
    } catch (err) {
      void reader.cancel().catch(() => {});
      throw err;
    }
  }

  const text = await Promise.race([response.text(), abortPromise]);
  const byteLength = Buffer.byteLength(text, 'utf8');
  if (byteLength > maxBytes) {
    controller.abort();
    throw new Error(`Response text exceeds ${maxBytes} bytes limit`);
  }
  return { text, byteLength };
}

export function parseRetryAfterSeconds(
  rawHeader: string | null | undefined,
  minSec = 60,
  maxSec = 300,
  fallbackSec = 120,
): number {
  if (!rawHeader || !rawHeader.trim()) return fallbackSec;
  const trimmed = rawHeader.trim();
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed);
    if (Number.isFinite(sec)) {
      return Math.max(minSec, Math.min(maxSec, sec));
    }
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    const deltaSec = Math.ceil((targetMs - Date.now()) / 1000);
    return Math.max(minSec, Math.min(maxSec, deltaSec));
  }
  return fallbackSec;
}
