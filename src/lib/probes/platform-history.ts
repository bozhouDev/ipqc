/**
 * 分平台本地出口 IP 稳定性记录与跳变风险评估（纯浏览器 localStorage，零服务端上报）
 *
 * 隐私与合规原则：
 * - 所有记录仅存于浏览器本地 localStorage，拒绝写入私网/回环/非法 IP；
 * - 区分机房频繁切换与住宅宽带同地区正常动态轮换，绝不恐吓正常住宅用户；
 * - 绝不出现「能用」「露馅」「真实出口」及任何代理客户端名称。
 */

import { isPublicIp, normalizeCountryCode } from './utils';

export type TrackedPlatform = 'claude' | 'chatgpt' | 'gemini';

export interface PlatformExitRecord {
  ip: string;
  countryCode: string | null;
  countryName: string | null;
  ipType: string | null;
  asn: number | null;
  firstSeenAt: number;
  lastSeenAt: number;
  hits: number;
}

export interface PlatformStabilitySummary {
  platform: TrackedPlatform;
  records: PlatformExitRecord[];
  uniqueIps7d: number;
  uniqueCountries7d: number;
  hoppingRisk: 'none' | 'moderate' | 'high';
  summary: string;
}

export interface PlatformExitInput {
  ip: string;
  countryCode?: string | null;
  countryName?: string | null;
  ipType?: string | null;
  asn?: number | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const PLATFORM_HISTORY_STORAGE_KEY = 'ipqc:platform-exit-history:v1';
export const MAX_PLATFORM_RECORDS = 8;
export const PLATFORM_STABILITY_WINDOW_MS = 7 * 86400_000;

type PlatformHistoryStore = Partial<Record<TrackedPlatform, PlatformExitRecord[]>>;

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function isValidExitRecord(item: unknown): item is PlatformExitRecord {
  if (!item || typeof item !== 'object') return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec.ip === 'string' &&
    isPublicIp(rec.ip) &&
    typeof rec.firstSeenAt === 'number' &&
    Number.isFinite(rec.firstSeenAt) &&
    typeof rec.lastSeenAt === 'number' &&
    Number.isFinite(rec.lastSeenAt) &&
    typeof rec.hits === 'number' &&
    Number.isFinite(rec.hits) &&
    rec.hits >= 1
  );
}

function sanitizeRecord(rec: PlatformExitRecord): PlatformExitRecord {
  return {
    ip: rec.ip.trim(),
    countryCode: normalizeCountryCode(rec.countryCode),
    countryName: typeof rec.countryName === 'string' && rec.countryName.trim() ? rec.countryName.trim() : null,
    ipType: typeof rec.ipType === 'string' && rec.ipType.trim() ? rec.ipType.trim() : null,
    asn: typeof rec.asn === 'number' && Number.isFinite(rec.asn) ? rec.asn : null,
    firstSeenAt: rec.firstSeenAt,
    lastSeenAt: rec.lastSeenAt,
    hits: Math.max(1, Math.floor(rec.hits)),
  };
}

