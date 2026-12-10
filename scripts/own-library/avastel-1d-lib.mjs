#!/usr/bin/env node
/**
 * avastel 1 天名单（MIT）最近 7 天并集维护与独立二进制索引编解码库。
 *
 * 硬规则（Plan B §2.2）：
 * 1. 仅写入独立产物 `avastel-1d.bin`（magic = 'IPQA'），绝不复用 5 天名单的 `BOT_PROXY` 标记。
 * 2. `lastObserved` 严格按上游快照日期（YYYY-MM-DD）记录，重复下载同一份快照绝不续期。
 * 3. 保留最近 7 天（含基准日共 7 个自然日）的并集，超过 7 天的条目自动淘汰。
 */

import crypto from 'node:crypto';

export const AVASTEL_1D_MAGIC = 'IPQA';
export const AVASTEL_1D_WINDOW_DAYS = 7;

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEADER_DATE_RE =
  /^#\s*(?:last\s+update|updated(?:\s+at)?|snapshot\s+date|date)\s*:\s*(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/i;

function align4(n) {
  return (n + 3) & ~3;
}

export function isValidIsoDay(day) {
  if (typeof day !== 'string' || !ISO_DAY_RE.test(day)) return false;
  const ts = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ts)) return false;
  return new Date(ts).toISOString().slice(0, 10) === day;
}

export function diffDaysUtc(refDay, targetDay) {
  if (!isValidIsoDay(refDay) || !isValidIsoDay(targetDay)) {
    return Number.POSITIVE_INFINITY;
  }
  const refMs = Date.parse(`${refDay}T00:00:00Z`);
  const targetMs = Date.parse(`${targetDay}T00:00:00Z`);
  return Math.round((refMs - targetMs) / 86_400_000);
}

export function ipv4ToIntStrict(ip) {
  const m = IPV4_RE.exec(String(ip || '').trim());
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (
    a > 255 ||
    b > 255 ||
    c > 255 ||
    d > 255 ||
    (m[1].length > 1 && m[1].startsWith('0')) ||
    (m[2].length > 1 && m[2].startsWith('0')) ||
    (m[3].length > 1 && m[3].startsWith('0')) ||
    (m[4].length > 1 && m[4].startsWith('0'))
  ) {
    return null;
  }
  return (((a << 24) >>> 0) + (b << 16) + (c << 8) + d) >>> 0;
}

export function parseAvastel1dHeaderDate(line) {
  if (typeof line !== 'string') return null;
  const m = HEADER_DATE_RE.exec(line.trim());
  if (!m) return null;
  return isValidIsoDay(m[1]) ? m[1] : null;
}

export function parseHttpDateToIsoDay(headerVal) {
  if (!headerVal || typeof headerVal !== 'string') return null;
  const ts = Date.parse(headerVal);
  if (!Number.isFinite(ts)) return null;
  const day = new Date(ts).toISOString().slice(0, 10);
  return isValidIsoDay(day) ? day : null;
}

/**
 * 解析 avastel 1 天名单文本，提取：
 * - 上游快照日期（严格来自文件头 `# Last update:` / HTTP Last-Modified / 上游提交日期，绝不用本机当前日期伪造）
 * - 内容 SHA-256（用于识别无变更的重复下载）
 * - IPv4 整数集合与 IPv6 规范字符串集合
 * @param {string} text
 * @param {{ httpLastModified?: string | null; fallbackUpstreamDate?: string | null }} [options]
 */
