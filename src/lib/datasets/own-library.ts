/**
 * IPQC 自有库数据结构、3.0 硬隔离校验、过期规则、防扩散规范化、公开派生导出与运行时只读查询。
 *
 * 严格遵循《数据源与自有库方案 v0.3》第 3.0 / 3.1 / 3.4 节：
 * - 商业/外部情报接口（proxycheck、ipquery、ipapi.is、scamalytics、ip-api、ipqs、abuseipdb 等）
 *   绝不允许写入 `observations` 或 `curated_ranges`。
 * - 不使用用户查询流量建库；avastel 属于外部公开名单，不计入自有库 `observations`。
 * - 单出口 IPv4 严禁自动扩散到 `/24` 或整 ASN；IPv6 按 `/64` 聚合。
 * - `projectPublicOwnLibrary()` 彻底剥离 `vendor_id`、原始证据明细、复核人、撤销原因与商业缓存。
 * - 人工名单超过 `review_due` 自动降级为 `needs_review` 且不再参与判型；`revoked` 保留记录不参与判型。
 */

import bundledCuratedRangesJson from '@/data/curated-ranges.json';
import {
  ipv4ToInt,
  ipv6ToParts,
  parseIp,
  type ParsedIp,
} from './ip-utils';

// ============================================================================
// 1. 数据结构定义（3.1）
// ============================================================================

export type ObservationRole = 'exit' | 'entry' | 'open_proxy';

export type ObservationPoolType =
  | 'dynamic_residential'
  | 'static_isp'
  | 'datacenter'
  | 'vpn_entry'
  | 'open_proxy'
  | 'unknown';

export interface ObservationRecord {
  ip: string;
  role: ObservationRole;
  source: string;
  source_version: string;
  hostname: string | null;
  batch_id: string;
  /** 内部代理商/来源编号，受 D4 约束，绝不进入公开派生导出 */
  vendor_id: string | null;
  pool_type: ObservationPoolType;
  observed_at: string;
  expires_at: string;
  /** 仅允许公开 VPN 主机名解析（role='entry'）携带公开品牌名；严禁从 vendor_id 复制 */
  provider?: string | null;
}

export type CuratedTargetType = 'asn' | 'cidr' | 'registrant';

export type CuratedListType = 'isp_proxy_asn' | 'leasing_entity' | 'vpn_range';

export type CuratedStatus = 'active' | 'revoked';

export type CuratedEffectiveStatus = 'active' | 'needs_review' | 'revoked';

export interface CuratedRangeRecord {
  target_type: CuratedTargetType;
  target: string;
  list: CuratedListType;
  evidence: string;
  license: string;
  reviewer: string;
  added_at: string;
  review_due: string;
  status: CuratedStatus;
  revoke_reason?: string;
}

export interface PublicVpnEntryItem {
  target: string;
  version: 4 | 6;
  provider: string | null;
  observedAt: string;
  expiresAt: string;
  source: string;
}

export interface PublicOpenProxyItem {
  target: string;
  version: 4 | 6;
  observedAt: string;
  expiresAt: string;
  source: string;
}

export interface PublicCuratedRangeItem {
  target_type: CuratedTargetType;
  target: string;
  list: CuratedListType;
  license: string;
  added_at: string;
  review_due: string;
}

export interface PublicOwnLibraryDerived {
  version: 1;
  generatedAt: string;
  vpnEntries: PublicVpnEntryItem[];
  openProxies: PublicOpenProxyItem[];
  curated: PublicCuratedRangeItem[];
}

export interface OwnLibraryLookupResult {
  vpnEntry: {
    matched: boolean;
    provider: string | null;
    observedAt: string;
  } | null;
  openProxy: {
    matched: boolean;
    observedAt: string;
    source: string;
  } | null;
  curatedIspProxyAsn: {
    matched: boolean;
    entry: string;
    source: string;
  } | null;
}

export interface CuratedLeasingEntityMatch {
  matched: true;
  target: string;
  license: string;
  addedAt: string;
  reviewDue: string;
}

// ============================================================================
// 2. 过期规则（3.1）
// ============================================================================

export const OWN_LIBRARY_TTL_DAYS = {
  dynamic_residential: 14,
  static_isp: 60,
  datacenter: 60,
  vpn_entry: 30,
  open_proxy: 7,
  unknown: 14,
} as const satisfies Record<ObservationPoolType, number>;

const DAY_MS = 86_400_000;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function toTimestampMs(value: Date | string | number | undefined): number {
  if (value === undefined) return Date.now();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return Date.parse(value);
}

/**
 * 解析日期上限：若为纯日期 `YYYY-MM-DD`，按当日 UTC 23:59:59.999 截止；否则按完整 ISO 时间戳解析。
 */
function parseDueEndMs(due: string): number {
  const trimmed = due.trim();
  if (ISO_DAY_RE.test(trimmed)) {
    return Date.parse(`${trimmed}T23:59:59.999Z`);
  }
  return Date.parse(trimmed);
}

