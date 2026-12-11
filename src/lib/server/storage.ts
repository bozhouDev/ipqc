import fs from 'node:fs';
import path from 'node:path';
import postgres, { type Sql } from 'postgres';
import type {
  CliDeepReport,
  DnsblSummaryStats,
  DnsblZoneResult,
  ExternalConsensusInfo,
  ExternalProxyHint,
  ExternalSourceVote,
  FeedbackKind,
  FeedbackPlatform,
  MobileSyncReport,
  PtrStatus,
  RegistryLookupResult,
  VpnLabelKind,
} from '@/types/ipqc';

export type CachedExternalSourceVote = ExternalSourceVote;

export type CachedExternalConsensusInfo = ExternalConsensusInfo;

export interface CachedAsnTrafficInfo {
  humanRatio: number | null;
  botRatio: number | null;
  windowDays: number;
  source: string;
}

export interface CachedExposedServicesInfo {
  ports: number[];
  tags: string[];
  cpes: string[];
  observedAt: string;
  source: string;
}

export interface NetworkCacheRecord {
  countryCode: string | null;
  countryName: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string | null;
  isp: string | null;
  asn: number | null;
  org: string | null;
  companyType: string | null;
  datacenterName: string | null;
  asnTraffic?: CachedAsnTrafficInfo | null;
  source: string;
  fetchedAt: string;
}

export interface IpRiskCacheRecord {
  isDatacenter: boolean | null;
  isVpn: boolean | null;
  isProxy: boolean | null;
  isTor: boolean | null;
  isMobile: boolean | null;
  isAbuser: boolean | null;
  isBot: boolean | null;
  isBogon: boolean | null;
  isWarp?: boolean | null;
  abuserScore: number | null;
  abuserLevel: string | null;
  riskScore: number | null;
  vpnService: string | null;
  vpnServiceSource?: string | null;
  vpnRole?: VpnLabelKind | null;
  proxyHint?: ExternalProxyHint | null;
  dnsblHits?: string[];
  dnsblChecked?: number;
  dnsblParserVersion?: number;
  dnsblResults?: DnsblZoneResult[];
  dnsblStats?: DnsblSummaryStats;
  danTorexitFetchedAt?: string;
  registry?: RegistryLookupResult | null;
  registryRefreshedVersion?: number;
  externalConsensus?: CachedExternalConsensusInfo | null;
  asnTraffic?: CachedAsnTrafficInfo | null;
  exposedServices?: CachedExposedServicesInfo | null;
  /** 上游商业源观测时间（两层共享 72h 绝对上限基准） */
  upstreamObservedAt?: string | null;
  /** 引擎与主站共享的绝对缓存到期时间（ISO 8601，绝不超过上游观测后 72 小时） */
  cacheExpiresAt?: string | null;
  engineEnriched?: boolean;
  source: string;
  fetchedAt: string;
}

export interface NeighborPtrSamplePoint {
  octet: number;
  status: 'found' | 'nxdomain';
  template: string | null;
}

export interface NeighborPtrCacheRecord {
  cidr24: string;
  usableStartOctet: number;
  usableEndOctet: number;
  sampledCount: number;
  foundCount: number;
  templateCounts: Record<string, number>;
  points: NeighborPtrSamplePoint[];
  queriedAt: string;
}

export interface PtrCacheRecord {
  status: PtrStatus;
  hostname: string | null;
  forwardConfirmed: boolean;
  forwardStatus?: 'confirmed' | 'mismatch';
  queriedAt: string;
  ttlSec: number;
}

export interface StoredCliSession {
  token: string;
  createdAt: string;
  expiresAt: number;
  browserIp: string | null;
  browserCountry: string | null;
  browserAsn?: number | null;
  browserCountryCode?: string | null;
  cliIp: string | null;
  cliCountry: string | null;
  cliAsn: string | null;
  cliAsnNumber?: number | null;
  cliCountryCode?: string | null;
  cliScore: number | null;
  cliIpType: string | null;
  cliUserAgent: string | null;
  cliHitAt: string | null;
  cliDeep?: CliDeepReport | null;
  mobileSync?: MobileSyncReport | null;
}

