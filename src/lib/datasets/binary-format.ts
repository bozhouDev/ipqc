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
 * 2. RangeIndexV6Hi（magic = 'IPQ6'，兼容旧版高 64 位索引）：
 *    按 IPv6 高 64 位（覆盖 /16~/64 全量网段）索引：
 *    [Header 16B: magic(4), version(u32), count(u32), reserved(u32)]
 *    [startHi: BigUint64Array(count)]
 *    [endHi:   BigUint64Array(count)]
 *    [values:  Uint32Array(count)]
 *    单条仅占 20 字节。
 *
 * 2b. RangeIndexV6Full（magic = 'IPQ6F'，精确 128 位区间索引）：
 *    覆盖 /0~/128 任意长度网段，彻底避免将 /80 或 /128 扩大到整个 /64：
 *    [Header 24B: magic(5='IPQ6F'), pad(3), version(u32=1), count(u32), rsv1(u32=0), rsv2(u32=0)]
 *    [startHi: BigUint64Array(count)]
 *    [startLo: BigUint64Array(count)]
 *    [endHi:   BigUint64Array(count)]
 *    [endLo:   BigUint64Array(count)]
 *    [values:  Uint32Array(count)]
 *    所有 BigUint64Array 均保持 8 字节对齐，单条占 36 字节。
 *
 * 3. RiskIndexV4（magic = 'IPQR'）：
 *    [Header 24B: magic(4), version(u32), ipCount(u32), net24Count(u32), blocklistDeCount(u32), rsv2(u32)]
 *    [ips:           Uint32Array(ipCount)]            升序唯一 IPv4
 *    [ipFlags:       Uint8Array(ipCount)]             bits 0..3 = ipsumHits(0..15), bit4 = bitwireOut, bit5 = torExit, bit6 = bitwireIn, bit7 = botProxy
 *    [pad to 4B]
 *    [net24Keys:     Uint32Array(net24Count)]         升序 /24 前缀 (ip >>> 8)
 *    [net24Counts:   Uint16Array(net24Count)]         low byte = flaggedCount, high byte = highConfidenceCount
 *    [pad to 4B]
 *    [blocklistDeIps: Uint32Array(blocklistDeCount)]  可选尾部：升序唯一 Blocklist.de IPv4（向后兼容旧版 count=0）
 *
 * 4. BgpAdjacencyIndex（magic = 'IPQB'）：
 *    基于排序 Uint32Array Block-CSR（blockSize=16）存储每个 originAsn 的 top-8 观测相邻 AS 与 top-6 再上一跳：
 *    [Header 32B: magic(4), version(u32), originCount(u32), nbTotal(u32), shTotal(u32), blockSize(u32=16), rsv1(u32), rsv2(u32)]
 *    [originAsns:     Uint32Array(originCount)]     严格升序 originAsn
 *    [nbBlockOffsets: Uint32Array(blockCount)]      每 16 个 ASN 的邻居起始偏移 + 末尾总计
 *    [shBlockOffsets: Uint32Array(blockCount)]      每 16 个 ASN 的二跳起始偏移 + 末尾总计
 *    [nbAsns:         Uint32Array(nbTotal)]         相邻 AS 号
 *    [nbPaths:        Uint32Array(nbTotal)]         观测到的去重路径数 (observedPaths)
 *    [shAsns:         Uint32Array(shTotal)]         再上一跳 AS 号 (secondHopAsn)
 *    [counts:         Uint8Array(originCount)]      高 4 位 = nbCount(0..8)，低 4 位 = shCount(0..6)
 *    [shViaIdx:       Uint8Array(shTotal)]          对应 via 在当前 origin neighbors 切片中的下标 (0..7)
 *    [pad to 4B]
 *
 * 5. Avastel1dIndexV4（magic = 'IPQA'，独立非计分 1 天名单最近 7 天并集）：
 *    [Header 24B: magic(4='IPQA'), version(u32=1), ipCount(u32), dateCount(u32), dateTableBytes(u32), rsv(u32=0)]
 *    [ips:       Uint32Array(ipCount)]     严格升序唯一 IPv4
 *    [dateIdx:   Uint8Array(ipCount)]      指向 dates[] 的下标（0..dateCount-1）
 *    [pad to 4B]
 *    [dateTable: UTF-8 JSON string[] ("YYYY-MM-DD")]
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
/** Cloudflare WARP 消费端出口专属标志（剥离普通 CDN Anycast 豁免） */
export const CLOUD_KIND_WARP = 0x10;