export function getObservationTtlDays(
  role: ObservationRole,
  poolType: ObservationPoolType = 'unknown'
): number {
  if (role === 'entry') return OWN_LIBRARY_TTL_DAYS.vpn_entry; // 30 天
  if (role === 'open_proxy') return OWN_LIBRARY_TTL_DAYS.open_proxy; // 7 天
  return OWN_LIBRARY_TTL_DAYS[poolType] ?? OWN_LIBRARY_TTL_DAYS.unknown;
}

export function computeObservationExpiresAt(input: {
  role: ObservationRole;
  pool_type?: ObservationPoolType;
  observed_at: string;
}): string {
  const observedMs = Date.parse(input.observed_at);
  if (!Number.isFinite(observedMs)) {
    throw new Error(`Invalid observed_at timestamp: ${input.observed_at}`);
  }
  const ttlDays = getObservationTtlDays(input.role, input.pool_type ?? 'unknown');
  return new Date(observedMs + ttlDays * DAY_MS).toISOString();
}

export function isObservationExpired(
  record: { expires_at?: string; expiresAt?: string },
  now?: Date | string | number
): boolean {
  const raw = record.expires_at ?? record.expiresAt;
  if (!raw) return true;
  const expiresMs = Date.parse(raw);
  const nowMs = toTimestampMs(now);
  if (!Number.isFinite(expiresMs) || !Number.isFinite(nowMs)) return true;
  return nowMs > expiresMs;
}

export function getCuratedEffectiveStatus(
  record: Pick<CuratedRangeRecord, 'status' | 'review_due'>,
  now?: Date | string | number
): CuratedEffectiveStatus {
  if (record.status === 'revoked') return 'revoked';
  const dueMs = parseDueEndMs(record.review_due);
  const nowMs = toTimestampMs(now);
  if (!Number.isFinite(dueMs) || !Number.isFinite(nowMs)) {
    return 'needs_review';
  }
  return nowMs > dueMs ? 'needs_review' : 'active';
}

export function isCuratedRecordActive(
  record: Pick<CuratedRangeRecord, 'status' | 'review_due'>,
  now?: Date | string | number
): boolean {
  return getCuratedEffectiveStatus(record, now) === 'active';
}

// ============================================================================
// 3. 3.0 隔离校验器（硬规则：禁止商业/外部源与用户查询流量进入自有库）
// ============================================================================

export class OwnLibraryIsolationError extends Error {
  public readonly forbiddenToken: string;

  constructor(message: string, forbiddenToken: string) {
    super(message);
    this.name = 'OwnLibraryIsolationError';
    this.forbiddenToken = forbiddenToken;
  }
}

interface ForbiddenPattern {
  token: string;
  regex: RegExp;
}

const FORBIDDEN_SOURCE_PATTERNS: readonly ForbiddenPattern[] = [
  { token: 'proxycheck', regex: /(?:^|[^a-z0-9])proxycheck(?:\.io)?(?:$|[^a-z0-9])/i },
  { token: 'ipquery', regex: /(?:^|[^a-z0-9])ipquery(?:\.io|_io)?(?:$|[^a-z0-9])/i },
  { token: 'ipapi.is', regex: /(?:^|[^a-z0-9])ipapi(?:[._-]?is)(?:$|[^a-z0-9])/i },
  { token: 'scamalytics', regex: /(?:^|[^a-z0-9])scamalytics(?:\.com)?(?:$|[^a-z0-9])/i },
  { token: 'ip-api', regex: /(?:^|[^a-z0-9])ip[-_]?api(?:\.com)?(?:$|[^a-z0-9])/i },
  { token: 'ipqs', regex: /(?:^|[^a-z0-9])(?:ipqs|ipqualityscore)(?:\.com)?(?:$|[^a-z0-9])/i },
  { token: 'abuseipdb', regex: /(?:^|[^a-z0-9])abuseipdb(?:\.com)?(?:$|[^a-z0-9])/i },
  { token: 'ip2proxy', regex: /(?:^|[^a-z0-9])ip2proxy(?:$|[^a-z0-9])/i },
  { token: 'ip2location', regex: /(?:^|[^a-z0-9])ip2location(?:\.io|\.com)?(?:$|[^a-z0-9])/i },
  { token: 'net.coffee', regex: /(?:^|[^a-z0-9])net[._-]?coffee(?:$|[^a-z0-9])/i },
  { token: 'ippure', regex: /(?:^|[^a-z0-9])ippure(?:$|[^a-z0-9])/i },
  { token: 'ipok', regex: /(?:^|[^a-z0-9])ipok(?:$|[^a-z0-9])/i },
  { token: 'ping0', regex: /(?:^|[^a-z0-9])ping0(?:\.cc)?(?:$|[^a-z0-9])/i },
  { token: 'avastel', regex: /(?:^|[^a-z0-9])avastel(?:[_-]?1d|[_-]?5d)?(?:$|[^a-z0-9])/i },
  { token: 'user_query', regex: /(?:^|[^a-z0-9])(?:user[_-]?query|query[_-]?log|visitor[_-]?traffic)(?:$|[^a-z0-9])/i },
];