export interface StoredFeedback {
  id: string;
  ip: string;
  cidr24: string | null;
  asn: number | null;
  outcome: FeedbackKind;
  platform: FeedbackPlatform;
  note: string | null;
  createdAt: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface PersistedJsonStore {
  networkCache: Record<string, CacheEntry<NetworkCacheRecord>>;
  riskCache: Record<string, CacheEntry<IpRiskCacheRecord>>;
  ptrCache: Record<string, CacheEntry<PtrCacheRecord>>;
  neighborPtrCache?: Record<string, CacheEntry<NeighborPtrCacheRecord>>;
  feedback: StoredFeedback[];
}

const MAX_MEMORY_ENTRIES = 5000;
const MAX_CLI_SESSIONS = 2000;
const NETWORK_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 天（网段级 /24 或 /48）
const RISK_TTL_MS = 36 * 60 * 60 * 1000; // 36 小时（单 IP 或 /64）
export const SHARED_UPSTREAM_MAX_AGE_MS = 72 * 60 * 60 * 1000; // 两层共享上限：上游观测后 72 小时
const NEIGHBOR_PTR_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天（/24 邻居 PTR 模板分布）

function parseIsoTimestampMs(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 解析引擎与主站两层共享的绝对缓存过期时间：
 * - 若有 upstreamObservedAt，硬上限为 upstreamObservedAt + 72h；
 * - 若同时有 cacheExpiresAt，取两者更早者，绝不超过上游观测后 72 小时。
 */
export function resolveSharedCacheExpiration(input: {
  upstreamObservedAt?: string | null;
  cacheExpiresAt?: string | null;
}): {
  upstreamObservedAt: string | null;
  cacheExpiresAt: string | null;
  expiresAtMs: number | null;
} {
  const obsMs = parseIsoTimestampMs(input.upstreamObservedAt);
  const expMs = parseIsoTimestampMs(input.cacheExpiresAt);
  const hardCapMs = obsMs !== null ? obsMs + SHARED_UPSTREAM_MAX_AGE_MS : null;

  let effectiveExpMs: number | null = null;
  if (expMs !== null && hardCapMs !== null) {
    effectiveExpMs = Math.min(expMs, hardCapMs);
  } else if (expMs !== null) {
    effectiveExpMs = expMs;
  } else if (hardCapMs !== null) {
    effectiveExpMs = hardCapMs;
  }

  return {
    upstreamObservedAt: obsMs !== null ? new Date(obsMs).toISOString() : null,
    cacheExpiresAt: effectiveExpMs !== null ? new Date(effectiveExpMs).toISOString() : null,
    expiresAtMs: effectiveExpMs,
  };
}

export function isSharedRiskCacheExpired(
  record: Pick<IpRiskCacheRecord, 'upstreamObservedAt' | 'cacheExpiresAt'> | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!record) return false;
  const { expiresAtMs } = resolveSharedCacheExpiration(record);
  return expiresAtMs !== null && expiresAtMs <= nowMs;
}

/**
 * 计算主站单 IP 风险缓存的有效 TTL：min(默认 TTL, cacheExpiresAt - now)；
 * 若已超过共享到期时间返回 0（调用方不应写入缓存）。
 */
export function computeEffectiveRiskCacheTtlMs(
  defaultTtlMs: number,
  record: Pick<IpRiskCacheRecord, 'upstreamObservedAt' | 'cacheExpiresAt'>,
  nowMs: number = Date.now(),
): number {
  const { expiresAtMs } = resolveSharedCacheExpiration(record);
  if (expiresAtMs === null) return defaultTtlMs;
  const remaining = expiresAtMs - nowMs;
  if (remaining <= 0) return 0;
  return Math.min(defaultTtlMs, remaining);
}

const RAW_IPV4_RE =
  /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:[.-](?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/;

function isSafeNeighborTemplate(tpl: unknown): tpl is string | null {
  if (tpl === null) return true;
  if (typeof tpl !== 'string') return false;
  const trimmed = tpl.trim();
  if (!trimmed || trimmed.length > 253 || trimmed.includes(':')) return false;
  if (RAW_IPV4_RE.test(trimmed)) return false;
  return trimmed.includes('{ip}') || trimmed.startsWith('*.');
}

function isValidNeighborPtrCacheRecord(rec: unknown): rec is NeighborPtrCacheRecord {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return false;
  const r = rec as Partial<NeighborPtrCacheRecord>;
  if (typeof r.cidr24 !== 'string' || !r.cidr24.trim()) return false;
  if (
    typeof r.usableStartOctet !== 'number' ||
    !Number.isInteger(r.usableStartOctet) ||
    r.usableStartOctet < 1 ||
    r.usableStartOctet > 254
  ) {
    return false;
  }
  if (
    typeof r.usableEndOctet !== 'number' ||
    !Number.isInteger(r.usableEndOctet) ||
    r.usableEndOctet < r.usableStartOctet ||
    r.usableEndOctet > 254
  ) {
    return false;
  }
  if (
    typeof r.sampledCount !== 'number' ||
    !Number.isInteger(r.sampledCount) ||
    r.sampledCount < 0
  ) {
    return false;
  }
  if (
    typeof r.foundCount !== 'number' ||
    !Number.isInteger(r.foundCount) ||
    r.foundCount < 0
  ) {
    return false;
  }
  if (typeof r.queriedAt !== 'string' || Number.isNaN(Date.parse(r.queriedAt))) {
    return false;
  }
  if (!r.templateCounts || typeof r.templateCounts !== 'object' || Array.isArray(r.templateCounts)) {
    return false;
  }
  for (const [tpl, cnt] of Object.entries(r.templateCounts)) {
    if (!isSafeNeighborTemplate(tpl) || tpl === null) return false;
    if (typeof cnt !== 'number' || !Number.isInteger(cnt) || cnt < 0) return false;
  }
  if (!Array.isArray(r.points)) return false;
  for (const pt of r.points) {
    if (!pt || typeof pt !== 'object') return false;
    const p = pt as Partial<NeighborPtrSamplePoint> & Record<string, unknown>;
    if ('hostname' in p && p.hostname !== undefined) return false;
    if (
      typeof p.octet !== 'number' ||
      !Number.isInteger(p.octet) ||
      p.octet < 1 ||
      p.octet > 254
    ) {
      return false;
    }
    if (p.status !== 'found' && p.status !== 'nxdomain') return false;
    if (!isSafeNeighborTemplate(p.template ?? null)) return false;
  }
  return true;
}

function sanitizeNeighborPtrRecord(rec: NeighborPtrCacheRecord): NeighborPtrCacheRecord {
  const cleanCounts: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec.templateCounts)) {
    if (isSafeNeighborTemplate(k) && k !== null && typeof v === 'number' && v > 0) {
      cleanCounts[k] = v;
    }
  }
  return {
    cidr24: rec.cidr24,
    usableStartOctet: rec.usableStartOctet,
    usableEndOctet: rec.usableEndOctet,
    sampledCount: rec.sampledCount,
    foundCount: rec.foundCount,
    templateCounts: cleanCounts,
    points: rec.points.map((pt) => ({
      octet: pt.octet,
      status: pt.status,
      template: pt.template ?? null,
    })),
    queriedAt: rec.queriedAt,
  };
}