export function parseAvastel1dText(
  text,
  { httpLastModified = null, fallbackUpstreamDate = null } = {}
) {
  const hash = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  let headerDate = null;
  let headerTimestamp = null;
  const ipv4Set = new Set();
  const ipv6Set = new Set();

  const lines = String(text || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const s = rawLine.trim();
    if (!s) continue;
    if (s.startsWith('#')) {
      if (!headerDate) {
        const parsed = parseAvastel1dHeaderDate(s);
        if (parsed) {
          headerDate = parsed;
          const colonIdx = s.indexOf(':');
          headerTimestamp = colonIdx !== -1 ? s.slice(colonIdx + 1).trim() : parsed;
        }
      }
      continue;
    }
    if (s.toLowerCase().startsWith('ip_address')) continue;

    const first = s.split(';')[0].trim();
    if (!first || first.includes('/')) continue;

    if (first.includes(':')) {
      ipv6Set.add(first.toLowerCase());
    } else {
      const ipInt = ipv4ToIntStrict(first);
      if (ipInt !== null) {
        ipv4Set.add(ipInt);
      }
    }
  }

  const normalizedFallback =
    fallbackUpstreamDate && isValidIsoDay(String(fallbackUpstreamDate).slice(0, 10))
      ? String(fallbackUpstreamDate).slice(0, 10)
      : null;

  const snapshotDate =
    headerDate || parseHttpDateToIsoDay(httpLastModified) || normalizedFallback || null;

  return {
    snapshotDate,
    upstreamTimestamp: headerTimestamp,
    sha256: hash,
    ipv4s: Array.from(ipv4Set),
    ipv6s: Array.from(ipv6Set),
  };
}

/**
 * 编码独立 `avastel-1d.bin`（magic='IPQA'），与 `src/lib/datasets/binary-format.ts` 完全同构。
 */