/**
 * 检查给定来源、许可或证据字符串是否命中 3.0 禁止进入自有库的商业外部源/非独立线索。
 */
export function findForbiddenOwnLibrarySource(text: string | null | undefined): string | null {
  if (!text || typeof text !== 'string') return null;
  for (const entry of FORBIDDEN_SOURCE_PATTERNS) {
    if (entry.regex.test(text)) {
      return entry.token;
    }
  }
  return null;
}

export function isForbiddenCommercialSource(text: string | null | undefined): boolean {
  return findForbiddenOwnLibrarySource(text) !== null;
}

export function assertAllowedOwnLibrarySource(
  value: string,
  fieldName = 'source'
): void {
  const token = findForbiddenOwnLibrarySource(value);
  if (token) {
    throw new OwnLibraryIsolationError(
      `3.0 isolation violation in ${fieldName}: forbidden external/commercial source "${token}" cannot enter own library`,
      token
    );
  }
}

// ============================================================================
// 4. 防扩散与规范化（3.1：不扩散 /24 或整 ASN，IPv6 按 /64 聚合）
// ============================================================================

export interface NormalizedObservationTarget {
  target: string;
  version: 4 | 6;
  /** IPv6 聚合后的规范 /64；IPv4 为 null */
  aggregatedCidr64: string | null;
}

/**
 * 规范化单条观测目标：
 * - 严禁传入 ASN（如 AS5065）
 * - IPv4 仅允许精确单 IP（或 /32），严禁扩散到 /24 或任意更宽网段
 * - IPv6 统一按 /64 聚合（允许单 IP、/128 或精确 /64，严禁更宽网段如 /48）
 */
export function normalizeObservationTarget(raw: string): NormalizedObservationTarget {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new Error('Observation ip cannot be empty');
  }
  if (/^as\d+$/i.test(trimmed)) {
    throw new Error(
      `Anti-spread violation: cannot store ASN "${trimmed}" in observations; single exit must not spread to an entire ASN`
    );
  }

  const slashIdx = trimmed.indexOf('/');
  if (slashIdx !== -1) {
    const addrPart = trimmed.slice(0, slashIdx);
    const prefix = Number(trimmed.slice(slashIdx + 1));
    if (!Number.isInteger(prefix)) {
      throw new Error(`Invalid CIDR prefix in observation ip: ${trimmed}`);
    }
    const parsed = parseIp(addrPart);
    if (!parsed) {
      throw new Error(`Invalid IP address in observation: ${trimmed}`);
    }
    if (parsed.version === 4) {
      if (prefix !== 32) {
        throw new Error(
          `Anti-spread violation: IPv4 observation "${trimmed}" cannot expand beyond /32 (never spread to /24)`
        );
      }
      return {
        target: parsed.normalized,
        version: 4,
        aggregatedCidr64: null,
      };
    }
    // IPv6: 允许 /128 或 /64，均聚合到 /64；拒绝更宽前缀（< 64）
    if (prefix < 64 || prefix > 128) {
      throw new Error(
        `Anti-spread violation: IPv6 observation "${trimmed}" cannot expand wider than /64`
      );
    }
    return {
      target: parsed.cidr64!,
      version: 6,
      aggregatedCidr64: parsed.cidr64!,
    };
  }

  const parsed = parseIp(trimmed);
  if (!parsed) {
    throw new Error(`Invalid IP address in observation: ${trimmed}`);
  }
  if (parsed.version === 4) {
    return {
      target: parsed.normalized,
      version: 4,
      aggregatedCidr64: null,
    };
  }
  return {
    target: parsed.cidr64!,
    version: 6,
    aggregatedCidr64: parsed.cidr64!,
  };
}