function isValidPtrCacheRecord(rec: unknown): rec is PtrCacheRecord {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as Partial<PtrCacheRecord>;
  if (r.status !== 'found' && r.status !== 'nxdomain') return false;
  if (typeof r.queriedAt !== 'string' || !r.queriedAt.trim()) return false;
  if (Number.isNaN(Date.parse(r.queriedAt))) return false;
  if (typeof r.forwardConfirmed !== 'boolean') return false;
  if (
    r.forwardStatus !== undefined &&
    r.forwardStatus !== 'confirmed' &&
    r.forwardStatus !== 'mismatch'
  ) {
    return false;
  }
  if (typeof r.ttlSec !== 'number' || !Number.isFinite(r.ttlSec) || r.ttlSec <= 0) {
    return false;
  }
  if (r.status === 'found') {
    if (typeof r.hostname !== 'string' || !r.hostname.trim()) {
      return false;
    }
    // 兼容清理旧版无状态缓存：found + forwardConfirmed=false 且无权威 forwardStatus 视为疑似超时污染记录，不采信并重查
    if (!r.forwardConfirmed && !r.forwardStatus) {
      return false;
    }
    if (!r.forwardConfirmed && r.forwardStatus !== 'mismatch') {
      return false;
    }
    if (r.forwardConfirmed && r.forwardStatus === 'mismatch') {
      return false;
    }
  }
  return true;
}

const PG_RETRY_COOLDOWN_MS = 15_000;
const CLEANUP_INTERVAL_MS = 15 * 60 * 1000; // 每 15 分钟批量物理清理过期缓存与 CLI 会话
const CLEANUP_BATCH_LIMIT = 500;
const DEFAULT_JSON_FLUSH_DELAY_MS = 1500;

export interface StorageServiceOptions {
  pgRetryCooldownMs?: number;
  postgresFactory?: (url: string) => Sql;
  cacheDir?: string;
  flushDelayMs?: number;
  enableJsonFlushInTest?: boolean;
}

export class StorageService {
  private sql: Sql | null = null;
  private pgReady = false;
  private pgInitPromise: Promise<void> | null = null;
  private pgRetryAfter = 0;
  private readonly pgRetryCooldownMs: number;
  private readonly postgresFactory?: (url: string) => Sql;
  private readonly flushDelayMs: number;
  private readonly enableJsonFlushInTest: boolean;

  private readonly networkMem = new Map<string, CacheEntry<NetworkCacheRecord>>();
  private readonly riskMem = new Map<string, CacheEntry<IpRiskCacheRecord>>();
  private readonly ptrMem = new Map<string, CacheEntry<PtrCacheRecord>>();
  private readonly neighborPtrMem = new Map<string, CacheEntry<NeighborPtrCacheRecord>>();
  private readonly cliSessions = new Map<string, StoredCliSession>();
  private readonly feedbackMem: StoredFeedback[] = [];

