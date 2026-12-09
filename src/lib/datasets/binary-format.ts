/**
 * 紧凑二进制索引格式与 O(log N) 二分查找器：
 *
 * 1. RangeIndexV4（magic = 'IPQ4'）：
 *    [Header 16B: magic(4), version(u32), count(u32), reserved(u32)]
 *    [starts: Uint32Array(count)]
 *    [ends:   Uint32Array(count)]
 *    [values: Uint32Array(count)]
 *    严格按 starts 升序排列且互不重叠。单条仅占 12 字节。
 *
 * 2. RangeIndexV6Hi（magic = 'IPQ6'）：
 *    按 IPv6 高 64 位（覆盖 /16~/64 全量网段）索引：
 *    [Header 16B: magic(4), version(u32), count(u32), reserved(u32)]
 *    [startHi: BigUint64Array(count)]
 *    [endHi:   BigUint64Array(count)]
 *    [values:  Uint32Array(count)]
 *    单条仅占 20 字节。
 *
 * 3. RiskIndexV4（magic = 'IPQR'）：
 *    [Header 24B: magic(4), version(u32), ipCount(u32), net24Count(u32), rsv1(u32), rsv2(u32)]
 *    [ips:         Uint32Array(ipCount)]       升序唯一 IPv4
 *    [ipFlags:     Uint8Array(ipCount)]        bits 0..3 = ipsumHits(0..15), bit4 = bitwire, bit5 = torExit
 *    [pad to 4B]
 *    [net24Keys:   Uint32Array(net24Count)]    升序 /24 前缀 (ip >>> 8)
 *    [net24Counts: Uint16Array(net24Count)]    low byte = flaggedCount, high byte = highConfidenceCount
 */

export const RISK_FLAG_IPSUM_MASK = 0x0f;
export const RISK_FLAG_BITWIRE_OUT = 0x10;
export const RISK_FLAG_TOR_EXIT = 0x20;
export const RISK_FLAG_BITWIRE_IN = 0x40;
export const RISK_FLAG_BOT_PROXY = 0x80;

/** 兼容旧名导出 */
export const RISK_FLAG_BITWIRE = RISK_FLAG_BITWIRE_OUT;

export const CLOUD_KIND_DATACENTER = 0x01;
export const CLOUD_KIND_CDN_EDGE = 0x02;
export const CLOUD_KIND_RELAY = 0x04;
export const CLOUD_KIND_VPN = 0x08;

export interface RangeIndexV4 {
  count: number;
  starts: Uint32Array;
  ends: Uint32Array;
  values: Uint32Array;
}

export interface RangeIndexV6Hi {
  count: number;
  startHi: BigUint64Array;
  endHi: BigUint64Array;
  values: Uint32Array;
}