export function extractObservedDayUtc(observedAt: string): string {
  const ms = Date.parse(observedAt);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid observed_at timestamp: ${observedAt}`);
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * 计算 `observations` 唯一键：(normalized_ip_or_v6_64, role, source, observed_day)
 */
export function getObservationDedupKey(
  record: Pick<ObservationRecord, 'ip' | 'role' | 'source' | 'observed_at'>
): string {
  const normalized = normalizeObservationTarget(record.ip);
  const day = extractObservedDayUtc(record.observed_at);
  return `${normalized.target}|${record.role}|${record.source.trim().toLowerCase()}|${day}`;
}

// ============================================================================
// 5. 记录校验与去重聚合
// ============================================================================

const VALID_ROLES = new Set<ObservationRole>(['exit', 'entry', 'open_proxy']);
const VALID_POOL_TYPES = new Set<ObservationPoolType>([
  'dynamic_residential',
  'static_isp',
  'datacenter',
  'vpn_entry',
  'open_proxy',
  'unknown',
]);
const VALID_CURATED_TARGET_TYPES = new Set<CuratedTargetType>(['asn', 'cidr', 'registrant']);
const VALID_CURATED_LISTS = new Set<CuratedListType>([
  'isp_proxy_asn',
  'leasing_entity',
  'vpn_range',
]);
const VALID_CURATED_STATUSES = new Set<CuratedStatus>(['active', 'revoked']);

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export function validateObservationRecord(record: ObservationRecord): ValidationResult {
  const errors: string[] = [];

  if (!record || typeof record !== 'object') {
    return { ok: false, errors: ['Observation record must be an object'] };
  }

  try {
    normalizeObservationTarget(record.ip);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  if (!VALID_ROLES.has(record.role)) {
    errors.push(`Invalid observation role: ${String(record.role)}`);
  }

  if (!record.source || typeof record.source !== 'string' || !record.source.trim()) {
    errors.push('Observation source is required');
  } else {
    const forbidden = findForbiddenOwnLibrarySource(record.source);
    if (forbidden) {
      errors.push(
        `3.0 isolation violation in observation.source: forbidden source "${forbidden}"`
      );
    }
  }

  if (
    !record.source_version ||
    typeof record.source_version !== 'string' ||
    !record.source_version.trim()
  ) {
    errors.push('Observation source_version is required');
  }

  if (!record.batch_id || typeof record.batch_id !== 'string' || !record.batch_id.trim()) {
    errors.push('Observation batch_id is required');
  } else {
    const forbiddenBatch = findForbiddenOwnLibrarySource(record.batch_id);
    if (forbiddenBatch) {
      errors.push(
        `3.0 isolation violation in observation.batch_id: forbidden source "${forbiddenBatch}"`
      );
    }
  }

  if (!VALID_POOL_TYPES.has(record.pool_type)) {
    errors.push(`Invalid observation pool_type: ${String(record.pool_type)}`);
  }

  const obsMs = Date.parse(record.observed_at);
  const expMs = Date.parse(record.expires_at);
  if (!Number.isFinite(obsMs)) {
    errors.push(`Invalid observation observed_at: ${String(record.observed_at)}`);
  }
  if (!Number.isFinite(expMs)) {
    errors.push(`Invalid observation expires_at: ${String(record.expires_at)}`);
  } else if (Number.isFinite(obsMs) && expMs <= obsMs) {
    errors.push('Observation expires_at must be strictly after observed_at');
  }

  // D4: role='exit' 不得对外携带 provider（商业代理池禁止展示代理商名）
  if (record.role === 'exit' && record.provider) {
    errors.push('D4 violation: exit observation must not set public provider name');
  }

  return { ok: errors.length === 0, errors };
}

export function assertValidObservationRecord(record: ObservationRecord): ObservationRecord {
  const res = validateObservationRecord(record);
  if (!res.ok) {
    const first = res.errors[0] || 'Invalid observation record';
    const token =
      findForbiddenOwnLibrarySource(record?.source) ??
      findForbiddenOwnLibrarySource(record?.batch_id);
    if (token) {
      throw new OwnLibraryIsolationError(res.errors.join('; '), token);
    }
    throw new Error(first);
  }
  return record;
}

function isValidCidr(raw: string): boolean {
  const s = raw.trim();
  const slash = s.indexOf('/');
  if (slash === -1) return false;
  const addr = s.slice(0, slash);
  const prefix = Number(s.slice(slash + 1));
  if (!Number.isInteger(prefix) || prefix < 0) return false;
  if (addr.includes(':')) {
    return prefix <= 128 && ipv6ToParts(addr) !== null;
  }
  return prefix <= 32 && ipv4ToInt(addr) !== null;
}

export function parseCuratedAsn(target: string): number | null {
  const m = /^(?:AS)?(\d+)$/i.exec(target.trim());
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isInteger(num) || num <= 0 || num > 0xffffffff) return null;
  return num;
}

export function validateCuratedRangeRecord(record: CuratedRangeRecord): ValidationResult {
  const errors: string[] = [];

  if (!record || typeof record !== 'object') {
    return { ok: false, errors: ['CuratedRangeRecord must be an object'] };
  }

  if (!VALID_CURATED_TARGET_TYPES.has(record.target_type)) {
    errors.push(`Invalid target_type: ${String(record.target_type)}`);
  }

  if (!record.target || typeof record.target !== 'string' || !record.target.trim()) {
    errors.push('Curated target is required');
  } else if (record.target_type === 'asn' && parseCuratedAsn(record.target) === null) {
    errors.push(`Invalid ASN target: ${record.target}`);
  } else if (record.target_type === 'cidr' && !isValidCidr(record.target)) {
    errors.push(`Invalid CIDR target: ${record.target}`);
  }

  if (!VALID_CURATED_LISTS.has(record.list)) {
    errors.push(`Invalid curated list: ${String(record.list)}`);
  }

  if (!record.evidence || typeof record.evidence !== 'string' || !record.evidence.trim()) {
    errors.push('Curated evidence is required');
  } else {
    const forbiddenEvidence = findForbiddenOwnLibrarySource(record.evidence);
    if (forbiddenEvidence) {
      errors.push(
        `3.0 isolation violation in curated.evidence: forbidden external/commercial source "${forbiddenEvidence}"`
      );
    }
  }

  if (!record.license || typeof record.license !== 'string' || !record.license.trim()) {
    errors.push('Curated license is required');
  } else {
    const forbiddenLicense = findForbiddenOwnLibrarySource(record.license);
    if (forbiddenLicense) {
      errors.push(
        `3.0 isolation violation in curated.license: forbidden external/commercial source "${forbiddenLicense}"`
      );
    }
  }

  if (!record.reviewer || typeof record.reviewer !== 'string' || !record.reviewer.trim()) {
    errors.push('Curated reviewer is required');
  }

  const addedMs = Date.parse(record.added_at);
  const dueMs = parseDueEndMs(record.review_due);
  if (!Number.isFinite(addedMs)) {
    errors.push(`Invalid added_at: ${String(record.added_at)}`);
  }
  if (!Number.isFinite(dueMs)) {
    errors.push(`Invalid review_due: ${String(record.review_due)}`);
  } else if (Number.isFinite(addedMs) && dueMs < addedMs) {
    errors.push('Curated review_due cannot be earlier than added_at');
  }

  if (!VALID_CURATED_STATUSES.has(record.status)) {
    errors.push(`Invalid curated status: ${String(record.status)}`);
  }
  if (
    record.status === 'revoked' &&
    (!record.revoke_reason || !record.revoke_reason.trim())
  ) {
    errors.push('Revoked curated record must include non-empty revoke_reason');
  }

  return { ok: errors.length === 0, errors };
}

export function assertValidCuratedRangeRecord(
  record: CuratedRangeRecord
): CuratedRangeRecord {
  const res = validateCuratedRangeRecord(record);
  if (!res.ok) {
    const token =
      findForbiddenOwnLibrarySource(record?.evidence) ??
      findForbiddenOwnLibrarySource(record?.license);
    if (token) {
      throw new OwnLibraryIsolationError(res.errors.join('; '), token);
    }
    throw new Error(res.errors.join('; '));
  }
  return record;
}

/**
 * 校验并按唯一键 `(normalized_ip_or_v6_64, role, source, observed_day)` 去重 `observations`。
 * 同一天重复写入只保留 1 条（保留当日最新 observed_at）。
 */
export function deduplicateObservations(
  records: readonly ObservationRecord[]
): ObservationRecord[] {
  const byKey = new Map<string, ObservationRecord>();
  for (const raw of records) {
    assertValidObservationRecord(raw);
    const normalized = normalizeObservationTarget(raw.ip);
    const candidate: ObservationRecord = {
      ...raw,
      ip: normalized.target,
    };
    const key = getObservationDedupKey(candidate);
    const existing = byKey.get(key);
    if (!existing || Date.parse(candidate.observed_at) >= Date.parse(existing.observed_at)) {
      byKey.set(key, candidate);
    }
  }
  return Array.from(byKey.values());
}

// ============================================================================
// 6. 公开派生导出投影（3.1：彻底剥离 vendor_id、原始证据与商业缓存）
// ============================================================================

const FORBIDDEN_PUBLIC_KEYS = new Set([
  'vendor_id',
  'vendorId',
  'evidence',
  'reviewer',
  'revoke_reason',
  'revokeReason',
  'batch_id',
  'batchId',
  'hostname',
]);

/**
 * 将内部 `observations` 与 `curated_ranges` 投影为可安全公开发布的派生对象：
 * - 仅保留允许公开的派生字段；
 * - 彻底剥离 `vendor_id`、`batch_id`、`hostname`、`evidence`、`reviewer`、`revoke_reason`；
 * - 剔除已过期的 `observations`、已超过 `review_due` 降为 `needs_review` 或 `revoked` 的人工名单；
 * - `role='exit'` 绝不暴露代理商名或内部编号。
 */
export function projectPublicOwnLibrary(input: {
  observations?: readonly ObservationRecord[];
  curatedRanges?: readonly CuratedRangeRecord[];
  now?: Date | string | number;
  generatedAt?: string;
}): PublicOwnLibraryDerived {
  const nowMs = toTimestampMs(input.now);
  const generatedAt = input.generatedAt ?? new Date(nowMs).toISOString();

  const dedupedObs = deduplicateObservations(input.observations ?? []);

  const vpnByTarget = new Map<string, PublicVpnEntryItem>();
  const openProxyByTarget = new Map<string, PublicOpenProxyItem>();

  for (const obs of dedupedObs) {
    if (isObservationExpired(obs, nowMs)) continue;
    const normalized = normalizeObservationTarget(obs.ip);

    if (obs.role === 'entry') {
      const prev = vpnByTarget.get(normalized.target);
      if (!prev || Date.parse(obs.observed_at) >= Date.parse(prev.observedAt)) {
        vpnByTarget.set(normalized.target, {
          target: normalized.target,
          version: normalized.version,
          // 严禁读取 obs.vendor_id；仅透出公开主机名目录的品牌名
          provider: obs.provider ? obs.provider.trim() : null,
          observedAt: obs.observed_at,
          expiresAt: obs.expires_at,
          source: obs.source,
        });
      }
    } else if (obs.role === 'open_proxy') {
      const prev = openProxyByTarget.get(normalized.target);
      if (!prev || Date.parse(obs.observed_at) >= Date.parse(prev.observedAt)) {
        openProxyByTarget.set(normalized.target, {
          target: normalized.target,
          version: normalized.version,
          observedAt: obs.observed_at,
          expiresAt: obs.expires_at,
          source: obs.source,
        });
      }
    }
    // role === 'exit' 暂缓上线（D5），且绝不携带 vendor_id 泄露至公开包
  }

  const publicCurated: PublicCuratedRangeItem[] = [];
  for (const raw of input.curatedRanges ?? []) {
    assertValidCuratedRangeRecord(raw);
    if (!isCuratedRecordActive(raw, nowMs)) continue;
    publicCurated.push({
      target_type: raw.target_type,
      target: raw.target.trim(),
      list: raw.list,
      license: raw.license.trim(),
      added_at: raw.added_at,
      review_due: raw.review_due,
    });
  }

  const derived: PublicOwnLibraryDerived = {
    version: 1,
    generatedAt,
    vpnEntries: Array.from(vpnByTarget.values()).sort((a, b) =>
      a.target.localeCompare(b.target)
    ),
    openProxies: Array.from(openProxyByTarget.values()).sort((a, b) =>
      a.target.localeCompare(b.target)
    ),
    curated: publicCurated.sort((a, b) =>
      `${a.list}:${a.target_type}:${a.target}`.localeCompare(
        `${b.list}:${b.target_type}:${b.target}`
      )
    ),
  };

  assertPublicOwnLibrarySanitized(derived);
  return derived;
}

/**
 * 递归审查公开派生对象，确保绝不含内部敏感字段键名或 3.0 禁止的商业源标识。
 */
export function assertPublicOwnLibrarySanitized(payload: unknown): void {
  const visit = (node: unknown, pathLabel: string) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      const forbidden = findForbiddenOwnLibrarySource(node);
      if (forbidden) {
        throw new OwnLibraryIsolationError(
          `Sanitization failed at ${pathLabel}: forbidden external source "${forbidden}"`,
          forbidden
        );
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${pathLabel}[${idx}]`));
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (FORBIDDEN_PUBLIC_KEYS.has(k)) {
          throw new Error(
            `Sanitization failed at ${pathLabel}.${k}: internal field "${k}" must not appear in public export`
          );
        }
        visit(v, `${pathLabel}.${k}`);
      }
    }
  };
  visit(payload, 'root');
}