  private readonly filePath: string;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: StorageServiceOptions = {}) {
    this.pgRetryCooldownMs = options.pgRetryCooldownMs ?? PG_RETRY_COOLDOWN_MS;
    this.postgresFactory = options.postgresFactory;
    this.flushDelayMs = options.flushDelayMs ?? DEFAULT_JSON_FLUSH_DELAY_MS;
    this.enableJsonFlushInTest = options.enableJsonFlushInTest ?? false;
    const cacheDir =
      options.cacheDir?.trim() ||
      process.env.IPQC_CACHE_DIR?.trim() ||
      path.join(process.cwd(), '.cache');
    this.filePath = path.join(cacheDir, 'ipqc-store.json');
    this.loadJsonFallback();
    if (process.env.NODE_ENV !== 'test') {
      this.startCleanupSchedule();
    }
  }

  private loadJsonFallback(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(
        fs.readFileSync(this.filePath, 'utf8')
      ) as Partial<PersistedJsonStore>;
      const now = Date.now();
      if (raw.networkCache) {
        for (const [k, v] of Object.entries(raw.networkCache)) {
          if (v && v.expiresAt > now) this.networkMem.set(k, v);
        }
      }
      if (raw.riskCache) {
        for (const [k, v] of Object.entries(raw.riskCache)) {
          if (v && v.expiresAt > now && !isSharedRiskCacheExpired(v.value, now)) {
            this.riskMem.set(k, v);
          }
        }
      }
      if (raw.ptrCache) {
        for (const [k, v] of Object.entries(raw.ptrCache)) {
          if (v && v.expiresAt > now && isValidPtrCacheRecord(v.value)) {
            this.ptrMem.set(k, v);
          }
        }
      }
      if (raw.neighborPtrCache) {
        for (const [k, v] of Object.entries(raw.neighborPtrCache)) {
          if (v && v.expiresAt > now && isValidNeighborPtrCacheRecord(v.value)) {
            this.neighborPtrMem.set(k, {
              value: sanitizeNeighborPtrRecord(v.value),
              expiresAt: v.expiresAt,
            });
          }
        }
        this.pruneLru(this.neighborPtrMem);
      }
      if (Array.isArray(raw.feedback)) {
        this.feedbackMem.push(...raw.feedback.slice(-2000));
      }
    } catch {
      // 忽略损坏的本地缓存文件
    }
  }

  private pruneExpiredMemory(now: number = Date.now()): {
    removedCache: number;
    removedSessions: number;
  } {
    let removedCache = 0;
    for (const [k, v] of this.networkMem.entries()) {
      if (v.expiresAt <= now) {
        this.networkMem.delete(k);
        removedCache += 1;
      }
    }
    for (const [k, v] of this.riskMem.entries()) {
      if (v.expiresAt <= now || isSharedRiskCacheExpired(v.value, now)) {
        this.riskMem.delete(k);
        removedCache += 1;
      }
    }
    for (const [k, v] of this.ptrMem.entries()) {
      if (v.expiresAt <= now || !isValidPtrCacheRecord(v.value)) {
        this.ptrMem.delete(k);
        removedCache += 1;
      }
    }
    for (const [k, v] of this.neighborPtrMem.entries()) {
      if (v.expiresAt <= now || !isValidNeighborPtrCacheRecord(v.value)) {
        this.neighborPtrMem.delete(k);
        removedCache += 1;
      }
    }

    let removedSessions = 0;
    for (const [k, v] of this.cliSessions.entries()) {
      if (v.expiresAt <= now) {
        this.cliSessions.delete(k);
        removedSessions += 1;
      }
    }
    return { removedCache, removedSessions };
  }

  public startCleanupSchedule(intervalMs: number = CLEANUP_INTERVAL_MS): void {
    if (this.cleanupTimer) return;
    const safeInterval = Math.max(1000, Math.floor(intervalMs));
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredBatch().catch(() => {});
    }, safeInterval);
    if (typeof this.cleanupTimer === 'object' && 'unref' in this.cleanupTimer) {
      this.cleanupTimer.unref();
    }
  }

  public stopCleanupSchedule(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * 批量物理清理已过期的缓存与 2 分钟 CLI 会话：
   * - 内存态：清理各 LRU Map 与 cliSessions 中已到期条目，并在降级 JSON 模式下同步触发重写；
   * - Postgres 态：对 ipqc_cache 与 ipqc_cli_sessions 执行有界分批 DELETE，确保过期行真正从表里删除。
   */
  public async cleanupExpiredBatch(
    limit: number = CLEANUP_BATCH_LIMIT,
    now: number = Date.now(),
  ): Promise<number> {
    const safeLimit = Math.max(1, Math.floor(limit));
    const { removedCache, removedSessions } = this.pruneExpiredMemory(now);
    const removedMem = removedCache + removedSessions;

    if (removedCache > 0 && !this.pgReady) {
      this.scheduleJsonFlush();
    }

    const sql = await this.ensurePostgres();
    if (!sql) return removedMem;

    let removedPg = 0;
    try {
      const r1 = await sql`
        DELETE FROM ipqc_cache
        WHERE cache_key IN (
          SELECT cache_key FROM ipqc_cache WHERE expires_at <= NOW() LIMIT ${safeLimit}
        )
      `;
      const r2 = await sql`
        DELETE FROM ipqc_cli_sessions
        WHERE token IN (
          SELECT token FROM ipqc_cli_sessions WHERE expires_at <= NOW() LIMIT ${safeLimit}
        )
      `;
      removedPg = (r1.count ?? 0) + (r2.count ?? 0);
    } catch {
      // 清理失败不影响主查询路径
    }
    return removedMem + removedPg;
  }

  private scheduleJsonFlush(): void {
    if (this.pgReady) return;
    if (process.env.NODE_ENV === 'test' && !this.enableJsonFlushInTest) return;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      try {
        this.pruneExpiredMemory(Date.now());
        const dir = path.dirname(this.filePath);
        fs.mkdirSync(dir, { recursive: true });
        const payload: PersistedJsonStore = {
          networkCache: Object.fromEntries(
            Array.from(this.networkMem.entries()).slice(-2000)
          ),
          riskCache: Object.fromEntries(
            Array.from(this.riskMem.entries()).slice(-2000)
          ),
          ptrCache: Object.fromEntries(
            Array.from(this.ptrMem.entries()).slice(-2000)
          ),
          neighborPtrCache: Object.fromEntries(
            Array.from(this.neighborPtrMem.entries()).slice(-2000)
          ),
          feedback: this.feedbackMem.slice(-2000),
        };
        const tmp = `${this.filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(payload));
        fs.renameSync(tmp, this.filePath);
      } catch {
        // 只读文件系统或权限受限时静默保留纯内存态
      }
    }, this.flushDelayMs);
    if (typeof this.flushTimer === 'object' && 'unref' in this.flushTimer) {
      this.flushTimer.unref();
    }
  }

  private async ensurePostgres(): Promise<Sql | null> {
    const url = process.env.DATABASE_URL;
    if (!url) return null;
    if (this.pgReady && this.sql) return this.sql;
    if (Date.now() < this.pgRetryAfter) return null;
    if (!this.pgInitPromise) {
      const initTask = (async () => {
        let client: Sql | null = null;
        try {
          client = this.postgresFactory
            ? this.postgresFactory(url)
            : postgres(url, {
                max: 5,
                idle_timeout: 20,
                connect_timeout: 5,
              });
          await client`
            CREATE TABLE IF NOT EXISTS ipqc_cache (
              cache_key TEXT PRIMARY KEY,
              tier TEXT NOT NULL,
              payload JSONB NOT NULL,
              expires_at TIMESTAMPTZ NOT NULL,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `;
          await client`
            CREATE INDEX IF NOT EXISTS idx_ipqc_cache_expires
            ON ipqc_cache (expires_at)
          `;
          await client`
            CREATE TABLE IF NOT EXISTS ipqc_cli_sessions (
              token TEXT PRIMARY KEY,
              payload JSONB NOT NULL,
              expires_at TIMESTAMPTZ NOT NULL
            )
          `;
          await client`
            CREATE INDEX IF NOT EXISTS idx_ipqc_cli_sessions_expires
            ON ipqc_cli_sessions (expires_at)
          `;
          await client`
            CREATE TABLE IF NOT EXISTS ipqc_feedback (
              id TEXT PRIMARY KEY,
              ip TEXT NOT NULL,
              cidr24 TEXT,
              asn INTEGER,
              outcome TEXT NOT NULL,
              platform TEXT NOT NULL,
              note TEXT,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `;
          this.sql = client;
          this.pgReady = true;
          this.pgRetryAfter = 0;
        } catch (err) {
          console.warn(
            '[ipqc/storage] Postgres 不可用，自动降级为内存 LRU + 本地文件缓存:',
            err instanceof Error ? err.message : String(err)
          );
          if (client) {
            void client.end({ timeout: 1 }).catch(() => {});
          }
          this.sql = null;
          this.pgReady = false;
          // 修复首次连接失败后 pgInitPromise 永不清空导致永久失活的缺陷，设置冷却期后允许重试恢复
          this.pgRetryAfter = Date.now() + this.pgRetryCooldownMs;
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

  private pruneLru<T>(map: Map<string, CacheEntry<T>>): void {
    if (map.size <= MAX_MEMORY_ENTRIES) return;
    const excess = map.size - MAX_MEMORY_ENTRIES;
    let removed = 0;
    for (const k of map.keys()) {
      map.delete(k);
      if (++removed >= excess) break;
    }
  }

  // -------------------------------------------------------------------------
  // 网段级缓存（/24、IPv6 /48，默认 14 天）
  // -------------------------------------------------------------------------
  public async getNetworkCache(key: string): Promise<NetworkCacheRecord | null> {
    const now = Date.now();
    const mem = this.networkMem.get(key);
    if (mem) {
      if (mem.expiresAt > now) {
        // LRU touch
        this.networkMem.delete(key);
        this.networkMem.set(key, mem);
        return mem.value;
      }
      this.networkMem.delete(key);
    }

    const sql = await this.ensurePostgres();
    if (!sql) return null;
    try {
      const rows = await sql<{ payload: NetworkCacheRecord; expires_at: Date }[]>`
        SELECT payload, expires_at FROM ipqc_cache
        WHERE cache_key = ${key} AND tier = 'network' AND expires_at > NOW()
        LIMIT 1
      `;
      if (rows.length > 0) {
        const exp = new Date(rows[0].expires_at).getTime();
        this.networkMem.set(key, { value: rows[0].payload, expiresAt: exp });
        this.pruneLru(this.networkMem);
        return rows[0].payload;
      }
    } catch {
      // ignore pg read error
    }
    return null;
  }

  public async setNetworkCache(
    key: string,
    value: NetworkCacheRecord,
    ttlMs: number = NETWORK_TTL_MS
  ): Promise<void> {
    const expiresAt = Date.now() + ttlMs;
    this.networkMem.set(key, { value, expiresAt });
    this.pruneLru(this.networkMem);
    this.scheduleJsonFlush();

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO ipqc_cache (cache_key, tier, payload, expires_at, updated_at)
        VALUES (${key}, 'network', ${sql.json(value as unknown as postgres.JSONValue)}, ${new Date(expiresAt)}, NOW())
        ON CONFLICT (cache_key) DO UPDATE SET
          payload = EXCLUDED.payload,
          expires_at = EXCLUDED.expires_at,
          updated_at = NOW()
      `;
    } catch {
      // ignore pg write error
    }
  }

  // -------------------------------------------------------------------------
  // 单 IP 级风险缓存（单 IPv4 / IPv6 /64，默认 36 小时）
  // -------------------------------------------------------------------------
  public async getIpRiskCache(key: string): Promise<IpRiskCacheRecord | null> {
    const now = Date.now();
    const mem = this.riskMem.get(key);
    if (mem) {
      if (mem.expiresAt > now && !isSharedRiskCacheExpired(mem.value, now)) {
        this.riskMem.delete(key);
        this.riskMem.set(key, mem);
        return mem.value;
      }
      this.riskMem.delete(key);
    }

    const sql = await this.ensurePostgres();
    if (!sql) return null;
    try {
      const rows = await sql<{ payload: IpRiskCacheRecord; expires_at: Date }[]>`
        SELECT payload, expires_at FROM ipqc_cache
        WHERE cache_key = ${key} AND tier = 'ip_risk' AND expires_at > NOW()
        LIMIT 1
      `;
      if (rows.length > 0) {
        const payload = rows[0].payload;
        if (isSharedRiskCacheExpired(payload, now)) {
          return null;
        }
        const sharedExp = resolveSharedCacheExpiration(payload).expiresAtMs;
        const rowExp = new Date(rows[0].expires_at).getTime();
        const exp = sharedExp !== null ? Math.min(rowExp, sharedExp) : rowExp;
        if (exp <= now) {
          return null;
        }
        this.riskMem.set(key, { value: payload, expiresAt: exp });
        this.pruneLru(this.riskMem);
        return payload;
      }
    } catch {
      // ignore
    }
    return null;
  }

  public async setIpRiskCache(
    key: string,
    value: IpRiskCacheRecord,
    ttlMs: number = RISK_TTL_MS
  ): Promise<void> {
    const now = Date.now();
    const effectiveTtlMs = computeEffectiveRiskCacheTtlMs(ttlMs, value, now);
    if (effectiveTtlMs <= 0) {
      await this.deleteIpRiskCache(key);
      return;
    }
    const expiresAt = now + effectiveTtlMs;
    this.riskMem.set(key, { value, expiresAt });
    this.pruneLru(this.riskMem);
    this.scheduleJsonFlush();

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO ipqc_cache (cache_key, tier, payload, expires_at, updated_at)
        VALUES (${key}, 'ip_risk', ${sql.json(value as unknown as postgres.JSONValue)}, ${new Date(expiresAt)}, NOW())
        ON CONFLICT (cache_key) DO UPDATE SET
          payload = EXCLUDED.payload,
          expires_at = EXCLUDED.expires_at,
          updated_at = NOW()
      `;
    } catch {
      // ignore
    }
  }

  public async deleteIpRiskCache(key: string): Promise<void> {
    this.riskMem.delete(key);
    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`DELETE FROM ipqc_cache WHERE cache_key = ${key}`;
    } catch {
      // ignore
    }
  }

  // -------------------------------------------------------------------------
  // 完整单 IP PTR 缓存（严格按全量 32/128 位 IP 键存储，不与 /64 共享，绝不长缓存 error）
  // -------------------------------------------------------------------------
  public async getPtrCache(key: string): Promise<PtrCacheRecord | null> {
    const now = Date.now();
    const mem = this.ptrMem.get(key);
    if (mem) {
      if (mem.expiresAt > now && isValidPtrCacheRecord(mem.value)) {
        this.ptrMem.delete(key);
        this.ptrMem.set(key, mem);
        return mem.value;
      }
      this.ptrMem.delete(key);
    }

    const sql = await this.ensurePostgres();
    if (!sql) return null;
    try {
      const rows = await sql<{ payload: PtrCacheRecord; expires_at: Date }[]>`
        SELECT payload, expires_at FROM ipqc_cache
        WHERE cache_key = ${key} AND tier = 'ptr' AND expires_at > NOW()
        LIMIT 1
      `;
      if (rows.length > 0 && isValidPtrCacheRecord(rows[0].payload)) {
        const exp = new Date(rows[0].expires_at).getTime();
        this.ptrMem.set(key, { value: rows[0].payload, expiresAt: exp });
        this.pruneLru(this.ptrMem);
        return rows[0].payload;
      }
    } catch {
      // ignore
    }
    return null;
  }

  public async setPtrCache(
    key: string,
    value: PtrCacheRecord,
    ttlMs?: number
  ): Promise<void> {
    if (!isValidPtrCacheRecord(value)) {
      return;
    }
    const effectiveTtlMs = ttlMs ?? Math.max(1000, value.ttlSec * 1000);
    const expiresAt = Date.now() + effectiveTtlMs;
    this.ptrMem.set(key, { value, expiresAt });
    this.pruneLru(this.ptrMem);
    this.scheduleJsonFlush();

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO ipqc_cache (cache_key, tier, payload, expires_at, updated_at)
        VALUES (${key}, 'ptr', ${sql.json(value as unknown as postgres.JSONValue)}, ${new Date(expiresAt)}, NOW())
        ON CONFLICT (cache_key) DO UPDATE SET
          tier = 'ptr',
          payload = EXCLUDED.payload,
          expires_at = EXCLUDED.expires_at,
          updated_at = NOW()
      `;
    } catch {
      // ignore
    }
  }

  public async deletePtrCache(key: string): Promise<void> {
    this.ptrMem.delete(key);
    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`DELETE FROM ipqc_cache WHERE cache_key = ${key} AND tier = 'ptr'`;
    } catch {
      // ignore
    }
  }

  // -------------------------------------------------------------------------
  // 同网段邻居 PTR 规范化模板分布缓存（按 /24 存储，7 天 TTL，绝不存原始邻居主机名）
  // -------------------------------------------------------------------------
  public async getNeighborPtrCache(key: string): Promise<NeighborPtrCacheRecord | null> {
    const now = Date.now();
    const mem = this.neighborPtrMem.get(key);
    if (mem) {
      if (mem.expiresAt > now && isValidNeighborPtrCacheRecord(mem.value)) {
        this.neighborPtrMem.delete(key);
        this.neighborPtrMem.set(key, mem);
        return mem.value;
      }
      this.neighborPtrMem.delete(key);
    }

    const sql = await this.ensurePostgres();
    if (!sql) return null;
    try {
      const rows = await sql<{ payload: NeighborPtrCacheRecord; expires_at: Date }[]>`
        SELECT payload, expires_at FROM ipqc_cache
        WHERE cache_key = ${key} AND tier = 'neighbor_ptr' AND expires_at > NOW()
        LIMIT 1
      `;
      if (rows.length > 0 && isValidNeighborPtrCacheRecord(rows[0].payload)) {
        const sanitized = sanitizeNeighborPtrRecord(rows[0].payload);
        const exp = new Date(rows[0].expires_at).getTime();
        this.neighborPtrMem.set(key, { value: sanitized, expiresAt: exp });
        this.pruneLru(this.neighborPtrMem);
        return sanitized;
      }
    } catch {
      // ignore
    }
    return null;
  }

  public async setNeighborPtrCache(
    key: string,
    value: NeighborPtrCacheRecord,
    ttlMs: number = NEIGHBOR_PTR_TTL_MS,
  ): Promise<void> {
    if (!isValidNeighborPtrCacheRecord(value)) {
      return;
    }
    const sanitized = sanitizeNeighborPtrRecord(value);
    const expiresAt = Date.now() + Math.max(1000, ttlMs);
    this.neighborPtrMem.set(key, { value: sanitized, expiresAt });
    this.pruneLru(this.neighborPtrMem);
    this.scheduleJsonFlush();

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO ipqc_cache (cache_key, tier, payload, expires_at, updated_at)
        VALUES (${key}, 'neighbor_ptr', ${sql.json(sanitized as unknown as postgres.JSONValue)}, ${new Date(expiresAt)}, NOW())
        ON CONFLICT (cache_key) DO UPDATE SET
          tier = 'neighbor_ptr',
          payload = EXCLUDED.payload,
          expires_at = EXCLUDED.expires_at,
          updated_at = NOW()
      `;
    } catch {
      // ignore
    }
  }

  public async deleteNeighborPtrCache(key: string): Promise<void> {
    this.neighborPtrMem.delete(key);
    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`DELETE FROM ipqc_cache WHERE cache_key = ${key} AND tier = 'neighbor_ptr'`;
    } catch {
      // ignore
    }
  }

  // -------------------------------------------------------------------------
  // CLI 联动临时会话（2 分钟有效；读取严格执行 TTL，多实例通过 Postgres JSONB 按通道原子更新）
  // -------------------------------------------------------------------------
  public async saveCliSession(session: StoredCliSession): Promise<void> {
    this.pruneCliSessions();
    this.cliSessions.set(session.token, session);

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO ipqc_cli_sessions (token, payload, expires_at)
        VALUES (${session.token}, ${sql.json(session as unknown as postgres.JSONValue)}, ${new Date(session.expiresAt)})
        ON CONFLICT (token) DO UPDATE SET
          payload = EXCLUDED.payload,
          expires_at = EXCLUDED.expires_at
      `;
    } catch {
      // ignore
    }
  }

  public async getCliSession(token: string): Promise<StoredCliSession | null> {
    const now = Date.now();
    const sql = await this.ensurePostgres();
    if (sql) {
      try {
        const rows = await sql<{ payload: StoredCliSession }[]>`
          SELECT payload FROM ipqc_cli_sessions
          WHERE token = ${token} AND expires_at > NOW()
          LIMIT 1
        `;
        if (rows.length > 0 && rows[0].payload.expiresAt > now) {
          this.pruneCliSessions();
          this.cliSessions.set(token, rows[0].payload);
          return rows[0].payload;
        }
        this.cliSessions.delete(token);
        return null;
      } catch {
        // Postgres 短暂抖动时回退到本地内存并同样严格校验 TTL
      }
    }

    const mem = this.cliSessions.get(token);
    if (!mem) return null;
    if (now > mem.expiresAt) {
      this.cliSessions.delete(token);
      return null;
    }
    return mem;
  }

  /** 按终端通道原子合并写回，绝不覆盖同会话中已写入的 mobileSync */
  public async patchCliSessionTerminal(
    token: string,
    patch: Partial<
      Pick<
        StoredCliSession,
        | 'browserAsn'
        | 'browserCountryCode'
        | 'cliIp'
        | 'cliCountry'
        | 'cliAsn'
        | 'cliAsnNumber'
        | 'cliCountryCode'
        | 'cliScore'
        | 'cliIpType'
        | 'cliUserAgent'
        | 'cliHitAt'
        | 'cliDeep'
      >
    >,
  ): Promise<StoredCliSession | null> {
    const now = Date.now();
    const sql = await this.ensurePostgres();
    if (sql) {
      try {
        const rows = await sql<{ payload: StoredCliSession }[]>`
          UPDATE ipqc_cli_sessions
          SET payload = payload || ${sql.json(patch as unknown as postgres.JSONValue)}
          WHERE token = ${token} AND expires_at > NOW()
          RETURNING payload
        `;
        if (rows.length > 0 && rows[0].payload.expiresAt > now) {
          this.pruneCliSessions();
          this.cliSessions.set(token, rows[0].payload);
          return rows[0].payload;
        }
        this.cliSessions.delete(token);
        return null;
      } catch {
        // fallback below
      }
    }

    const existing = this.cliSessions.get(token);
    if (!existing || now > existing.expiresAt) {
      this.cliSessions.delete(token);
      return null;
    }
    const merged: StoredCliSession = { ...existing, ...patch };
    this.pruneCliSessions();
    this.cliSessions.set(token, merged);
    return merged;
  }

  /** 按手机通道原子写回 mobileSync，绝不覆盖同会话中已写入的终端字段 */
  public async patchCliSessionMobile(
    token: string,
    mobileSync: MobileSyncReport,
  ): Promise<StoredCliSession | null> {
    const now = Date.now();
    const sql = await this.ensurePostgres();
    if (sql) {
      try {
        const rows = await sql<{ payload: StoredCliSession }[]>`
          UPDATE ipqc_cli_sessions
          SET payload = jsonb_set(payload, '{mobileSync}', ${sql.json(mobileSync as unknown as postgres.JSONValue)}, true)
          WHERE token = ${token} AND expires_at > NOW()
          RETURNING payload
        `;
        if (rows.length > 0 && rows[0].payload.expiresAt > now) {
          this.pruneCliSessions();
          this.cliSessions.set(token, rows[0].payload);
          return rows[0].payload;
        }
        this.cliSessions.delete(token);
        return null;
      } catch {
        // fallback below
      }
    }

    const existing = this.cliSessions.get(token);
    if (!existing || now > existing.expiresAt) {
      this.cliSessions.delete(token);
      return null;
    }
    const merged: StoredCliSession = { ...existing, mobileSync };
    this.pruneCliSessions();
    this.cliSessions.set(token, merged);
    return merged;
  }

  private pruneCliSessions(): void {
    const now = Date.now();
    for (const [k, v] of this.cliSessions.entries()) {
      if (v.expiresAt <= now) this.cliSessions.delete(k);
    }
    // 硬上限保护：即使遭遇分布式高频刷令牌，也按 FIFO 淘汰最早条目，锁死内存上界（约 2MB）
    while (this.cliSessions.size >= MAX_CLI_SESSIONS) {
      const oldest = this.cliSessions.keys().next().value;
      if (!oldest) break;
      this.cliSessions.delete(oldest);
    }
  }

  // -------------------------------------------------------------------------
  // 被封回报存储（一期只写入，不对外公开展示）
  // -------------------------------------------------------------------------
  public async saveFeedback(entry: StoredFeedback): Promise<void> {
    this.feedbackMem.push(entry);
    if (this.feedbackMem.length > 5000) {
      this.feedbackMem.splice(0, this.feedbackMem.length - 5000);
    }
    this.scheduleJsonFlush();

    const sql = await this.ensurePostgres();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO ipqc_feedback (id, ip, cidr24, asn, outcome, platform, note, created_at)
        VALUES (${entry.id}, ${entry.ip}, ${entry.cidr24}, ${entry.asn}, ${entry.outcome}, ${entry.platform}, ${entry.note}, ${new Date(entry.createdAt)})
      `;
    } catch {
      // ignore
    }
  }
}

const globalForStorage = globalThis as unknown as {
  __ipqcStorage?: StorageService;
};

export function getStorage(): StorageService {
  if (!globalForStorage.__ipqcStorage) {
    globalForStorage.__ipqcStorage = new StorageService();
  }
  return globalForStorage.__ipqcStorage;
}