/** IPv6 精确风险索引 (risk-v6.bin) 标志位 */
export const RISK_V6_FLAG_BLOCKLIST_DE = 0x01;

/** DROP 索引 (drop-v4.bin / drop-v6.bin) 标志位 */
export const DROP_FLAG_SPAMHAUS = 0x01;
export const DROP_FLAG_BOT_PROXY = 0x02;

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

/** 精确 128 位 IPv6 区间索引结构（魔数 'IPQ6F'） */
export interface RangeIndexV6Full {
  count: number;
  startHi: BigUint64Array;
  startLo: BigUint64Array;
  endHi: BigUint64Array;
  endLo: BigUint64Array;
  values: Uint32Array;
}

/** 向后兼容的 IPv6 区间索引联合视图（优先 IPQ6F，兼容旧版 IPQ6） */
export type RangeIndexV6Compat =
  | { format: 'IPQ6F'; index: RangeIndexV6Full }
  | { format: 'IPQ6'; index: RangeIndexV6Hi };

export interface RangeIntervalV6FullInput {
  startHi: bigint;
  startLo: bigint;
  endHi: bigint;
  endLo: bigint;
  value: number;
  priority?: number;
}

export interface RiskIndexV4 {
  ipCount: number;
  ips: Uint32Array;
  ipFlags: Uint8Array;
  net24Count: number;
  net24Keys: Uint32Array;
  net24Counts: Uint16Array;
  blocklistDeCount: number;
  blocklistDeIps: Uint32Array;
}

export const BGP_ADJ_BLOCK_SIZE = 16;
export const BGP_ADJ_MAX_NEIGHBORS = 8;
export const BGP_ADJ_MAX_SECOND_HOP = 6;

export interface BgpAdjacencyEntryInput {
  originAsn: number;
  neighbors: ReadonlyArray<{ asn: number; observedPaths: number }>;
  secondHop: ReadonlyArray<{ asn: number; via: number }>;
}

export interface BgpAdjacencyIndex {
  originCount: number;
  nbTotal: number;
  shTotal: number;
  blockCount: number;
  originAsns: Uint32Array;
  nbBlockOffsets: Uint32Array;
  shBlockOffsets: Uint32Array;
  nbAsns: Uint32Array;
  nbPaths: Uint32Array;
  shAsns: Uint32Array;
  counts: Uint8Array;
  shViaIdx: Uint8Array;
}