// ============================================================================
// 7. 运行时只读查询（供 DatasetStore 与评分器调用）
// ============================================================================

interface CompiledCidrV4 {
  start: number;
  end: number;
  item: PublicCuratedRangeItem;
}

interface CompiledCidrV6 {
  start: bigint;
  end: bigint;
  item: PublicCuratedRangeItem;
}

export interface OwnLibraryRuntimeIndex {
  vpnEntriesV4: Map<string, PublicVpnEntryItem>;
  vpnEntriesV6: Map<string, PublicVpnEntryItem>;
  openProxiesV4: Map<string, PublicOpenProxyItem>;
  openProxiesV6: Map<string, PublicOpenProxyItem>;
  curatedIspProxyAsns: Map<number, PublicCuratedRangeItem>;
  curatedVpnCidrsV4: CompiledCidrV4[];
  curatedVpnCidrsV6: CompiledCidrV6[];
  curatedLeasingEntities: PublicCuratedRangeItem[];
}

const U128_MASK = (1n << 128n) - 1n;

function compileCidrV4(cidr: string): { start: number; end: number } | null {
  const slash = cidr.indexOf('/');
  if (slash === -1) return null;
  const ip = ipv4ToInt(cidr.slice(0, slash));
  const prefix = Number(cidr.slice(slash + 1));
  if (ip === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  if (prefix === 0) return { start: 0, end: 0xffffffff };
  const mask = (~((1 << (32 - prefix)) - 1)) >>> 0;
  const start = (ip & mask) >>> 0;
  const end = (start | (~mask >>> 0)) >>> 0;
  return { start, end };
}

function compileCidrV6(cidr: string): { start: bigint; end: bigint } | null {
  const slash = cidr.indexOf('/');
  if (slash === -1) return null;
  const parts = ipv6ToParts(cidr.slice(0, slash));
  const prefix = Number(cidr.slice(slash + 1));
  if (!parts || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) return null;
  const full = (parts.hi << 64n) | parts.lo;
  if (prefix === 128) return { start: full, end: full };
  if (prefix === 0) return { start: 0n, end: U128_MASK };
  const hostBits = BigInt(128 - prefix);
  const mask = (U128_MASK << hostBits) & U128_MASK;
  const start = full & mask;
  const end = start | ((1n << hostBits) - 1n);
  return { start, end };
}

/**
 * 获取随仓库提交的受控人工名单单一真源（src/data/curated-ranges.json）。
 */
export function getBundledCuratedRanges(): readonly CuratedRangeRecord[] {
  const raw = bundledCuratedRangesJson as unknown;
  if (Array.isArray(raw)) {
    return raw as CuratedRangeRecord[];
  }
  if (raw && typeof raw === 'object' && Array.isArray((raw as { records?: unknown }).records)) {
    return (raw as { records: CuratedRangeRecord[] }).records;
  }
  return [];
}

/**
 * 从公开派生 JSON（`own-library-public.json`）与/或内置受控人工名单构建内存只读索引。
 */
export function buildOwnLibraryRuntimeIndex(
  publicData?: PublicOwnLibraryDerived | null,
  fallbackCurated: readonly CuratedRangeRecord[] = getBundledCuratedRanges()
): OwnLibraryRuntimeIndex {
  const vpnEntriesV4 = new Map<string, PublicVpnEntryItem>();
  const vpnEntriesV6 = new Map<string, PublicVpnEntryItem>();
  const openProxiesV4 = new Map<string, PublicOpenProxyItem>();
  const openProxiesV6 = new Map<string, PublicOpenProxyItem>();
  const curatedIspProxyAsns = new Map<number, PublicCuratedRangeItem>();
  const curatedVpnCidrsV4: CompiledCidrV4[] = [];
  const curatedVpnCidrsV6: CompiledCidrV6[] = [];
  const curatedLeasingEntities: PublicCuratedRangeItem[] = [];

  if (publicData) {
    assertPublicOwnLibrarySanitized(publicData);
    for (const item of publicData.vpnEntries ?? []) {
      try {
        const norm = normalizeObservationTarget(item.target);
        const normalizedItem: PublicVpnEntryItem = {
          ...item,
          target: norm.target,
          version: norm.version,
        };
        if (norm.version === 4) {
          vpnEntriesV4.set(norm.target, normalizedItem);
        } else {
          vpnEntriesV6.set(norm.target, normalizedItem);
        }
      } catch {
        // 忽略非法或试图扩散网段的脏条目
      }
    }
    for (const item of publicData.openProxies ?? []) {
      try {
        const norm = normalizeObservationTarget(item.target);
        const normalizedItem: PublicOpenProxyItem = {
          ...item,
          target: norm.target,
          version: norm.version,
        };
        if (norm.version === 4) {
          openProxiesV4.set(norm.target, normalizedItem);
        } else {
          openProxiesV6.set(norm.target, normalizedItem);
        }
      } catch {
        // 忽略非法或试图扩散网段的脏条目
      }
    }
  }

  const curatedItems: PublicCuratedRangeItem[] = [];
  if (publicData && Array.isArray(publicData.curated)) {
    curatedItems.push(...publicData.curated);
  } else {
    for (const rec of fallbackCurated) {
      if (rec.status !== 'active') continue;
      if (!validateCuratedRangeRecord(rec).ok) continue;
      curatedItems.push({
        target_type: rec.target_type,
        target: rec.target.trim(),
        list: rec.list,
        license: rec.license.trim(),
        added_at: rec.added_at,
        review_due: rec.review_due,
      });
    }
  }

  for (const item of curatedItems) {
    if (item.list === 'isp_proxy_asn' && item.target_type === 'asn') {
      const asnNum = parseCuratedAsn(item.target);
      if (asnNum !== null) {
        curatedIspProxyAsns.set(asnNum, item);
      }
    } else if (item.list === 'vpn_range' && item.target_type === 'cidr') {
      if (item.target.includes(':')) {
        const compiled = compileCidrV6(item.target);
        if (compiled) curatedVpnCidrsV6.push({ ...compiled, item });
      } else {
        const compiled = compileCidrV4(item.target);
        if (compiled) curatedVpnCidrsV4.push({ ...compiled, item });
      }
    } else if (item.list === 'leasing_entity' && item.target_type === 'registrant') {
      curatedLeasingEntities.push(item);
    }
  }

  return {
    vpnEntriesV4,
    vpnEntriesV6,
    openProxiesV4,
    openProxiesV6,
    curatedIspProxyAsns,
    curatedVpnCidrsV4,
    curatedVpnCidrsV6,
    curatedLeasingEntities,
  };
}

function isPublicCuratedItemActive(
  item: Pick<PublicCuratedRangeItem, 'review_due'>,
  nowMs: number
): boolean {
  const dueMs = parseDueEndMs(item.review_due);
  return Number.isFinite(dueMs) && nowMs <= dueMs;
}

/**
 * 运行时只读查询：
 * - IPv4 按精确 `/32` 匹配 VPN 入口与公开代理（绝不扩散至 `/24`）
 * - IPv6 按 `/64` 匹配 VPN 入口与公开代理
 * - ASN 按活跃且未超 `review_due` 的 `curatedIspProxyAsns` 匹配
 * - 所有条目在查询时二次检查 `expiresAt` / `review_due`，过期即刻失效
 */
export function lookupOwnLibrary(
  index: OwnLibraryRuntimeIndex,
  parsed: ParsedIp,
  asn: number | null,
  now?: Date | string | number
): OwnLibraryLookupResult | null {
  const nowMs = toTimestampMs(now);
  let vpnEntry: OwnLibraryLookupResult['vpnEntry'] = null;
  let openProxy: OwnLibraryLookupResult['openProxy'] = null;
  let curatedIspProxyAsn: OwnLibraryLookupResult['curatedIspProxyAsn'] = null;

  if (parsed.version === 4) {
    const vpnHit = index.vpnEntriesV4.get(parsed.normalized);
    if (vpnHit && !isObservationExpired(vpnHit, nowMs)) {
      vpnEntry = {
        matched: true,
        provider: vpnHit.provider,
        observedAt: vpnHit.observedAt,
      };
    } else if (parsed.ipv4Int !== null && index.curatedVpnCidrsV4.length > 0) {
      const target = parsed.ipv4Int >>> 0;
      for (const c of index.curatedVpnCidrsV4) {
        if (
          target >= c.start &&
          target <= c.end &&
          isPublicCuratedItemActive(c.item, nowMs)
        ) {
          vpnEntry = {
            matched: true,
            provider: null,
            observedAt: c.item.added_at,
          };
          break;
        }
      }
    }

    const proxyHit = index.openProxiesV4.get(parsed.normalized);
    if (proxyHit && !isObservationExpired(proxyHit, nowMs)) {
      openProxy = {
        matched: true,
        observedAt: proxyHit.observedAt,
        source: proxyHit.source,
      };
    }
  } else if (parsed.version === 6 && parsed.cidr64) {
    const vpnHit = index.vpnEntriesV6.get(parsed.cidr64);
    if (vpnHit && !isObservationExpired(vpnHit, nowMs)) {
      vpnEntry = {
        matched: true,
        provider: vpnHit.provider,
        observedAt: vpnHit.observedAt,
      };
    } else if (
      parsed.ipv6Hi !== null &&
      parsed.ipv6Lo !== null &&
      index.curatedVpnCidrsV6.length > 0
    ) {
      const full = (parsed.ipv6Hi << 64n) | parsed.ipv6Lo;
      for (const c of index.curatedVpnCidrsV6) {
        if (
          full >= c.start &&
          full <= c.end &&
          isPublicCuratedItemActive(c.item, nowMs)
        ) {
          vpnEntry = {
            matched: true,
            provider: null,
            observedAt: c.item.added_at,
          };
          break;
        }
      }
    }

    const proxyHit = index.openProxiesV6.get(parsed.cidr64);
    if (proxyHit && !isObservationExpired(proxyHit, nowMs)) {
      openProxy = {
        matched: true,
        observedAt: proxyHit.observedAt,
        source: proxyHit.source,
      };
    }
  }

  if (typeof asn === 'number' && Number.isInteger(asn) && asn > 0) {
    const curatedAsn = index.curatedIspProxyAsns.get(asn);
    if (curatedAsn && isPublicCuratedItemActive(curatedAsn, nowMs)) {
      curatedIspProxyAsn = {
        matched: true,
        entry: curatedAsn.target,
        source: curatedAsn.license,
      };
    }
  }

  if (!vpnEntry && !openProxy && !curatedIspProxyAsn) {
    return null;
  }
  return {
    vpnEntry,
    openProxy,
    curatedIspProxyAsn,
  };
}

function normalizeOrgTokens(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesOrgWordBoundary(haystackNorm: string, needleNorm: string): boolean {
  if (!haystackNorm || !needleNorm) return false;
  const re = new RegExp(`(?:^| )${escapeRegex(needleNorm)}(?:$| )`);
  return re.test(haystackNorm);
}

/**
 * 匹配已核验、处于有效复核期内的租赁主体人工名单（Plan B §3.4 / D3 ②）。
 * 供评分器在判断直属登记主体是否为“运营商网络 · 疑似转租”时调用。
 */
export function matchCuratedLeasingEntity(
  name: string | null | undefined,
  now?: Date | string | number,
  records: readonly CuratedRangeRecord[] = getBundledCuratedRanges()
): CuratedLeasingEntityMatch | null {
  if (!name || typeof name !== 'string' || !name.trim()) return null;
  const normalizedInput = normalizeOrgTokens(name);
  if (!normalizedInput) return null;

  for (const record of records) {
    if (record.list !== 'leasing_entity' || record.target_type !== 'registrant') {
      continue;
    }
    if (!isCuratedRecordActive(record, now)) {
      continue;
    }
    if (!validateCuratedRangeRecord(record).ok) {
      continue;
    }
    const normalizedTarget = normalizeOrgTokens(record.target);
    if (matchesOrgWordBoundary(normalizedInput, normalizedTarget)) {
      return {
        matched: true,
        target: record.target.trim(),
        license: record.license.trim(),
        addedAt: record.added_at,
        reviewDue: record.review_due,
      };
    }
  }

  return null;
}