export interface RiskIndexV4 {
  ipCount: number;
  ips: Uint32Array;
  ipFlags: Uint8Array;
  net24Count: number;
  net24Keys: Uint32Array;
  net24Counts: Uint16Array;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

/**
 * 若 Buffer 自身已满足 8 字节对齐（Node fs.readFileSync 对大文件默认 0 偏移分配），
 * 直接复用底层 ArrayBuffer 零拷贝，节省约 80MB 启动与热重载峰值内存。
 */
function getAlignedView(buf: Buffer): { buffer: ArrayBufferLike; byteOffset: number } {
  if (buf.byteOffset % 8 === 0) {
    return { buffer: buf.buffer, byteOffset: buf.byteOffset };
  }
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return { buffer: ab, byteOffset: 0 };
}

export function encodeRangeIndexV4(
  starts: Uint32Array,
  ends: Uint32Array,
  values: Uint32Array
): Buffer {
  const count = starts.length;
  const totalBytes = 16 + count * 12;
  const buf = Buffer.allocUnsafe(totalBytes);
  buf.write('IPQ4', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(count, 8);
  buf.writeUInt32LE(0, 12);

  const ab = buf.buffer;
  const base = buf.byteOffset;
  new Uint32Array(ab, base + 16, count).set(starts);
  new Uint32Array(ab, base + 16 + count * 4, count).set(ends);
  new Uint32Array(ab, base + 16 + count * 8, count).set(values);
  return buf;
}

export function decodeRangeIndexV4(raw: Buffer): RangeIndexV4 {
  if (raw.byteLength < 16 || raw.toString('ascii', 0, 4) !== 'IPQ4') {
    throw new Error('Invalid RangeIndexV4 binary header');
  }
  const count = raw.readUInt32LE(8);
  const expected = 16 + count * 12;
  if (raw.byteLength < expected) {
    throw new Error(`Truncated RangeIndexV4: got ${raw.byteLength}, need ${expected}`);
  }
  const { buffer: ab, byteOffset: base } = getAlignedView(raw);
  return {
    count,
    starts: new Uint32Array(ab, base + 16, count),
    ends: new Uint32Array(ab, base + 16 + count * 4, count),
    values: new Uint32Array(ab, base + 16 + count * 8, count),
  };
}

export function lookupRangeIndexV4(index: RangeIndexV4, ipInt: number): number | null {
  const { starts, ends, values, count } = index;
  if (count === 0) return null;
  const target = ipInt >>> 0;
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const s = starts[mid];
    if (target < s) {
      hi = mid - 1;
    } else if (target > ends[mid]) {
      lo = mid + 1;
    } else {
      return values[mid];
    }
  }
  return null;
}

export function encodeRangeIndexV6Hi(
  startHi: BigUint64Array,
  endHi: BigUint64Array,
  values: Uint32Array
): Buffer {
  const count = startHi.length;
  const totalBytes = 16 + count * 20;
  const buf = Buffer.allocUnsafe(totalBytes);
  buf.write('IPQ6', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(count, 8);
  buf.writeUInt32LE(0, 12);

  const ab = buf.buffer;
  const base = buf.byteOffset;
  new BigUint64Array(ab, base + 16, count).set(startHi);
  new BigUint64Array(ab, base + 16 + count * 8, count).set(endHi);
  new Uint32Array(ab, base + 16 + count * 16, count).set(values);
  return buf;
}

export function decodeRangeIndexV6Hi(raw: Buffer): RangeIndexV6Hi {
  if (raw.byteLength < 16 || raw.toString('ascii', 0, 4) !== 'IPQ6') {
    throw new Error('Invalid RangeIndexV6Hi binary header');
  }
  const count = raw.readUInt32LE(8);
  const expected = 16 + count * 20;
  if (raw.byteLength < expected) {
    throw new Error(`Truncated RangeIndexV6Hi: got ${raw.byteLength}, need ${expected}`);
  }
  const { buffer: ab, byteOffset: base } = getAlignedView(raw);
  return {
    count,
    startHi: new BigUint64Array(ab, base + 16, count),
    endHi: new BigUint64Array(ab, base + 16 + count * 8, count),
    values: new Uint32Array(ab, base + 16 + count * 16, count),
  };
}

export function lookupRangeIndexV6Hi(
  index: RangeIndexV6Hi,
  ipv6Hi: bigint
): number | null {
  const { startHi, endHi, values, count } = index;
  if (count === 0) return null;
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const s = startHi[mid];
    if (ipv6Hi < s) {
      hi = mid - 1;
    } else if (ipv6Hi > endHi[mid]) {
      lo = mid + 1;
    } else {
      return values[mid];
    }
  }
  return null;
}

export function encodeRiskIndexV4(
  ips: Uint32Array,
  ipFlags: Uint8Array,
  net24Keys: Uint32Array,
  net24Counts: Uint16Array
): Buffer {
  const ipCount = ips.length;
  const net24Count = net24Keys.length;
  const offIps = 24;
  const offFlags = offIps + ipCount * 4;
  const offNetKeys = align4(offFlags + ipCount);
  const offNetCounts = offNetKeys + net24Count * 4;
  const totalBytes = align4(offNetCounts + net24Count * 2);

  const buf = Buffer.alloc(totalBytes);
  buf.write('IPQR', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(ipCount, 8);
  buf.writeUInt32LE(net24Count, 12);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(0, 20);

  const ab = buf.buffer;
  const base = buf.byteOffset;
  new Uint32Array(ab, base + offIps, ipCount).set(ips);
  new Uint8Array(ab, base + offFlags, ipCount).set(ipFlags);
  new Uint32Array(ab, base + offNetKeys, net24Count).set(net24Keys);
  new Uint16Array(ab, base + offNetCounts, net24Count).set(net24Counts);
  return buf;
}

export function decodeRiskIndexV4(raw: Buffer): RiskIndexV4 {
  if (raw.byteLength < 24 || raw.toString('ascii', 0, 4) !== 'IPQR') {
    throw new Error('Invalid RiskIndexV4 binary header');
  }
  const ipCount = raw.readUInt32LE(8);
  const net24Count = raw.readUInt32LE(12);
  const offIps = 24;
  const offFlags = offIps + ipCount * 4;
  const offNetKeys = align4(offFlags + ipCount);
  const offNetCounts = offNetKeys + net24Count * 4;
  const expected = offNetCounts + net24Count * 2;
  if (raw.byteLength < expected) {
    throw new Error(`Truncated RiskIndexV4: got ${raw.byteLength}, need ${expected}`);
  }
  const { buffer: ab, byteOffset: base } = getAlignedView(raw);

  return {
    ipCount,
    ips: new Uint32Array(ab, base + offIps, ipCount),
    ipFlags: new Uint8Array(ab, base + offFlags, ipCount),
    net24Count,
    net24Keys: new Uint32Array(ab, base + offNetKeys, net24Count),
    net24Counts: new Uint16Array(ab, base + offNetCounts, net24Count),
  };
}

export function lookupRiskIpV4(
  index: RiskIndexV4,
  ipInt: number
): {
  ipsumHits: number;
  inBitwire: boolean;
  inBitwireInbound: boolean;
  isTorExit: boolean;
  isBotProxy: boolean;
} {
  const { ips, ipFlags, ipCount } = index;
  const target = ipInt >>> 0;
  let lo = 0;
  let hi = ipCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = ips[mid];
    if (target < v) {
      hi = mid - 1;
    } else if (target > v) {
      lo = mid + 1;
    } else {
      const f = ipFlags[mid];
      return {
        ipsumHits: f & RISK_FLAG_IPSUM_MASK,
        inBitwire: (f & RISK_FLAG_BITWIRE_OUT) !== 0,
        inBitwireInbound: (f & RISK_FLAG_BITWIRE_IN) !== 0,
        isTorExit: (f & RISK_FLAG_TOR_EXIT) !== 0,
        isBotProxy: (f & RISK_FLAG_BOT_PROXY) !== 0,
      };
    }
  }
  return {
    ipsumHits: 0,
    inBitwire: false,
    inBitwireInbound: false,
    isTorExit: false,
    isBotProxy: false,
  };
}

export function lookupNeighbor24V4(
  index: RiskIndexV4,
  ipInt: number
): { flaggedCount: number; highConfidenceCount: number } {
  const { net24Keys, net24Counts, net24Count } = index;
  const prefix = (ipInt >>> 8) >>> 0;
  let lo = 0;
  let hi = net24Count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = net24Keys[mid];
    if (prefix < v) {
      hi = mid - 1;
    } else if (prefix > v) {
      lo = mid + 1;
    } else {
      const packed = net24Counts[mid];
      return {
        flaggedCount: packed & 0xff,
        highConfidenceCount: (packed >>> 8) & 0xff,
      };
    }
  }
  return { flaggedCount: 0, highConfidenceCount: 0 };
}