export function encodeAvastel1dBinary(ipToDateMap) {
  const dedup = new Map();
  for (const [ipInt, day] of ipToDateMap.entries()) {
    if (!isValidIsoDay(day)) {
      throw new Error(`Invalid avastel 1d date: ${day}`);
    }
    const key = ipInt >>> 0;
    const prev = dedup.get(key);
    if (!prev || day > prev) {
      dedup.set(key, day);
    }
  }

  const dates = Array.from(new Set(dedup.values())).sort();
  if (dates.length > 255) {
    throw new Error(`Avastel1d binary supports at most 255 dates, got ${dates.length}`);
  }
  const dateIdxByDay = new Map(dates.map((d, idx) => [d, idx]));
  const sortedIps = Array.from(dedup.keys()).sort((a, b) => a - b);
  const ipCount = sortedIps.length;
  const ips = new Uint32Array(ipCount);
  const dateIndices = new Uint8Array(ipCount);
  for (let i = 0; i < ipCount; i++) {
    const ip = sortedIps[i];
    ips[i] = ip;
    dateIndices[i] = dateIdxByDay.get(dedup.get(ip));
  }

  const dateTableBuf = Buffer.from(JSON.stringify(dates), 'utf8');
  const offIps = 24;
  const offDateIdx = offIps + ipCount * 4;
  const offDateTable = align4(offDateIdx + ipCount);
  const totalBytes = offDateTable + dateTableBuf.byteLength;

  const buf = Buffer.alloc(totalBytes);
  buf.write(AVASTEL_1D_MAGIC, 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(ipCount, 8);
  buf.writeUInt32LE(dates.length, 12);
  buf.writeUInt32LE(dateTableBuf.byteLength, 16);
  buf.writeUInt32LE(0, 20);

  const ab = buf.buffer;
  const base = buf.byteOffset;
  new Uint32Array(ab, base + offIps, ipCount).set(ips);
  new Uint8Array(ab, base + offDateIdx, ipCount).set(dateIndices);
  dateTableBuf.copy(buf, offDateTable);
  return buf;
}

/**
 * 解码已有 `avastel-1d.bin` 为 Map<uint32, 'YYYY-MM-DD'>，供跨日滚动合并复用。
 */
export function decodeAvastel1dBinaryToMap(raw) {
  if (!Buffer.isBuffer(raw) || raw.byteLength < 24 || raw.toString('ascii', 0, 4) !== AVASTEL_1D_MAGIC) {
    throw new Error('Invalid avastel-1d.bin binary header');
  }
  const version = raw.readUInt32LE(4);
  if (version !== 1) {
    throw new Error(`Unsupported avastel-1d.bin version: ${version}`);
  }
  const ipCount = raw.readUInt32LE(8);
  const dateCount = raw.readUInt32LE(12);
  const dateTableBytes = raw.readUInt32LE(16);
  const offIps = 24;
  const offDateIdx = offIps + ipCount * 4;
  const offDateTable = align4(offDateIdx + ipCount);
  if (raw.byteLength < offDateTable + dateTableBytes) {
    throw new Error('Truncated avastel-1d.bin');
  }
  const dates = JSON.parse(raw.toString('utf8', offDateTable, offDateTable + dateTableBytes));
  if (!Array.isArray(dates) || dates.length !== dateCount || !dates.every(isValidIsoDay)) {
    throw new Error('Invalid avastel-1d.bin date table');
  }

  let ab = raw.buffer;
  let base = raw.byteOffset;
  if (base % 8 !== 0) {
    const copy = new ArrayBuffer(raw.byteLength);
    new Uint8Array(copy).set(raw);
    ab = copy;
    base = 0;
  }
  const ips = new Uint32Array(ab, base + offIps, ipCount);
  const dateIndices = new Uint8Array(ab, base + offDateIdx, ipCount);
  const out = new Map();
  for (let i = 0; i < ipCount; i++) {
    const day = dates[dateIndices[i]];
    if (day) out.set(ips[i], day);
  }
  return out;
}

/**
 * 合并最近 7 天并集：
 * - 以历史 `previousV4Map` / `previousV6Map` 为基线
 * - 合入本次上游快照 `incoming`（按上游快照日期记 `lastObserved`）
 * - 若本次内容 `sha256` 已存在于 `previousSnapshotsMeta`，强制沿用原快照日期，绝不续期
 * - 按 `referenceDate`（默认 max(最新上游快照日, 今日 UTC)）裁剪超出 `windowDays`（默认 7 天）的旧条目
 * @param {{
 *   previousV4Map?: Map<number, string>;
 *   previousV6Map?: Map<string, string>;
 *   previousSnapshotsMeta?: Record<string, any>;
 *   incoming?: { snapshotDate?: string | null; upstreamTimestamp?: string | null; sha256?: string | null; ipv4s?: number[]; ipv6s?: string[] } | null;
 *   referenceDate?: string | null;
 *   windowDays?: number;
 * }} [options]
 */
export function mergeAvastel1dRollingWindow({
  previousV4Map = new Map(),
  previousV6Map = new Map(),
  previousSnapshotsMeta = {},
  incoming = null,
  referenceDate = null,
  windowDays = AVASTEL_1D_WINDOW_DAYS,
}) {
  const snapshotsMeta = {};
  for (const [day, meta] of Object.entries(previousSnapshotsMeta || {})) {
    if (isValidIsoDay(day) && meta && typeof meta === 'object') {
      snapshotsMeta[day] = { ...meta };
    }
  }

  const v4Map = new Map();
  for (const [ip, day] of previousV4Map.entries()) {
    if (isValidIsoDay(day)) {
      v4Map.set(ip >>> 0, day);
    }
  }
  const v6Map = new Map();
  for (const [ip, day] of previousV6Map.entries()) {
    if (isValidIsoDay(day)) {
      v6Map.set(String(ip).toLowerCase(), day);
    }
  }

  let effectiveIncomingDate = null;
  let duplicateSnapshot = false;
  let incomingSkippedReason = null;

  if (incoming) {
    // 1. 先检查 SHA-256 是否与已记录快照完全相同（重复下载绝不续期！）
    let matchedExistingDay = null;
    if (incoming.sha256) {
      for (const [day, meta] of Object.entries(snapshotsMeta)) {
        if (meta && meta.sha256 === incoming.sha256) {
          matchedExistingDay = day;
          break;
        }
      }
    }

    if (matchedExistingDay) {
      duplicateSnapshot = true;
      effectiveIncomingDate = matchedExistingDay;
    } else if (incoming.snapshotDate && isValidIsoDay(incoming.snapshotDate)) {
      effectiveIncomingDate = incoming.snapshotDate;
      // 如果同一上游快照日已存在且哈希相同，也视为重复
      if (
        snapshotsMeta[effectiveIncomingDate]?.sha256 &&
        incoming.sha256 &&
        snapshotsMeta[effectiveIncomingDate].sha256 === incoming.sha256
      ) {
        duplicateSnapshot = true;
      }
    } else {
      incomingSkippedReason = 'missing_upstream_snapshot_date';
    }

    if (effectiveIncomingDate) {
      for (const ipInt of incoming.ipv4s || []) {
        const key = ipInt >>> 0;
        const prev = v4Map.get(key);
        if (!prev || effectiveIncomingDate > prev) {
          v4Map.set(key, effectiveIncomingDate);
        }
      }
      for (const ip6 of incoming.ipv6s || []) {
        const key = String(ip6).toLowerCase();
        const prev = v6Map.get(key);
        if (!prev || effectiveIncomingDate > prev) {
          v6Map.set(key, effectiveIncomingDate);
        }
      }

      if (!duplicateSnapshot) {
        snapshotsMeta[effectiveIncomingDate] = {
          sha256: incoming.sha256 || null,
          upstreamTimestamp: incoming.upstreamTimestamp || null,
          ipv4Count: (incoming.ipv4s || []).length,
          ipv6Count: (incoming.ipv6s || []).length,
        };
      }
    }
  }

  // 计算裁剪基准日：显式 referenceDate 优先；否则取 max(今日 UTC, 最新快照日)
  let latestAvailableDay = null;
  for (const day of v4Map.values()) {
    if (!latestAvailableDay || day > latestAvailableDay) latestAvailableDay = day;
  }
  for (const day of v6Map.values()) {
    if (!latestAvailableDay || day > latestAvailableDay) latestAvailableDay = day;
  }

  const todayUtc = new Date().toISOString().slice(0, 10);
  const refDay =
    referenceDate && isValidIsoDay(referenceDate)
      ? referenceDate
      : latestAvailableDay && latestAvailableDay > todayUtc
        ? latestAvailableDay
        : todayUtc;

  const isWithinWindow = (day) => {
    const age = diffDaysUtc(refDay, day);
    // 允许上游时钟比 runner 快最多 1 天（age === -1），超出 windowDays（age >= windowDays）即淘汰
    return age >= -1 && age < windowDays;
  };

  let prunedV4 = 0;
  for (const [ip, day] of v4Map.entries()) {
    if (!isWithinWindow(day)) {
      v4Map.delete(ip);
      prunedV4++;
    }
  }

  let prunedV6 = 0;
  for (const [ip, day] of v6Map.entries()) {
    if (!isWithinWindow(day)) {
      v6Map.delete(ip);
      prunedV6++;
    }
  }

  for (const day of Object.keys(snapshotsMeta)) {
    if (!isWithinWindow(day)) {
      delete snapshotsMeta[day];
    }
  }

  let finalLatestDate = null;
  for (const day of v4Map.values()) {
    if (!finalLatestDate || day > finalLatestDate) finalLatestDate = day;
  }
  for (const day of v6Map.values()) {
    if (!finalLatestDate || day > finalLatestDate) finalLatestDate = day;
  }

  return {
    v4Map,
    v6Map,
    snapshotsMeta,
    referenceDate: refDay,
    latestSnapshotDate: finalLatestDate,
    effectiveIncomingDate,
    duplicateSnapshot,
    incomingSkippedReason,
    prunedCount: prunedV4 + prunedV6,
  };
}
