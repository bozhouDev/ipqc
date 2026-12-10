#!/usr/bin/env node
/**
 * 自有库采集与校验脚本公共工具（纯 Node ESM，零外部依赖）。
 * 与 `src/lib/datasets/own-library.ts` 保持完全一致的 3.0 隔离规则、过期规则、防扩散与脱敏契约。
 */

import fs from 'node:fs';
import path from 'node:path';

export const DAY_MS = 86_400_000;

export const OWN_LIBRARY_TTL_DAYS = {
  dynamic_residential: 14,
  static_isp: 60,
  datacenter: 60,
  vpn_entry: 30,
  open_proxy: 7,
  unknown: 14,
};

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const FORBIDDEN_SOURCE_PATTERNS = [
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

export function findForbiddenOwnLibrarySource(text) {
  if (!text || typeof text !== 'string') return null;
  for (const item of FORBIDDEN_SOURCE_PATTERNS) {
    if (item.regex.test(text)) return item.token;
  }
  return null;
}

export function assertAllowedOwnLibrarySource(value, fieldName = 'source') {
  const token = findForbiddenOwnLibrarySource(value);
  if (token) {
    throw new Error(
      `3.0 isolation violation in ${fieldName}: forbidden external/commercial source "${token}"`
    );
  }
}

export function ipv4ToInt(ip) {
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

export function intToIpv4(n) {
  const u = n >>> 0;
  return `${(u >>> 24) & 255}.${(u >>> 16) & 255}.${(u >>> 8) & 255}.${u & 255}`;
}

export function isPrivateIpv4(u) {
  const a = (u >>> 24) & 255;
  const b = (u >>> 16) & 255;
  const c = (u >>> 8) & 255;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

export function ipv6ToParts(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) s = s.slice(0, zoneIdx);
  if (!s.includes(':')) return null;
  if (s.includes('.')) {
    const lastColon = s.lastIndexOf(':');
    const v4 = ipv4ToInt(s.slice(lastColon + 1));
    if (v4 === null) return null;
    s = `${s.slice(0, lastColon)}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const total = left.length + right.length;
  if (parts.length === 1 && total !== 8) return null;
  if (parts.length === 2 && total > 7) return null;
  const missing = parts.length === 2 ? 8 - total : 0;
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (groups.length !== 8) return null;
  const nums = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(Number.parseInt(g, 16));
  }
  const hi =
    (BigInt(nums[0]) << 48n) |
    (BigInt(nums[1]) << 32n) |
    (BigInt(nums[2]) << 16n) |
    BigInt(nums[3]);
  const lo =
    (BigInt(nums[4]) << 48n) |
    (BigInt(nums[5]) << 32n) |
    (BigInt(nums[6]) << 16n) |
    BigInt(nums[7]);
  const cidr64 = `${nums[0].toString(16)}:${nums[1].toString(16)}:${nums[2].toString(16)}:${nums[3].toString(16)}::/64`;
  return { hi, lo, nums, cidr64 };
}

export function isPrivateIpv6(hi, lo) {
  if (hi === 0n && lo === 0n) return true;
  if (hi === 0n && lo === 1n) return true;
  if (hi === 0n && (lo >> 32n) === 0n) return true;
  if (hi === 0n && (lo >> 32n) === 0xffffn) {
    return isPrivateIpv4(Number(lo & 0xffffffffn) >>> 0);
  }
  if (hi === 0x0100000000000000n) return true;
  if (hi === 0x0064ff9b00000000n && (lo >> 32n) === 0n) return true;
  if ((hi >> 16n) === 0x0064ff9b0001n) return true;
  const first16 = Number((hi >> 48n) & 0xffffn);
  const second16 = Number((hi >> 32n) & 0xffffn);
  const third16 = Number((hi >> 16n) & 0xffffn);
  if ((first16 & 0xfe00) === 0xfc00) return true;
  if ((first16 & 0xffc0) === 0xfe80) return true;
  if ((first16 & 0xffc0) === 0xfec0) return true;
  if ((first16 & 0xff00) === 0xff00) return true;
  if (first16 === 0x2001 && second16 === 0x0db8) return true;
  if (first16 === 0x2001 && second16 === 0x0002 && third16 === 0x0000) return true;
  if (first16 === 0x2001 && (second16 & 0xfff0) === 0x0010) return true;
  if (first16 === 0x2001 && (second16 & 0xfff0) === 0x0020) return true;
  return false;
}

/**
 * 规范化观测目标：IPv4 -> 精确单 IP；IPv6 -> /64 聚合。拒绝扩散 /24 或 ASN。
 */
export function normalizeObservationTarget(raw, { rejectPrivate = false } = {}) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^as\d+$/i.test(s)) return null;

  const slash = s.indexOf('/');
  const addrPart = slash === -1 ? s : s.slice(0, slash);
  const prefix = slash === -1 ? null : Number(s.slice(slash + 1));
  if (prefix !== null && !Number.isInteger(prefix)) return null;

  const v4 = ipv4ToInt(addrPart);
  if (v4 !== null) {
    if (prefix !== null && prefix !== 32) return null;
    const isPrivate = isPrivateIpv4(v4);
    if (rejectPrivate && isPrivate) return null;
    return { target: intToIpv4(v4), version: 4, isPrivate };
  }

  const v6 = ipv6ToParts(addrPart);
  if (v6) {
    if (prefix !== null && (prefix < 64 || prefix > 128)) return null;
    if (v6.hi === 0n && (v6.lo >> 32n) === 0xffffn) {
      const unwrapped = Number(v6.lo & 0xffffffffn) >>> 0;
      const isPrivate = isPrivateIpv4(unwrapped);
      if (rejectPrivate && isPrivate) return null;
      return { target: intToIpv4(unwrapped), version: 4, isPrivate };
    }
    const isPrivate = isPrivateIpv6(v6.hi, v6.lo);
    if (rejectPrivate && isPrivate) return null;
    return { target: v6.cidr64, version: 6, isPrivate };
  }

  return null;
}

export function computeObservationExpiresAt(role, poolType, observedAt) {
  const ms = Date.parse(observedAt);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid observed_at: ${observedAt}`);
  }
  const days =
    role === 'entry'
      ? OWN_LIBRARY_TTL_DAYS.vpn_entry
      : role === 'open_proxy'
        ? OWN_LIBRARY_TTL_DAYS.open_proxy
        : (OWN_LIBRARY_TTL_DAYS[poolType] ?? OWN_LIBRARY_TTL_DAYS.unknown);
  return new Date(ms + days * DAY_MS).toISOString();
}

export function parseDueEndMs(due) {
  const s = String(due || '').trim();
  if (ISO_DAY_RE.test(s)) {
    return Date.parse(`${s}T23:59:59.999Z`);
  }
  return Date.parse(s);
}

export function getCuratedEffectiveStatus(record, nowMs = Date.now()) {
  if (record.status === 'revoked') return 'revoked';
  const dueMs = parseDueEndMs(record.review_due);
  if (!Number.isFinite(dueMs)) return 'needs_review';
  return nowMs > dueMs ? 'needs_review' : 'active';
}

export function assertPublicOwnLibrarySanitized(payload) {
  const visit = (node, p) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      const token = findForbiddenOwnLibrarySource(node);
      if (token) {
        throw new Error(`Sanitization failed at ${p}: forbidden commercial source "${token}"`);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${p}[${idx}]`));
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (FORBIDDEN_PUBLIC_KEYS.has(k)) {
          throw new Error(`Sanitization failed at ${p}.${k}: forbidden internal field "${k}"`);
        }
        visit(v, `${p}.${k}`);
      }
    }
  };
  visit(payload, 'root');
}

export function parseCliArgs(argv) {
  const args = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur.startsWith('--')) {
      const eq = cur.indexOf('=');
      if (eq !== -1) {
        args[cur.slice(2, eq)] = cur.slice(eq + 1);
      } else {
        const key = cur.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          args[key] = next;
          i++;
        } else {
          args[key] = true;
        }
      }
    } else {
      positional.push(cur);
    }
  }
  return { args, positional };
}

export function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}
