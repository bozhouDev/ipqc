/**
 * 独立引擎 Postgres 17 持久化存储与内存 LRU / 本地文件降级层（仅操作 ipqc_engine 独立库）。
 *
 * 四张表严格隔离：
 * 1. rdap_subnet_lookup：按 IPv4 /24 或 IPv6 /48 缓存子网命中的最具体 RDAP handle（正常 14 天，429 短缓存 60~300s）
 * 2. rdap_objects：按 handle 缓存脱敏后的 RDAP 组织级对象（30 天，绝不存个人实体/联系方式/remarks 原文）
 * 3. intel_cache：按 source + scope + canonicalTarget 独立缓存外部情报（单 IP 风险必须精确到 /32 或 /128，严禁截断为 /64）
 * 4. engine_daily_quota：按上游额度日（proxycheck 为 UTC-07:00）持久化跨实例原子额度计数与 shadow 统计
 */

import fs from 'node:fs';
import path from 'node:path';
import postgres, { type Sql } from 'postgres';
import type {
  RegistryCuratedMatch,
  RegistryDirectRegistrant,
  RegistryId,
  RegistryKeywordTags,
  RegistryLookupStatus,
} from './types';

export interface RdapSubnetLookupRow {
  subnet_key: string;
  handle: string | null;
  status: RegistryLookupStatus;
  reason: string | null;
  registry: RegistryId;
  queried_at: string;
  expires_at: string;
}

export interface RdapObjectRow {
  handle: string;
  registry: RegistryId;
  start_addr: string | null;
  end_addr: string | null;
  name: string | null;
  raw_type: string | null;
  rdap_status: string[];
  direct_registrant: RegistryDirectRegistrant | null;
  curated_match: RegistryCuratedMatch | null;
  keyword_tags: RegistryKeywordTags;
  rwhois_hint: boolean;
  fetched_at: string;
  expires_at: string;
}

export type IntelScope = 'ip' | 'network' | 'asn';

export interface IntelCacheRow<T = unknown> {
  cache_key: string;
  source: string;
  scope: IntelScope;
  payload: T;
  observed_at: string;
  expires_at: string;
}

export interface EngineDailyQuotaRow {
  source: string;
  quotaDay: string;
  usedCount: number;
  shadowDemandCount: number;
  shadowSkippedOwnList: number;
  shadowSkippedQuota: number;
  hourlyDemand: Record<string, number>;
  updatedAt: string;
}

export interface QuotaMetricDelta {
  shadowDemand?: number;
  hourKey?: string;
  skippedOwnList?: number;
  skippedQuota?: number;
}

/**
 * 严格构造 intel_cache 主键，强制校验 IP 作用域不得使用 CIDR 前缀（禁止 IPv6 /64 风险串号）。
 */
export function buildIntelCacheKey(
  source: string,
  scope: IntelScope,
  canonicalTarget: string,
): string {
  const cleanSource = source.trim().toLowerCase();
  const cleanTarget = canonicalTarget.trim().toLowerCase();
  if (!cleanSource || !cleanTarget) {
    throw new Error('Invalid intel_cache source or canonicalTarget');
  }
  if (scope === 'ip' && cleanTarget.includes('/')) {
    throw new Error(`IP scope intel_cache key must be exact /32 or /128, got CIDR: ${cleanTarget}`);
  }
  return `${cleanSource}:${scope}:${cleanTarget}`;
}

interface MemEntry<T> {
  value: T;
  expiresAtMs: number;
}

const MAX_MEM_ENTRIES = 5000;
const PG_RETRY_COOLDOWN_MS = 15_000;
const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const CLEANUP_BATCH_LIMIT = 500;

export class EngineStorage {
  private sql: Sql | null = null;
  private pgReady = false;
  private pgInitPromise: Promise<void> | null = null;
  private pgRetryAfter = 0;