export interface BgpAdjacencyLookup {
  neighbors: Array<{ asn: number; observedPaths: number }>;
  secondHop: Array<{ asn: number; via: number }>;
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
  if (
    raw.byteLength < 16 ||
    raw.toString('ascii', 0, 4) !== 'IPQ6' ||
    raw.toString('ascii', 0, 5) === 'IPQ6F'
  ) {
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

const U64_MASK = 0xffffffffffffffffn;

/**
 * 将可能重叠/嵌套的 128 位 IPv6 区间按优先级与精确度（更小网段优先）展平为严格升序、互不重叠的规范区间。
 * 供 IPQ6F 编码前预处理与单测直接复用。
 */
export function flattenRangeIntervalsV6Full(
  intervals: ReadonlyArray<RangeIntervalV6FullInput>
): RangeIndexV6Full {
  if (intervals.length === 0) {
    return {
      count: 0,
      startHi: new BigUint64Array(0),
      startLo: new BigUint64Array(0),
      endHi: new BigUint64Array(0),
      endLo: new BigUint64Array(0),
      values: new Uint32Array(0),
    };
  }

  const normalized = intervals.map((item, idx) => {
    const s = ((item.startHi & U64_MASK) << 64n) | (item.startLo & U64_MASK);
    const e = ((item.endHi & U64_MASK) << 64n) | (item.endLo & U64_MASK);
    if (s > e) {
      throw new Error(`Invalid IPv6 interval at index ${idx}: start > end`);
    }
    return {
      s,
      e,
      span: e - s,
      val: item.value >>> 0,
      prio: item.priority ?? 1,
    };
  });

  // 先按起点升序，其次高优先级，再其次更小区间跨度（子网最具体匹配优先）
  normalized.sort((a, b) => {
    if (a.s < b.s) return -1;
    if (a.s > b.s) return 1;
    if (b.prio !== a.prio) return b.prio - a.prio;
    if (a.span < b.span) return -1;
    if (a.span > b.span) return 1;
    return a.val - b.val;
  });

  let hasOverlap = false;
  for (let i = 1; i < normalized.length; i++) {
    if (normalized[i].s <= normalized[i - 1].e) {
      hasOverlap = true;
      break;
    }
  }

  const outS: bigint[] = [];
  const outE: bigint[] = [];
  const outV: number[] = [];

  const pushMerged = (s: bigint, e: bigint, v: number) => {
    const last = outS.length - 1;
    if (last >= 0 && outV[last] === v && outE[last] + 1n === s) {
      outE[last] = e;
    } else {
      outS.push(s);
      outE.push(e);
      outV.push(v);
    }
  };

  if (!hasOverlap) {
    for (const item of normalized) {
      pushMerged(item.s, item.e, item.val);
    }
  } else {
    // 扫面线事件：[坐标, 类型(0=加入/1=离开), 区间下标]
    const events: Array<{ pos: bigint; type: 0 | 1; id: number }> = new Array(
      normalized.length * 2
    );
    for (let i = 0; i < normalized.length; i++) {
      events[i * 2] = { pos: normalized[i].s, type: 0, id: i };
      events[i * 2 + 1] = { pos: normalized[i].e + 1n, type: 1, id: i };
    }
    events.sort((a, b) => {
      if (a.pos < b.pos) return -1;
      if (a.pos > b.pos) return 1;
      return a.type - b.type;
    });

    const active = new Map<number, (typeof normalized)[number]>();
    const pickWinner = () => {
      let best: (typeof normalized)[number] | null = null;
      for (const cur of active.values()) {
        if (
          !best ||
          cur.prio > best.prio ||
          (cur.prio === best.prio && cur.span < best.span)
        ) {
          best = cur;
        }
      }
      return best;
    };

    let idx = 0;
    let prevPos: bigint | null = null;
    while (idx < events.length) {
      const pos = events[idx].pos;
      if (prevPos !== null && pos > prevPos && active.size > 0) {
        const winner = pickWinner();
        if (winner) {
          const s = prevPos;
          const e = pos - 1n;
          if (s <= e) {
            pushMerged(s, e, winner.val);
          }
        }
      }
      while (idx < events.length && events[idx].pos === pos) {
        const ev = events[idx];
        if (ev.type === 0) active.set(ev.id, normalized[ev.id]);
        else active.delete(ev.id);
        idx++;
      }
      prevPos = pos;
    }
  }

  const count = outS.length;
  const startHi = new BigUint64Array(count);
  const startLo = new BigUint64Array(count);
  const endHi = new BigUint64Array(count);
  const endLo = new BigUint64Array(count);
  const values = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    startHi[i] = outS[i] >> 64n;
    startLo[i] = outS[i] & U64_MASK;
    endHi[i] = outE[i] >> 64n;
    endLo[i] = outE[i] & U64_MASK;
    values[i] = outV[i] >>> 0;
  }
  return { count, startHi, startLo, endHi, endLo, values };
}

/**
 * 编码 128 位精确 IPv6 区间索引（magic = 'IPQ6F'，24B 对齐头 + 5 个连续视图数组）。
 */
export function encodeRangeIndexV6Full(
  startHi: BigUint64Array,
  startLo: BigUint64Array,
  endHi: BigUint64Array,
  endLo: BigUint64Array,
  values: Uint32Array
): Buffer {
  const count = startHi.length;
  if (
    startLo.length !== count ||
    endHi.length !== count ||
    endLo.length !== count ||
    values.length !== count
  ) {
    throw new Error('RangeIndexV6Full arrays length mismatch');
  }
  const totalBytes = 24 + count * 36;
  const buf = Buffer.allocUnsafe(totalBytes);
  buf.write('IPQ6F', 0, 5, 'ascii');
  buf[5] = 0;
  buf[6] = 0;
  buf[7] = 0;
  buf.writeUInt32LE(1, 8);
  buf.writeUInt32LE(count, 12);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(0, 20);

  const ab = buf.buffer;
  const base = buf.byteOffset;
  new BigUint64Array(ab, base + 24, count).set(startHi);
  new BigUint64Array(ab, base + 24 + count * 8, count).set(startLo);
  new BigUint64Array(ab, base + 24 + count * 16, count).set(endHi);
  new BigUint64Array(ab, base + 24 + count * 24, count).set(endLo);
  new Uint32Array(ab, base + 24 + count * 32, count).set(values);
  return buf;
}

/**
 * 解码 128 位精确 IPv6 区间索引（严格校验 'IPQ6F' 魔数、版本与字节长度）。
 */
export function decodeRangeIndexV6Full(raw: Buffer): RangeIndexV6Full {
  if (raw.byteLength < 24 || raw.toString('ascii', 0, 5) !== 'IPQ6F') {
    throw new Error('Invalid RangeIndexV6Full binary header');
  }
  const version = raw.readUInt32LE(8);
  if (version !== 1) {
    throw new Error(`Unsupported RangeIndexV6Full version: ${version}`);
  }
  const count = raw.readUInt32LE(12);
  const expected = 24 + count * 36;
  if (raw.byteLength < expected) {
    throw new Error(`Truncated RangeIndexV6Full: got ${raw.byteLength}, need ${expected}`);
  }
  const { buffer: ab, byteOffset: base } = getAlignedView(raw);
  return {
    count,
    startHi: new BigUint64Array(ab, base + 24, count),
    startLo: new BigUint64Array(ab, base + 24 + count * 8, count),
    endHi: new BigUint64Array(ab, base + 24 + count * 16, count),
    endLo: new BigUint64Array(ab, base + 24 + count * 24, count),
    values: new Uint32Array(ab, base + 24 + count * 32, count),
  };
}

/**
 * 在 IPQ6F 索引中执行 O(log N) 精确 128 位 `(hi, lo)` 二分查找。
 */
export function lookupRangeIndexV6Full(
  index: RangeIndexV6Full,
  ipv6Hi: bigint,
  ipv6Lo: bigint
): number | null {
  const { startHi, startLo, endHi, endLo, values, count } = index;
  if (count === 0) return null;
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const sHi = startHi[mid];
    if (ipv6Hi < sHi || (ipv6Hi === sHi && ipv6Lo < startLo[mid])) {
      hi = mid - 1;
    } else {
      const eHi = endHi[mid];
      if (ipv6Hi > eHi || (ipv6Hi === eHi && ipv6Lo > endLo[mid])) {
        lo = mid + 1;
      } else {
        return values[mid];
      }
    }
  }
  return null;
}