function readStore(storage: StorageLike | null): PlatformHistoryStore {
  if (!storage) return {};
  try {
    const raw = storage.getItem(PLATFORM_HISTORY_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const obj = parsed as Record<string, unknown>;
    const store: PlatformHistoryStore = {};
    const platforms: TrackedPlatform[] = ['claude', 'chatgpt', 'gemini'];
    for (const p of platforms) {
      const list = obj[p];
      if (Array.isArray(list)) {
        store[p] = list
          .filter(isValidExitRecord)
          .map(sanitizeRecord)
          .slice(0, MAX_PLATFORM_RECORDS);
      }
    }
    return store;
  } catch {
    return {};
  }
}

function writeStore(store: PlatformHistoryStore, storage: StorageLike | null): void {
  if (!storage) return;
  try {
    storage.setItem(PLATFORM_HISTORY_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // 隐私模式或存储配额溢出时静默降级
  }
}

/**
 * 只读读取指定平台最近一条本地出口记录（不写入存储，供「与上次对比」使用）。
 */
export function peekLatestPlatformExit(
  platform: TrackedPlatform,
  storage: StorageLike | null = getDefaultStorage(),
): PlatformExitRecord | null {
  const store = readStore(storage);
  const records = store[platform] ?? [];
  return records[0] ?? null;
}

/**
 * 记录一次平台出口观察结果到浏览器本地存储。
 *
 * - 拒绝私网、回环、保留及非法 IP；
 * - 若顶部记录与本次 IP 相同，则原地合并更新 `lastSeenAt` 并递增 `hits`；
 * - 每个平台最多保留 8 条记录。
 */
export function recordPlatformExit(
  platform: TrackedPlatform,
  entry: PlatformExitInput,
  now: number = Date.now(),
  storage: StorageLike | null = getDefaultStorage(),
): PlatformExitRecord[] {
  const store = readStore(storage);
  const existing = store[platform] ?? [];

  const candidateIp = typeof entry?.ip === 'string' ? entry.ip.trim() : '';
  if (!isPublicIp(candidateIp)) {
    return existing;
  }

  const timestamp = Number.isFinite(now) ? now : Date.now();
  const normalizedCountry = normalizeCountryCode(entry.countryCode);
  const cleanCountryName =
    typeof entry.countryName === 'string' && entry.countryName.trim()
      ? entry.countryName.trim()
      : null;
  const cleanIpType =
    typeof entry.ipType === 'string' && entry.ipType.trim()
      ? entry.ipType.trim()
      : null;
  const cleanAsn =
    typeof entry.asn === 'number' && Number.isFinite(entry.asn)
      ? entry.asn
      : null;

  let nextRecords: PlatformExitRecord[];
  const top = existing[0];

  if (top && top.ip.toLowerCase() === candidateIp.toLowerCase()) {
    const merged: PlatformExitRecord = {
      ip: top.ip,
      countryCode: normalizedCountry ?? top.countryCode,
      countryName: cleanCountryName ?? top.countryName,
      ipType: cleanIpType ?? top.ipType,
      asn: cleanAsn ?? top.asn,
      firstSeenAt: Math.min(top.firstSeenAt, timestamp),
      lastSeenAt: Math.max(top.lastSeenAt, timestamp),
      hits: top.hits + 1,
    };
    nextRecords = [merged, ...existing.slice(1)];
  } else {
    const created: PlatformExitRecord = {
      ip: candidateIp,
      countryCode: normalizedCountry,
      countryName: cleanCountryName,
      ipType: cleanIpType,
      asn: cleanAsn,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
      hits: 1,
    };
    nextRecords = [created, ...existing].slice(0, MAX_PLATFORM_RECORDS);
  }

  store[platform] = nextRecords;
  writeStore(store, storage);
  return nextRecords;
}

/**
 * 纯函数：根据近 7 天出口记录评估该平台的出口稳定性与跳变风险。
 */
export function evaluatePlatformStability(
  platform: TrackedPlatform,
  records: PlatformExitRecord[],
  isDatacenter: boolean = false,
  now: number = Date.now(),
): PlatformStabilitySummary {
  const timestamp = Number.isFinite(now) ? now : Date.now();
  const windowStart = timestamp - PLATFORM_STABILITY_WINDOW_MS;

  const validRecords = Array.isArray(records)
    ? records.filter(isValidExitRecord).map(sanitizeRecord)
    : [];

  const recentRecords = validRecords.filter((rec) => rec.lastSeenAt >= windowStart);

  const uniqueIps = new Set<string>();
  const uniqueCountries = new Set<string>();

  for (const rec of recentRecords) {
    uniqueIps.add(rec.ip.toLowerCase());
    if (rec.countryCode) {
      uniqueCountries.add(rec.countryCode);
    }
  }

  const uniqueIps7d = uniqueIps.size;
  const uniqueCountries7d = uniqueCountries.size;

  let hoppingRisk: PlatformStabilitySummary['hoppingRisk'] = 'none';
  if (uniqueCountries7d >= 3 || (isDatacenter && uniqueIps7d >= 3)) {
    hoppingRisk = 'high';
  } else if (
    uniqueCountries7d === 2 ||
    (isDatacenter && uniqueIps7d === 2) ||
    uniqueIps7d >= 4
  ) {
    hoppingRisk = 'moderate';
  }

  let summary: string;
  if (recentRecords.length === 0) {
    summary = '近 7 天暂无本地出口记录，后续检测将在浏览器本地自动累计稳定性参考。';
  } else if (hoppingRisk === 'high') {
    if (uniqueCountries7d >= 3) {
      summary = `近 7 天观察到 ${uniqueIps7d} 个出口 IP，跨越 ${uniqueCountries7d} 个国家/地区，频繁跨区切换会提高网络侧异常信号。`;
    } else {
      summary = `近 7 天在数据中心/机房网络下观察到 ${uniqueIps7d} 个不同出口 IP，频繁切换机房出口容易触发风控校验。`;
    }
  } else if (hoppingRisk === 'moderate') {
    if (uniqueCountries7d === 2) {
      summary = `近 7 天观察到 ${uniqueIps7d} 个出口 IP、跨 ${uniqueCountries7d} 个国家/地区，出口地区存在变动，建议尽量保持常用地区稳定。`;
    } else if (isDatacenter && uniqueIps7d === 2) {
      summary = `近 7 天在数据中心/机房网络下观察到 ${uniqueIps7d} 个不同出口 IP，存在一定切换频率，建议尽量保持固定出口。`;
    } else {
      summary = `近 7 天观察到 ${uniqueIps7d} 个不同出口 IP，出口地址变动较频，建议留意网络稳定性。`;
    }
  } else if (!isDatacenter && uniqueIps7d >= 2 && uniqueIps7d <= 3 && uniqueCountries7d <= 1) {
    summary = `近 7 天在同一地区内观察到 ${uniqueIps7d} 个不同出口 IP；住宅宽带同地区动态轮换属正常现象。`;
  } else if (uniqueIps7d === 1) {
    summary = '近 7 天仅观察到 1 个出口 IP，出口地址保持稳定。';
  } else {
    summary = `近 7 天观察到 ${uniqueIps7d} 个出口 IP，出口整体保持稳定。`;
  }

  return {
    platform,
    records: validRecords,
    uniqueIps7d,
    uniqueCountries7d,
    hoppingRisk,
    summary,
  };
}

/**
 * 从浏览器本地存储读取指定平台的出口历史并评估 7 天稳定性。
 */
export function readPlatformStability(
  platform: TrackedPlatform,
  isDatacenter: boolean = false,
  now: number = Date.now(),
  storage: StorageLike | null = getDefaultStorage(),
): PlatformStabilitySummary {
  const store = readStore(storage);
  const records = store[platform] ?? [];
  return evaluatePlatformStability(platform, records, isDatacenter, now);
}

/**
 * 清空指定平台或全部平台的本地出口稳定性历史。
 */
export function clearPlatformHistory(
  platform?: TrackedPlatform,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    if (!platform) {
      storage.removeItem(PLATFORM_HISTORY_STORAGE_KEY);
      return;
    }
    const store = readStore(storage);
    delete store[platform];
    if (Object.keys(store).length === 0) {
      storage.removeItem(PLATFORM_HISTORY_STORAGE_KEY);
    } else {
      writeStore(store, storage);
    }
  } catch {
    // 忽略存储异常
  }
}