  private readonly subnetMem = new Map<string, MemEntry<RdapSubnetLookupRow>>();
  private readonly objectMem = new Map<string, MemEntry<RdapObjectRow>>();
  private readonly intelMem = new Map<string, MemEntry<IntelCacheRow>>();
  private readonly quotaMem = new Map<string, EngineDailyQuotaRow>();
  private quotaFileLoaded = false;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly databaseUrl: string = '',
    private readonly quotaStateFile: string = '',
  ) {}

  public isPostgresConnected(): boolean {
    return this.pgReady && this.sql !== null;
  }

  public getQuotaPersistenceMode(): 'postgres' | 'file' | 'memory' {
    if (this.isPostgresConnected()) return 'postgres';
    if (this.quotaStateFile.trim()) return 'file';
    return 'memory';
  }

  public startCleanupSchedule(): void {
    if (this.cleanupTimer || !this.databaseUrl) return;
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredBatch().catch(() => {});
    }, CLEANUP_INTERVAL_MS);
    if (typeof this.cleanupTimer === 'object' && 'unref' in this.cleanupTimer) {
      this.cleanupTimer.unref();
    }
  }

  public async close(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.sql) {
      const client = this.sql;
      this.sql = null;
      this.pgReady = false;
      this.pgInitPromise = null;
      await client.end({ timeout: 2 }).catch(() => {});
    }
  }

  public async ensurePostgres(): Promise<Sql | null> {
    const url = this.databaseUrl.trim();
    if (!url) return null;
    if (this.pgReady && this.sql) return this.sql;
    if (Date.now() < this.pgRetryAfter) return null;

    if (!this.pgInitPromise) {
      const initTask = (async () => {
        let client: Sql | null = null;
        try {
          client = postgres(url, {
            max: 5,
            idle_timeout: 20,
            connect_timeout: 5,
          });
          await client`
            CREATE TABLE IF NOT EXISTS rdap_subnet_lookup (
              subnet_key TEXT PRIMARY KEY,
              handle TEXT,
              status TEXT NOT NULL,
              reason TEXT,
              registry TEXT NOT NULL,
              queried_at TIMESTAMPTZ NOT NULL,
              expires_at TIMESTAMPTZ NOT NULL
            )
          `;
          await client`
            CREATE INDEX IF NOT EXISTS idx_rdap_subnet_expires
            ON rdap_subnet_lookup (expires_at)
          `;
          await client`
            CREATE TABLE IF NOT EXISTS rdap_objects (
              handle TEXT PRIMARY KEY,
              registry TEXT NOT NULL,
              start_addr TEXT,
              end_addr TEXT,
              name TEXT,
              raw_type TEXT,
              rdap_status JSONB NOT NULL DEFAULT '[]'::jsonb,
              direct_registrant JSONB,
              curated_match JSONB,
              keyword_tags JSONB NOT NULL DEFAULT '{"hosting":[],"access":[],"static":[]}'::jsonb,
              rwhois_hint BOOLEAN NOT NULL DEFAULT FALSE,
              fetched_at TIMESTAMPTZ NOT NULL,
              expires_at TIMESTAMPTZ NOT NULL
            )
          `;
          await client`
            CREATE INDEX IF NOT EXISTS idx_rdap_objects_expires
            ON rdap_objects (expires_at)
          `;
          await client`
            CREATE TABLE IF NOT EXISTS intel_cache (
              cache_key TEXT PRIMARY KEY,
              source TEXT NOT NULL,
              scope TEXT NOT NULL,
              payload JSONB NOT NULL,
              observed_at TIMESTAMPTZ NOT NULL,
              expires_at TIMESTAMPTZ NOT NULL
            )
          `;
          await client`
            CREATE INDEX IF NOT EXISTS idx_intel_cache_expires
            ON intel_cache (expires_at)
          `;
          await client`
            CREATE TABLE IF NOT EXISTS engine_daily_quota (
              source TEXT NOT NULL,
              quota_day TEXT NOT NULL,
              used_count INTEGER NOT NULL DEFAULT 0,
              shadow_demand_count INTEGER NOT NULL DEFAULT 0,
              shadow_skipped_own_list INTEGER NOT NULL DEFAULT 0,
              shadow_skipped_quota INTEGER NOT NULL DEFAULT 0,
              hourly_demand JSONB NOT NULL DEFAULT '{}'::jsonb,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              PRIMARY KEY (source, quota_day)
            )
          `;

          this.sql = client;
          this.pgReady = true;
          this.pgRetryAfter = 0;
        } catch (err) {
          console.warn(
            '[ipqc-engine/db] Postgres 暂不可用，降级内存 LRU 缓存:',
            err instanceof Error ? err.message : String(err),
          );
          if (client) {
            void client.end({ timeout: 1 }).catch(() => {});
          }
          this.sql = null;
          this.pgReady = false;
          this.pgRetryAfter = Date.now() + PG_RETRY_COOLDOWN_MS;
        }
      })();
      this.pgInitPromise = initTask;
      try {
        await initTask;
      } finally {
        if (!this.pgReady && this.pgInitPromise === initTask) {
          this.pgInitPromise = null;
        }
      }
      return this.sql;
    }

    await this.pgInitPromise;
    return this.sql;
  }

  public async cleanupExpiredBatch(limit = CLEANUP_BATCH_LIMIT): Promise<number> {
    const now = Date.now();
    let removedMem = 0;
    for (const map of [this.subnetMem, this.objectMem, this.intelMem] as Array<Map<string, MemEntry<unknown>>>) {
      for (const [k, v] of map.entries()) {
        if (v.expiresAtMs <= now) {
          map.delete(k);
          removedMem += 1;
        }
      }
    }

    const sql = await this.ensurePostgres();
    if (!sql) return removedMem;

    let removedPg = 0;
    try {
      const r1 = await sql`
        DELETE FROM rdap_subnet_lookup
        WHERE subnet_key IN (
          SELECT subnet_key FROM rdap_subnet_lookup WHERE expires_at <= NOW() LIMIT ${limit}
        )
      `;
      const r2 = await sql`
        DELETE FROM rdap_objects
        WHERE handle IN (
          SELECT handle FROM rdap_objects WHERE expires_at <= NOW() LIMIT ${limit}
        )
      `;
      const r3 = await sql`
        DELETE FROM intel_cache
        WHERE cache_key IN (
          SELECT cache_key FROM intel_cache WHERE expires_at <= NOW() LIMIT ${limit}
        )
      `;
      removedPg = (r1.count ?? 0) + (r2.count ?? 0) + (r3.count ?? 0);
    } catch {
      // 清理失败不影响主查询路径
    }
    return removedMem + removedPg;
  }

  private pruneMem<T>(map: Map<string, MemEntry<T>>): void {
    if (map.size <= MAX_MEM_ENTRIES) return;
    const excess = map.size - MAX_MEM_ENTRIES;
    let count = 0;
    for (const key of map.keys()) {
      map.delete(key);
      if (++count >= excess) break;
    }
  }

  // -------------------------------------------------------------------------
  // rdap_subnet_lookup
  // -------------------------------------------------------------------------

  public async getRdapSubnetLookup(subnetKey: string): Promise<RdapSubnetLookupRow | null> {
    const now = Date.now();
    const mem = this.subnetMem.get(subnetKey);
    if (mem) {
      if (mem.expiresAtMs > now) {
        this.subnetMem.delete(subnetKey);
        this.subnetMem.set(subnetKey, mem);
        return mem.value;
      }
      this.subnetMem.delete(subnetKey);
    }

    const sql = await this.ensurePostgres();
    if (!sql) return null;
    try {
      const rows = await sql<RdapSubnetLookupRow[]>`
        SELECT subnet_key, handle, status, reason, registry, queried_at::text, expires_at::text
        FROM rdap_subnet_lookup
        WHERE subnet_key = ${subnetKey} AND expires_at > NOW()
        LIMIT 1
      `;
      if (rows.length > 0) {
        const expMs = Date.parse(rows[0].expires_at);
        if (Number.isFinite(expMs) && expMs > now) {
          this.subnetMem.set(subnetKey, { value: rows[0], expiresAtMs: expMs });
          this.pruneMem(this.subnetMem);
        }
        return rows[0];
      }
    } catch {
      // ignore pg read error
    }
    return null;
  }

  public async setRdapSubnetLookup(row: RdapSubnetLookupRow): Promise<void> {
    const expMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expMs) || expMs <= Date.now()) return;
    this.subnetMem.set(row.subnet_key, { value: row, expiresAtMs: expMs });
    this.pruneMem(this.subnetMem);

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO rdap_subnet_lookup (subnet_key, handle, status, reason, registry, queried_at, expires_at)
        VALUES (
          ${row.subnet_key},
          ${row.handle},
          ${row.status},
          ${row.reason},
          ${row.registry},
          ${new Date(row.queried_at)},
          ${new Date(row.expires_at)}
        )
        ON CONFLICT (subnet_key) DO UPDATE SET
          handle = EXCLUDED.handle,
          status = EXCLUDED.status,
          reason = EXCLUDED.reason,
          registry = EXCLUDED.registry,
          queried_at = EXCLUDED.queried_at,
          expires_at = EXCLUDED.expires_at
      `;
    } catch {
      // ignore pg write error
    }
  }

  // -------------------------------------------------------------------------
  // rdap_objects
  // -------------------------------------------------------------------------

  public async getRdapObject(handle: string): Promise<RdapObjectRow | null> {
    const now = Date.now();
    const mem = this.objectMem.get(handle);
    if (mem) {
      if (mem.expiresAtMs > now) {
        this.objectMem.delete(handle);
        this.objectMem.set(handle, mem);
        return mem.value;
      }
      this.objectMem.delete(handle);
    }

    const sql = await this.ensurePostgres();
    if (!sql) return null;
    try {
      const rows = await sql<RdapObjectRow[]>`
        SELECT
          handle, registry, start_addr, end_addr, name, raw_type,
          rdap_status, direct_registrant, curated_match, keyword_tags,
          rwhois_hint, fetched_at::text, expires_at::text
        FROM rdap_objects
        WHERE handle = ${handle} AND expires_at > NOW()
        LIMIT 1
      `;
      if (rows.length > 0) {
        const expMs = Date.parse(rows[0].expires_at);
        if (Number.isFinite(expMs) && expMs > now) {
          this.objectMem.set(handle, { value: rows[0], expiresAtMs: expMs });
          this.pruneMem(this.objectMem);
        }
        return rows[0];
      }
    } catch {
      // ignore
    }
    return null;
  }

  public async setRdapObject(row: RdapObjectRow): Promise<void> {
    const expMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expMs) || expMs <= Date.now()) return;
    this.objectMem.set(row.handle, { value: row, expiresAtMs: expMs });
    this.pruneMem(this.objectMem);

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO rdap_objects (
          handle, registry, start_addr, end_addr, name, raw_type,
          rdap_status, direct_registrant, curated_match, keyword_tags,
          rwhois_hint, fetched_at, expires_at
        )
        VALUES (
          ${row.handle},
          ${row.registry},
          ${row.start_addr},
          ${row.end_addr},
          ${row.name},
          ${row.raw_type},
          ${sql.json(row.rdap_status as unknown as postgres.JSONValue)},
          ${row.direct_registrant ? sql.json(row.direct_registrant as unknown as postgres.JSONValue) : null},
          ${row.curated_match ? sql.json(row.curated_match as unknown as postgres.JSONValue) : null},
          ${sql.json(row.keyword_tags as unknown as postgres.JSONValue)},
          ${row.rwhois_hint},
          ${new Date(row.fetched_at)},
          ${new Date(row.expires_at)}
        )
        ON CONFLICT (handle) DO UPDATE SET
          registry = EXCLUDED.registry,
          start_addr = EXCLUDED.start_addr,
          end_addr = EXCLUDED.end_addr,
          name = EXCLUDED.name,
          raw_type = EXCLUDED.raw_type,
          rdap_status = EXCLUDED.rdap_status,
          direct_registrant = EXCLUDED.direct_registrant,
          curated_match = EXCLUDED.curated_match,
          keyword_tags = EXCLUDED.keyword_tags,
          rwhois_hint = EXCLUDED.rwhois_hint,
          fetched_at = EXCLUDED.fetched_at,
          expires_at = EXCLUDED.expires_at
      `;
    } catch {
      // ignore
    }
  }

  // -------------------------------------------------------------------------
  // intel_cache
  // -------------------------------------------------------------------------

  public async getIntelCache<T>(cacheKey: string, nowMs = Date.now()): Promise<IntelCacheRow<T> | null> {
    const now = nowMs;
    const mem = this.intelMem.get(cacheKey) as MemEntry<IntelCacheRow<T>> | undefined;
    if (mem) {
      if (mem.expiresAtMs > now) {
        this.intelMem.delete(cacheKey);
        this.intelMem.set(cacheKey, mem);
        return mem.value;
      }
      this.intelMem.delete(cacheKey);
    }

    const sql = await this.ensurePostgres();
    if (!sql) return null;
    try {
      const rows = await sql<IntelCacheRow<T>[]>`
        SELECT cache_key, source, scope, payload, observed_at::text, expires_at::text
        FROM intel_cache
        WHERE cache_key = ${cacheKey} AND expires_at > NOW()
        LIMIT 1
      `;
      if (rows.length > 0) {
        const expMs = Date.parse(rows[0].expires_at);
        if (Number.isFinite(expMs) && expMs > now) {
          this.intelMem.set(cacheKey, { value: rows[0], expiresAtMs: expMs });
          this.pruneMem(this.intelMem);
        }
        return rows[0];
      }
    } catch {
      // ignore
    }
    return null;
  }

  public async setIntelCache<T>(
    source: string,
    scope: IntelScope,
    canonicalTarget: string,
    payload: T,
    ttlMs: number,
    observedAtIso = new Date().toISOString(),
    expiresAtIso?: string,
    nowMs = Date.now(),
  ): Promise<void> {
    const cacheKey = buildIntelCacheKey(source, scope, canonicalTarget);
    const parsedExp = expiresAtIso ? Date.parse(expiresAtIso) : Number.NaN;
    const expiresAtMs = Number.isFinite(parsedExp)
      ? parsedExp
      : nowMs + Math.max(1000, ttlMs);
    if (expiresAtMs <= nowMs) return;
    const row: IntelCacheRow<T> = {
      cache_key: cacheKey,
      source,
      scope,
      payload,
      observed_at: observedAtIso,
      expires_at: new Date(expiresAtMs).toISOString(),
    };

    this.intelMem.set(cacheKey, { value: row, expiresAtMs });
    this.pruneMem(this.intelMem);

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO intel_cache (cache_key, source, scope, payload, observed_at, expires_at)
        VALUES (
          ${cacheKey},
          ${source},
          ${scope},
          ${sql.json(payload as unknown as postgres.JSONValue)},
          ${new Date(observedAtIso)},
          ${new Date(expiresAtMs)}
        )
        ON CONFLICT (cache_key) DO UPDATE SET
          source = EXCLUDED.source,
          scope = EXCLUDED.scope,
          payload = EXCLUDED.payload,
          observed_at = EXCLUDED.observed_at,
          expires_at = EXCLUDED.expires_at
      `;
    } catch {
      // ignore
    }
  }

  // -------------------------------------------------------------------------
  // engine_daily_quota（跨实例原子持久化预算表 + 本地文件/内存降级）
  // -------------------------------------------------------------------------

  private quotaKey(source: string, quotaDay: string): string {
    return `${source.trim().toLowerCase()}:${quotaDay.trim()}`;
  }

  private emptyQuotaRow(source: string, quotaDay: string): EngineDailyQuotaRow {
    return {
      source: source.trim().toLowerCase(),
      quotaDay: quotaDay.trim(),
      usedCount: 0,
      shadowDemandCount: 0,
      shadowSkippedOwnList: 0,
      shadowSkippedQuota: 0,
      hourlyDemand: {},
      updatedAt: new Date().toISOString(),
    };
  }

  private ensureQuotaFileLoaded(): void {
    if (this.quotaFileLoaded) return;
    this.quotaFileLoaded = true;
    const file = this.quotaStateFile.trim();
    if (!file) return;
    try {
      if (!fs.existsSync(file)) return;
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, Partial<EngineDailyQuotaRow>>;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [k, row] of Object.entries(parsed)) {
        if (!row || typeof row !== 'object') continue;
        if (typeof row.source !== 'string' || typeof row.quotaDay !== 'string') continue;
        const hourly: Record<string, number> = {};
        if (row.hourlyDemand && typeof row.hourlyDemand === 'object') {
          for (const [hk, hv] of Object.entries(row.hourlyDemand)) {
            const n = Number(hv);
            if (Number.isFinite(n) && n >= 0) hourly[hk] = Math.floor(n);
          }
        }
        this.quotaMem.set(k, {
          source: row.source,
          quotaDay: row.quotaDay,
          usedCount: Math.max(0, Math.floor(Number(row.usedCount) || 0)),
          shadowDemandCount: Math.max(0, Math.floor(Number(row.shadowDemandCount) || 0)),
          shadowSkippedOwnList: Math.max(0, Math.floor(Number(row.shadowSkippedOwnList) || 0)),
          shadowSkippedQuota: Math.max(0, Math.floor(Number(row.shadowSkippedQuota) || 0)),
          hourlyDemand: hourly,
          updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : new Date().toISOString(),
        });
      }
    } catch {
      // 文件损坏或不可读时不阻断引擎运行，退回空内存状态
    }
  }

  private persistQuotaFile(): void {
    const file = this.quotaStateFile.trim();
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const data: Record<string, EngineDailyQuotaRow> = {};
      for (const [k, v] of this.quotaMem.entries()) {
        data[k] = v;
      }
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      // 落盘失败不影响主查询路径
    }
  }

  private normalizePgQuotaRow(raw: {
    source: string;
    quota_day: string;
    used_count: number;
    shadow_demand_count: number;
    shadow_skipped_own_list: number;
    shadow_skipped_quota: number;
    hourly_demand: Record<string, unknown> | null;
    updated_at: string;
  }): EngineDailyQuotaRow {
    const hourly: Record<string, number> = {};
    if (raw.hourly_demand && typeof raw.hourly_demand === 'object') {
      for (const [k, v] of Object.entries(raw.hourly_demand)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) hourly[k] = Math.floor(n);
      }
    }
    return {
      source: raw.source,
      quotaDay: raw.quota_day,
      usedCount: Math.max(0, Number(raw.used_count) || 0),
      shadowDemandCount: Math.max(0, Number(raw.shadow_demand_count) || 0),
      shadowSkippedOwnList: Math.max(0, Number(raw.shadow_skipped_own_list) || 0),
      shadowSkippedQuota: Math.max(0, Number(raw.shadow_skipped_quota) || 0),
      hourlyDemand: hourly,
      updatedAt: raw.updated_at,
    };
  }

  public getDailyQuotaRowSync(source: string, quotaDay: string): EngineDailyQuotaRow {
    this.ensureQuotaFileLoaded();
    const key = this.quotaKey(source, quotaDay);
    const existing = this.quotaMem.get(key);
    if (!existing) return this.emptyQuotaRow(source, quotaDay);
    return {
      ...existing,
      hourlyDemand: { ...existing.hourlyDemand },
    };
  }

  public async getDailyQuotaRow(source: string, quotaDay: string): Promise<EngineDailyQuotaRow> {
    this.ensureQuotaFileLoaded();
    const cleanSource = source.trim().toLowerCase();
    const cleanDay = quotaDay.trim();
    const key = this.quotaKey(cleanSource, cleanDay);

    const sql = await this.ensurePostgres();
    if (sql) {
      try {
        const rows = await sql<
          Array<{
            source: string;
            quota_day: string;
            used_count: number;
            shadow_demand_count: number;
            shadow_skipped_own_list: number;
            shadow_skipped_quota: number;
            hourly_demand: Record<string, unknown> | null;
            updated_at: string;
          }>
        >`
          SELECT
            source, quota_day, used_count, shadow_demand_count,
            shadow_skipped_own_list, shadow_skipped_quota,
            hourly_demand, updated_at::text
          FROM engine_daily_quota
          WHERE source = ${cleanSource} AND quota_day = ${cleanDay}
          LIMIT 1
        `;
        if (rows.length > 0) {
          const normalized = this.normalizePgQuotaRow(rows[0]);
          this.quotaMem.set(key, normalized);
          return { ...normalized, hourlyDemand: { ...normalized.hourlyDemand } };
        }
        return this.emptyQuotaRow(cleanSource, cleanDay);
      } catch {
        // PG 读取异常时退回本地状态
      }
    }

    return this.getDailyQuotaRowSync(cleanSource, cleanDay);
  }

  /**
   * 跨实例原子消费当日额度（Postgres 使用 INSERT ... ON CONFLICT DO UPDATE ... WHERE used_count < effectiveLimit）。
   */
  public async tryConsumeDailyQuota(
    source: string,
    quotaDay: string,
    effectiveLimit: number,
  ): Promise<{ allowed: boolean; usedCount: number }> {
    this.ensureQuotaFileLoaded();
    const cleanSource = source.trim().toLowerCase();
    const cleanDay = quotaDay.trim();
    const key = this.quotaKey(cleanSource, cleanDay);
    const limit = Math.max(0, Math.floor(effectiveLimit));

    if (limit <= 0) {
      const current = await this.getDailyQuotaRow(cleanSource, cleanDay);
      return { allowed: false, usedCount: current.usedCount };
    }

    const sql = await this.ensurePostgres();
    if (sql) {
      try {
        const rows = await sql<Array<{ used_count: number }>>`
          INSERT INTO engine_daily_quota (source, quota_day, used_count, updated_at)
          VALUES (${cleanSource}, ${cleanDay}, 1, NOW())
          ON CONFLICT (source, quota_day) DO UPDATE
            SET used_count = engine_daily_quota.used_count + 1,
                updated_at = NOW()
            WHERE engine_daily_quota.used_count < ${limit}
          RETURNING used_count
        `;
        if (rows.length > 0) {
          const usedCount = Number(rows[0].used_count) || 1;
          const prev = this.quotaMem.get(key) ?? this.emptyQuotaRow(cleanSource, cleanDay);
          this.quotaMem.set(key, {
            ...prev,
            usedCount,
            updatedAt: new Date().toISOString(),
          });
          return { allowed: true, usedCount };
        }
        const current = await this.getDailyQuotaRow(cleanSource, cleanDay);
        return { allowed: false, usedCount: current.usedCount };
      } catch {
        // PG 写失败时降级本地计数
      }
    }

    const row = this.quotaMem.get(key) ?? this.emptyQuotaRow(cleanSource, cleanDay);
    if (row.usedCount >= limit) {
      return { allowed: false, usedCount: row.usedCount };
    }
    row.usedCount += 1;
    row.updatedAt = new Date().toISOString();
    this.quotaMem.set(key, row);
    this.persistQuotaFile();
    return { allowed: true, usedCount: row.usedCount };
  }

  /**
   * 原子累加 shadow 模式需求量、小时峰值与各类跳过统计（不消耗真实额度 used_count）。
   */
  public async recordDailyQuotaMetrics(
    source: string,
    quotaDay: string,
    delta: QuotaMetricDelta,
  ): Promise<EngineDailyQuotaRow> {
    this.ensureQuotaFileLoaded();
    const cleanSource = source.trim().toLowerCase();
    const cleanDay = quotaDay.trim();
    const key = this.quotaKey(cleanSource, cleanDay);

    const demandDelta = Math.max(0, Math.floor(delta.shadowDemand ?? 0));
    const ownListDelta = Math.max(0, Math.floor(delta.skippedOwnList ?? 0));
    const quotaDelta = Math.max(0, Math.floor(delta.skippedQuota ?? 0));
    const hourKey = typeof delta.hourKey === 'string' && delta.hourKey.trim() ? delta.hourKey.trim() : null;

    const sql = await this.ensurePostgres();
    if (sql) {
      try {
        const initialHourly = demandDelta > 0 && hourKey ? { [hourKey]: demandDelta } : {};
        const rows =
          demandDelta > 0 && hourKey
            ? await sql<
                Array<{
                  source: string;
                  quota_day: string;
                  used_count: number;
                  shadow_demand_count: number;
                  shadow_skipped_own_list: number;
                  shadow_skipped_quota: number;
                  hourly_demand: Record<string, unknown> | null;
                  updated_at: string;
                }>
              >`
                INSERT INTO engine_daily_quota (
                  source, quota_day, used_count, shadow_demand_count,
                  shadow_skipped_own_list, shadow_skipped_quota, hourly_demand, updated_at
                )
                VALUES (
                  ${cleanSource}, ${cleanDay}, 0, ${demandDelta},
                  ${ownListDelta}, ${quotaDelta},
                  ${sql.json(initialHourly as unknown as postgres.JSONValue)}, NOW()
                )
                ON CONFLICT (source, quota_day) DO UPDATE
                  SET shadow_demand_count = engine_daily_quota.shadow_demand_count + ${demandDelta},
                      shadow_skipped_own_list = engine_daily_quota.shadow_skipped_own_list + ${ownListDelta},
                      shadow_skipped_quota = engine_daily_quota.shadow_skipped_quota + ${quotaDelta},
                      hourly_demand = jsonb_set(
                        COALESCE(engine_daily_quota.hourly_demand, '{}'::jsonb),
                        ARRAY[${hourKey}],
                        to_jsonb(COALESCE((engine_daily_quota.hourly_demand ->> ${hourKey})::int, 0) + ${demandDelta}),
                        true
                      ),
                      updated_at = NOW()
                RETURNING
                  source, quota_day, used_count, shadow_demand_count,
                  shadow_skipped_own_list, shadow_skipped_quota,
                  hourly_demand, updated_at::text
              `
            : await sql<
                Array<{
                  source: string;
                  quota_day: string;
                  used_count: number;
                  shadow_demand_count: number;
                  shadow_skipped_own_list: number;
                  shadow_skipped_quota: number;
                  hourly_demand: Record<string, unknown> | null;
                  updated_at: string;
                }>
              >`
                INSERT INTO engine_daily_quota (
                  source, quota_day, used_count, shadow_demand_count,
                  shadow_skipped_own_list, shadow_skipped_quota, hourly_demand, updated_at
                )
                VALUES (
                  ${cleanSource}, ${cleanDay}, 0, ${demandDelta},
                  ${ownListDelta}, ${quotaDelta}, '{}'::jsonb, NOW()
                )
                ON CONFLICT (source, quota_day) DO UPDATE
                  SET shadow_demand_count = engine_daily_quota.shadow_demand_count + ${demandDelta},
                      shadow_skipped_own_list = engine_daily_quota.shadow_skipped_own_list + ${ownListDelta},
                      shadow_skipped_quota = engine_daily_quota.shadow_skipped_quota + ${quotaDelta},
                      updated_at = NOW()
                RETURNING
                  source, quota_day, used_count, shadow_demand_count,
                  shadow_skipped_own_list, shadow_skipped_quota,
                  hourly_demand, updated_at::text
              `;
        if (rows.length > 0) {
          const normalized = this.normalizePgQuotaRow(rows[0]);
          this.quotaMem.set(key, normalized);
          return { ...normalized, hourlyDemand: { ...normalized.hourlyDemand } };
        }
      } catch {
        // 降级本地计数
      }
    }

    const row = this.quotaMem.get(key) ?? this.emptyQuotaRow(cleanSource, cleanDay);
    row.shadowDemandCount += demandDelta;
    row.shadowSkippedOwnList += ownListDelta;
    row.shadowSkippedQuota += quotaDelta;
    if (demandDelta > 0 && hourKey) {
      row.hourlyDemand[hourKey] = (row.hourlyDemand[hourKey] ?? 0) + demandDelta;
    }
    row.updatedAt = new Date().toISOString();
    this.quotaMem.set(key, row);
    this.persistQuotaFile();
    return { ...row, hourlyDemand: { ...row.hourlyDemand } };
  }
}