/**
 * 向后兼容读取 IPv6 区间索引：优先识别新版 'IPQ6F'，同时兼容旧版 'IPQ6' 魔数。
 */
export function decodeRangeIndexV6Compat(raw: Buffer): RangeIndexV6Compat {
  if (raw.byteLength >= 5 && raw.toString('ascii', 0, 5) === 'IPQ6F') {
    return { format: 'IPQ6F', index: decodeRangeIndexV6Full(raw) };
  }
  return { format: 'IPQ6', index: decodeRangeIndexV6Hi(raw) };
}

/**
 * 兼容版 IPv6 区间二分查找：IPQ6F 按完整 128 位查询，旧版 IPQ6 按高 64 位查询。
 */
export function lookupRangeIndexV6Compat(
  compat: RangeIndexV6Compat,
  ipv6Hi: bigint,
  ipv6Lo: bigint
): number | null {
  if (compat.format === 'IPQ6F') {
    return lookupRangeIndexV6Full(compat.index, ipv6Hi, ipv6Lo);
  }
  return lookupRangeIndexV6Hi(compat.index, ipv6Hi);
}

export function encodeRiskIndexV4(
  ips: Uint32Array,
  ipFlags: Uint8Array,
  net24Keys: Uint32Array,
  net24Counts: Uint16Array,
  blocklistDeIps?: Uint32Array
): Buffer {
  const ipCount = ips.length;
  const net24Count = net24Keys.length;
  const blocklistDeCount = blocklistDeIps ? blocklistDeIps.length : 0;
  const offIps = 24;
  const offFlags = offIps + ipCount * 4;
  const offNetKeys = align4(offFlags + ipCount);
  const offNetCounts = offNetKeys + net24Count * 4;
  const offNetEnd = align4(offNetCounts + net24Count * 2);
  const totalBytes = offNetEnd + blocklistDeCount * 4;

  const buf = Buffer.alloc(totalBytes);
  buf.write('IPQR', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(ipCount, 8);
  buf.writeUInt32LE(net24Count, 12);
  // rsv1 复用存储尾部 Blocklist.de 升序 IPv4 数组长度，0 时与 v1 字节布局完全兼容
  buf.writeUInt32LE(blocklistDeCount, 16);
  buf.writeUInt32LE(0, 20);

  const ab = buf.buffer;
  const base = buf.byteOffset;
  new Uint32Array(ab, base + offIps, ipCount).set(ips);
  new Uint8Array(ab, base + offFlags, ipCount).set(ipFlags);
  new Uint32Array(ab, base + offNetKeys, net24Count).set(net24Keys);
  new Uint16Array(ab, base + offNetCounts, net24Count).set(net24Counts);
  if (blocklistDeIps && blocklistDeCount > 0) {
    new Uint32Array(ab, base + offNetEnd, blocklistDeCount).set(blocklistDeIps);
  }
  return buf;
}

export function decodeRiskIndexV4(raw: Buffer): RiskIndexV4 {
  if (raw.byteLength < 24 || raw.toString('ascii', 0, 4) !== 'IPQR') {
    throw new Error('Invalid RiskIndexV4 binary header');
  }
  const ipCount = raw.readUInt32LE(8);
  const net24Count = raw.readUInt32LE(12);
  const blocklistDeCount = raw.readUInt32LE(16);
  const offIps = 24;
  const offFlags = offIps + ipCount * 4;
  const offNetKeys = align4(offFlags + ipCount);
  const offNetCounts = offNetKeys + net24Count * 4;
  const offBlocklistDe = align4(offNetCounts + net24Count * 2);
  const expectedBase = offNetCounts + net24Count * 2;
  const expected = blocklistDeCount > 0 ? offBlocklistDe + blocklistDeCount * 4 : expectedBase;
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
    blocklistDeCount,
    blocklistDeIps:
      blocklistDeCount > 0
        ? new Uint32Array(ab, base + offBlocklistDe, blocklistDeCount)
        : new Uint32Array(0),
  };
}

function binarySearchUint32(arr: Uint32Array, target: number): boolean {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = arr[mid];
    if (target < v) {
      hi = mid - 1;
    } else if (target > v) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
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
  inBlocklistDe: boolean;
} {
  const { ips, ipFlags, ipCount, blocklistDeIps } = index;
  const target = ipInt >>> 0;
  const inBlocklistDe =
    blocklistDeIps.length > 0 ? binarySearchUint32(blocklistDeIps, target) : false;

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
        inBlocklistDe,
      };
    }
  }
  return {
    ipsumHits: 0,
    inBitwire: false,
    inBitwireInbound: false,
    isTorExit: false,
    isBotProxy: false,
    inBlocklistDe,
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

export function encodeBgpAdjacencyIndex(
  rawEntries: ReadonlyArray<BgpAdjacencyEntryInput>
): Buffer {
  const sorted = [...rawEntries].sort((a, b) => a.originAsn - b.originAsn);
  const originCount = sorted.length;
  const blockCount = Math.ceil(originCount / BGP_ADJ_BLOCK_SIZE) + 1;

  const prepared: Array<{
    originAsn: number;
    nb: Array<{ asn: number; observedPaths: number }>;
    sh: Array<{ asn: number; viaIdx: number }>;
  }> = new Array(originCount);

  let nbTotal = 0;
  let shTotal = 0;

  for (let i = 0; i < originCount; i++) {
    const item = sorted[i];
    if (i > 0 && item.originAsn === sorted[i - 1].originAsn) {
      throw new Error(`Duplicate originAsn in BGP adjacency input: ${item.originAsn}`);
    }
    const nb = item.neighbors.slice(0, BGP_ADJ_MAX_NEIGHBORS).map((n) => ({
      asn: n.asn >>> 0,
      observedPaths: Math.max(1, n.observedPaths >>> 0),
    }));
    const viaIdxByAsn = new Map<number, number>();
    for (let j = 0; j < nb.length; j++) {
      viaIdxByAsn.set(nb[j].asn, j);
    }

    const sh: Array<{ asn: number; viaIdx: number }> = [];
    for (let j = 0; j < item.secondHop.length && sh.length < BGP_ADJ_MAX_SECOND_HOP; j++) {
      const s = item.secondHop[j];
      const viaIdx = viaIdxByAsn.get(s.via >>> 0);
      if (viaIdx !== undefined) {
        sh.push({ asn: s.asn >>> 0, viaIdx });
      }
    }

    prepared[i] = { originAsn: item.originAsn >>> 0, nb, sh };
    nbTotal += nb.length;
    shTotal += sh.length;
  }

  const offOriginAsns = 32;
  const offNbBlock = offOriginAsns + originCount * 4;
  const offShBlock = offNbBlock + blockCount * 4;
  const offNbAsns = offShBlock + blockCount * 4;
  const offNbPaths = offNbAsns + nbTotal * 4;
  const offShAsns = offNbPaths + nbTotal * 4;
  const offCounts = offShAsns + shTotal * 4;
  const offShViaIdx = offCounts + originCount;
  const totalBytes = align4(offShViaIdx + shTotal);

  const buf = Buffer.alloc(totalBytes);
  buf.write('IPQB', 0, 4, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(originCount, 8);
  buf.writeUInt32LE(nbTotal, 12);
  buf.writeUInt32LE(shTotal, 16);
  buf.writeUInt32LE(BGP_ADJ_BLOCK_SIZE, 20);
  buf.writeUInt32LE(0, 24);
  buf.writeUInt32LE(0, 28);

  const ab = buf.buffer;
  const base = buf.byteOffset;
  const originAsns = new Uint32Array(ab, base + offOriginAsns, originCount);
  const nbBlockOffsets = new Uint32Array(ab, base + offNbBlock, blockCount);
  const shBlockOffsets = new Uint32Array(ab, base + offShBlock, blockCount);
  const nbAsns = new Uint32Array(ab, base + offNbAsns, nbTotal);
  const nbPaths = new Uint32Array(ab, base + offNbPaths, nbTotal);
  const shAsns = new Uint32Array(ab, base + offShAsns, shTotal);
  const counts = new Uint8Array(ab, base + offCounts, originCount);
  const shViaIdx = new Uint8Array(ab, base + offShViaIdx, shTotal);

  let nbCursor = 0;
  let shCursor = 0;
  for (let i = 0; i < originCount; i++) {
    if (i % BGP_ADJ_BLOCK_SIZE === 0) {
      const bIdx = i / BGP_ADJ_BLOCK_SIZE;
      nbBlockOffsets[bIdx] = nbCursor;
      shBlockOffsets[bIdx] = shCursor;
    }
    const row = prepared[i];
    originAsns[i] = row.originAsn;
    counts[i] = ((row.nb.length & 0x0f) << 4) | (row.sh.length & 0x0f);

    for (let j = 0; j < row.nb.length; j++) {
      nbAsns[nbCursor] = row.nb[j].asn;
      nbPaths[nbCursor] = row.nb[j].observedPaths;
      nbCursor++;
    }
    for (let j = 0; j < row.sh.length; j++) {
      shAsns[shCursor] = row.sh[j].asn;
      shViaIdx[shCursor] = row.sh[j].viaIdx;
      shCursor++;
    }
  }
  nbBlockOffsets[blockCount - 1] = nbCursor;
  shBlockOffsets[blockCount - 1] = shCursor;

  return buf;
}

export function decodeBgpAdjacencyIndex(raw: Buffer): BgpAdjacencyIndex {
  if (raw.byteLength < 32 || raw.toString('ascii', 0, 4) !== 'IPQB') {
    throw new Error('Invalid BgpAdjacencyIndex binary header');
  }
  const version = raw.readUInt32LE(4);
  if (version !== 1) {
    throw new Error(`Unsupported BgpAdjacencyIndex version: ${version}`);
  }
  const originCount = raw.readUInt32LE(8);
  const nbTotal = raw.readUInt32LE(12);
  const shTotal = raw.readUInt32LE(16);
  const blockSize = raw.readUInt32LE(20);
  if (blockSize !== BGP_ADJ_BLOCK_SIZE) {
    throw new Error(`Unsupported BgpAdjacencyIndex blockSize: ${blockSize}`);
  }
  const blockCount = Math.ceil(originCount / BGP_ADJ_BLOCK_SIZE) + 1;

  const offOriginAsns = 32;
  const offNbBlock = offOriginAsns + originCount * 4;
  const offShBlock = offNbBlock + blockCount * 4;
  const offNbAsns = offShBlock + blockCount * 4;
  const offNbPaths = offNbAsns + nbTotal * 4;
  const offShAsns = offNbPaths + nbTotal * 4;
  const offCounts = offShAsns + shTotal * 4;
  const offShViaIdx = offCounts + originCount;
  const expectedMin = offShViaIdx + shTotal;

  if (raw.byteLength < expectedMin) {
    throw new Error(
      `Truncated BgpAdjacencyIndex: got ${raw.byteLength}, need >= ${expectedMin}`
    );
  }

  const { buffer: ab, byteOffset: base } = getAlignedView(raw);
  const originAsns = new Uint32Array(ab, base + offOriginAsns, originCount);
  const nbBlockOffsets = new Uint32Array(ab, base + offNbBlock, blockCount);
  const shBlockOffsets = new Uint32Array(ab, base + offShBlock, blockCount);
  const nbAsns = new Uint32Array(ab, base + offNbAsns, nbTotal);
  const nbPaths = new Uint32Array(ab, base + offNbPaths, nbTotal);
  const shAsns = new Uint32Array(ab, base + offShAsns, shTotal);
  const counts = new Uint8Array(ab, base + offCounts, originCount);
  const shViaIdx = new Uint8Array(ab, base + offShViaIdx, shTotal);

  if (
    nbBlockOffsets[blockCount - 1] !== nbTotal ||
    shBlockOffsets[blockCount - 1] !== shTotal
  ) {
    throw new Error('Corrupted BgpAdjacencyIndex block offset sentinel');
  }

  return {
    originCount,
    nbTotal,
    shTotal,
    blockCount,
    originAsns,
    nbBlockOffsets,
    shBlockOffsets,
    nbAsns,
    nbPaths,
    shAsns,
    counts,
    shViaIdx,
  };
}

export function lookupBgpAdjacency(
  index: BgpAdjacencyIndex,
  originAsn: number
): BgpAdjacencyLookup | null {
  const {
    originCount,
    nbTotal,
    shTotal,
    originAsns,
    nbBlockOffsets,
    shBlockOffsets,
    nbAsns,
    nbPaths,
    shAsns,
    counts,
    shViaIdx,
  } = index;
  if (originCount === 0 || !Number.isInteger(originAsn) || originAsn <= 0) {
    return null;
  }

  const target = originAsn >>> 0;
  let lo = 0;
  let hi = originCount - 1;
  let foundIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = originAsns[mid];
    if (target < v) hi = mid - 1;
    else if (target > v) lo = mid + 1;
    else {
      foundIdx = mid;
      break;
    }
  }
  if (foundIdx === -1) return null;

  const block = foundIdx >>> 4;
  const blockStart = block << 4;
  let nbStart = nbBlockOffsets[block];
  let shStart = shBlockOffsets[block];
  for (let i = blockStart; i < foundIdx; i++) {
    const c = counts[i];
    nbStart += (c >>> 4) & 0x0f;
    shStart += c & 0x0f;
  }

  const cur = counts[foundIdx];
  const nbCount = (cur >>> 4) & 0x0f;
  const shCount = cur & 0x0f;
  if (nbStart + nbCount > nbTotal || shStart + shCount > shTotal) {
    return null;
  }

  const neighbors: Array<{ asn: number; observedPaths: number }> = new Array(nbCount);
  for (let i = 0; i < nbCount; i++) {
    neighbors[i] = {
      asn: nbAsns[nbStart + i],
      observedPaths: nbPaths[nbStart + i],
    };
  }

  const secondHop: Array<{ asn: number; via: number }> = [];
  for (let i = 0; i < shCount; i++) {
    const viaIdx = shViaIdx[shStart + i];
    if (viaIdx < nbCount) {
      secondHop.push({
        asn: shAsns[shStart + i],
        via: nbAsns[nbStart + viaIdx],
      });
    }
  }

  return { neighbors, secondHop };
}

// ============================================================================
// 5. Avastel1dIndexV4（magic = 'IPQA'，独立于 BOT_PROXY 的 1 天名单 7 天并集）
// ============================================================================

export const AVASTEL_1D_MAGIC = 'IPQA';

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface Avastel1dIndexV4 {
  ipCount: number;
  ips: Uint32Array;
  dateIndices: Uint8Array;
  dates: string[];
}

/**
 * 编码 avastel 1 天名单独立 IPv4 索引（magic = 'IPQA'）。
 * 每条记录仅存 5 字节（Uint32 IP + Uint8 日期下标），严格按 IP 升序且去重。
 */
export function encodeAvastel1dIndexV4(
  ipToDate: ReadonlyMap<number, string> | ReadonlyArray<{ ipInt: number; lastObserved: string }>
): Buffer {
  const dedup = new Map<number, string>();
  if (Array.isArray(ipToDate)) {
    for (const item of ipToDate as ReadonlyArray<{ ipInt: number; lastObserved: string }>) {
      if (!ISO_DAY_RE.test(item.lastObserved)) {
        throw new Error(`Invalid avastel 1d snapshot date: ${item.lastObserved}`);
      }
      const key = item.ipInt >>> 0;
      const prev = dedup.get(key);
      if (!prev || item.lastObserved > prev) {
        dedup.set(key, item.lastObserved);
      }
    }
  } else {
    for (const [ipInt, day] of (ipToDate as ReadonlyMap<number, string>).entries()) {
      if (!ISO_DAY_RE.test(day)) {
        throw new Error(`Invalid avastel 1d snapshot date: ${day}`);
      }
      const key = ipInt >>> 0;
      const prev = dedup.get(key);
      if (!prev || day > prev) {
        dedup.set(key, day);
      }
    }
  }

  const datesSet = new Set<string>();
  for (const day of dedup.values()) {
    datesSet.add(day);
  }
  const dates = Array.from(datesSet).sort();
  if (dates.length > 255) {
    throw new Error(`Avastel1dIndexV4 supports at most 255 distinct dates, got ${dates.length}`);
  }
  const dateIndexMap = new Map<string, number>();
  dates.forEach((d, idx) => dateIndexMap.set(d, idx));

  const sortedIps = Array.from(dedup.keys()).sort((a, b) => a - b);
  const ipCount = sortedIps.length;
  const ips = new Uint32Array(ipCount);
  const dateIndices = new Uint8Array(ipCount);
  for (let i = 0; i < ipCount; i++) {
    const ip = sortedIps[i];
    ips[i] = ip;
    dateIndices[i] = dateIndexMap.get(dedup.get(ip)!)!;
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
 * 解码 avastel 1 天名单独立 IPv4 索引（校验 magic='IPQA'、版本、边界与日期格式）。
 */
export function decodeAvastel1dIndexV4(raw: Buffer): Avastel1dIndexV4 {
  if (raw.byteLength < 24 || raw.toString('ascii', 0, 4) !== AVASTEL_1D_MAGIC) {
    throw new Error('Invalid Avastel1dIndexV4 binary header');
  }
  const version = raw.readUInt32LE(4);
  if (version !== 1) {
    throw new Error(`Unsupported Avastel1dIndexV4 version: ${version}`);
  }
  const ipCount = raw.readUInt32LE(8);
  const dateCount = raw.readUInt32LE(12);
  const dateTableBytes = raw.readUInt32LE(16);
  if (dateCount > 255) {
    throw new Error(`Invalid Avastel1dIndexV4 dateCount: ${dateCount}`);
  }

  const offIps = 24;
  const offDateIdx = offIps + ipCount * 4;
  const offDateTable = align4(offDateIdx + ipCount);
  const expected = offDateTable + dateTableBytes;
  if (raw.byteLength < expected) {
    throw new Error(`Truncated Avastel1dIndexV4: got ${raw.byteLength}, need ${expected}`);
  }

  const parsedDates = JSON.parse(
    raw.toString('utf8', offDateTable, offDateTable + dateTableBytes)
  ) as unknown;
  if (
    !Array.isArray(parsedDates) ||
    parsedDates.length !== dateCount ||
    !parsedDates.every((d) => typeof d === 'string' && ISO_DAY_RE.test(d))
  ) {
    throw new Error('Invalid Avastel1dIndexV4 date table');
  }

  const { buffer: ab, byteOffset: base } = getAlignedView(raw);
  return {
    ipCount,
    ips: new Uint32Array(ab, base + offIps, ipCount),
    dateIndices: new Uint8Array(ab, base + offDateIdx, ipCount),
    dates: parsedDates,
  };
}

/**
 * O(log N) 二分查询 avastel 1 天名单 7 天并集，命中时返回上游快照日期（YYYY-MM-DD），否则 null。
 */
export function lookupAvastel1dV4(index: Avastel1dIndexV4, ipInt: number): string | null {
  const { ips, dateIndices, dates, ipCount } = index;
  if (ipCount === 0 || dates.length === 0) return null;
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
      const idx = dateIndices[mid];
      return idx < dates.length ? dates[idx] : null;
    }
  }
  return null;
}
