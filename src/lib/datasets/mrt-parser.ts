/**
 * RFC 6396 MRT TABLE_DUMP_V2 流式增量解析器与 BGP 观测邻接清洗聚合器。
 *
 * 仅依赖 Node Buffer（零外部依赖，无 @/ 路径别名，可直接被 .mjs 脚本与 Next.js / Vitest 导入）。
 * 支持：
 * - PEER_INDEX_TABLE (type=13, subtype=1)
 * - RIB_IPV4_UNICAST (type=13, subtype=2)
 * - RIB_IPV6_UNICAST (type=13, subtype=4)
 * - 4-byte ASN 与 2-byte ASN（含 RFC 6793 AS4_PATH 合并）
 * - 严格 AS 路径清洗（方案 1.6）：
 *   1. 跳过含 AS_SET(1)、AS_CONFED_SEQUENCE(3)、AS_CONFED_SET(4) 或未知段类型的路径
 *   2. 跳过含保留/私网/文档/AS_TRANS ASN 的路径
 *   3. 折叠连续重复 ASN（prepending）
 *   4. 跳过含非连续环路 ASN 的路径
 *   5. 跳过折叠后长度 < 2 的路径
 */

export const MRT_TYPE_TABLE_DUMP_V2 = 13;
export const MRT_SUBTYPE_PEER_INDEX_TABLE = 1;
export const MRT_SUBTYPE_RIB_IPV4_UNICAST = 2;
export const MRT_SUBTYPE_RIB_IPV6_UNICAST = 4;

export const AS_PATH_SEG_SET = 1;
export const AS_PATH_SEG_SEQUENCE = 2;
export const AS_PATH_SEG_CONFED_SEQUENCE = 3;
export const AS_PATH_SEG_CONFED_SET = 4;

export const BGP_ATTR_AS_PATH = 2;
export const BGP_ATTR_AS4_PATH = 17;
export const AS_TRANS = 23456;

export interface MrtPeerEntry {
  index: number;
  peerType: number;
  isIpv6: boolean;
  isAs4: boolean;
  bgpId: string;
  ip: string;
  asn: number;
}

export interface PeerIndexTable {
  collectorBgpId: string;
  viewName: string;
  peers: MrtPeerEntry[];
}

export interface DecodedRibEntry {
  peerIndex: number;
  originatedTime: number;
  cleanedPath: number[] | null;
  skipReason?: 'no_as_path' | 'bad_segment' | 'reserved_asn' | 'loop' | 'short';
}

export interface DecodedRibRecord {
  afi: 4 | 6;
  sequenceNumber: number;
  prefixLen: number;
  prefixBytes: Buffer;
  prefixKey: string;
  entries: DecodedRibEntry[];
}

export interface MrtDecodeStats {
  recordsDecoded: number;
  skippedUnknownType: number;
  unparsedBytes: number;
}

export interface BgpNeighborAggregate {
  asn: number;
  observedPaths: number;
}

export interface BgpSecondHopAggregate {
  asn: number;
  via: number;
  observedPaths: number;
}

export interface BgpOriginAdjacencyEntry {
  originAsn: number;
  neighbors: BgpNeighborAggregate[];
  secondHop: BgpSecondHopAggregate[];
}

export interface BgpAggregationStats {
  collectors: string[];
  recordsDecoded: number;
  entriesTotal: number;
  entriesKept: number;
  skippedNoAsPath: number;
  skippedBadSegment: number;
  skippedReservedAsn: number;
  skippedLoop: number;
  skippedShort: number;
  skippedDuplicate: number;
  originAsnCount: number;
}

/**
 * 判断 ASN 是否属于保留、私网、文档或未分配过渡区间（RFC 6996 / 5398 / 7300 / 7607 / 6793）。
 */
export function isReservedOrPrivateAsn(asn: number): boolean {
  if (!Number.isInteger(asn) || asn <= 0 || asn > 0xffffffff) return true;
  if (asn === AS_TRANS) return true; // RFC 6793 AS_TRANS
  if (asn >= 64496 && asn <= 64511) return true; // RFC 5398 16-bit documentation
  if (asn >= 64512 && asn <= 65534) return true; // RFC 6996 16-bit private use
  if (asn === 65535) return true; // RFC 7300 16-bit reserved
  if (asn >= 65536 && asn <= 65551) return true; // RFC 5398 32-bit documentation
  if (asn >= 65552 && asn <= 131071) return true; // IANA reserved block
  if (asn >= 4200000000 && asn <= 4294967294) return true; // RFC 6996 32-bit private use
  if (asn === 4294967295) return true; // RFC 7300 32-bit reserved
  return false;
}

function formatIpv4FromBuffer(buf: Buffer, offset: number): string {
  return `${buf[offset]}.${buf[offset + 1]}.${buf[offset + 2]}.${buf[offset + 3]}`;
}

function formatIpv6From16Bytes(buf: Buffer): string {
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(buf.readUInt16BE(i));
  }
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(':');
  }
  const head = groups
    .slice(0, bestStart)
    .map((g) => g.toString(16))
    .join(':');
  const tail = groups
    .slice(bestStart + bestLen)
    .map((g) => g.toString(16))
    .join(':');
  return `${head}::${tail}`;
}

export function formatMrtPrefix(
  afi: 4 | 6,
  prefixBytes: Buffer,
  prefixLen: number
): string {
  if (afi === 4) {
    const padded = Buffer.alloc(4);
    prefixBytes.copy(padded, 0, 0, Math.min(4, prefixBytes.length));
    return `${padded[0]}.${padded[1]}.${padded[2]}.${padded[3]}/${prefixLen}`;
  }
  const padded = Buffer.alloc(16);
  prefixBytes.copy(padded, 0, 0, Math.min(16, prefixBytes.length));
  return `${formatIpv6From16Bytes(padded)}/${prefixLen}`;
}

interface ParsedSegmentsResult {
  validFraming: boolean;
  hasInvalidSegmentType: boolean;
  asns: number[];
}

function parseAsPathSegments(
  buf: Buffer,
  asnWidth: 2 | 4
): ParsedSegmentsResult | null {
  if (buf.length === 0) return null;
  let off = 0;
  const asns: number[] = [];
  let hasInvalidSegmentType = false;

  while (off < buf.length) {
    if (off + 2 > buf.length) return null;
    const segType = buf[off];
    const segCount = buf[off + 1];
    off += 2;
    if (segType < 1 || segType > 4 || segCount === 0) return null;
    const need = segCount * asnWidth;
    if (off + need > buf.length) return null;

    if (segType !== AS_PATH_SEG_SEQUENCE) {
      hasInvalidSegmentType = true;
    } else if (!hasInvalidSegmentType) {
      for (let i = 0; i < segCount; i++) {
        const asn =
          asnWidth === 4
            ? buf.readUInt32BE(off + i * 4)
            : buf.readUInt16BE(off + i * 2);
        asns.push(asn);
      }
    }
    off += need;
  }

  if (off !== buf.length) return null;
  return { validFraming: true, hasInvalidSegmentType, asns };
}

export interface CleanAsPathResult {
  path: number[] | null;
  skipReason?: 'no_as_path' | 'bad_segment' | 'reserved_asn' | 'loop' | 'short';
}

/**
 * 解析并严格清洗 BGP AS_PATH（含可选 AS4_PATH 合并）。
 */
export function cleanBgpAsPath(
  rawAsPathBuf: Buffer | null,
  options?: { peerIsAs4?: boolean; as4PathBuf?: Buffer | null }
): CleanAsPathResult {
  if (!rawAsPathBuf || rawAsPathBuf.length === 0) {
    return { path: null, skipReason: 'no_as_path' };
  }

  const as4PathBuf = options?.as4PathBuf ?? null;
  let parsedAsPath: ParsedSegmentsResult | null = null;

  if (as4PathBuf && as4PathBuf.length > 0) {
    parsedAsPath = parseAsPathSegments(rawAsPathBuf, 2) ?? parseAsPathSegments(rawAsPathBuf, 4);
  } else if (options?.peerIsAs4 === false) {
    // RFC 6396 TABLE_DUMP_V2 规范要求使用 4-byte ASN，但兼容显式 2-byte peer 夹具
    parsedAsPath = parseAsPathSegments(rawAsPathBuf, 4) ?? parseAsPathSegments(rawAsPathBuf, 2);
  } else {
    parsedAsPath = parseAsPathSegments(rawAsPathBuf, 4) ?? parseAsPathSegments(rawAsPathBuf, 2);
  }

  if (!parsedAsPath) {
    return { path: null, skipReason: 'bad_segment' };
  }
  if (parsedAsPath.hasInvalidSegmentType) {
    return { path: null, skipReason: 'bad_segment' };
  }

  let rawAsns = parsedAsPath.asns;

  // 若同时存在 BGP 属性 17 (AS4_PATH)，按 RFC 6793 替换尾部 AS_TRANS 段
  if (as4PathBuf && as4PathBuf.length > 0) {
    const parsedAs4 = parseAsPathSegments(as4PathBuf, 4);
    if (!parsedAs4 || parsedAs4.hasInvalidSegmentType) {
      return { path: null, skipReason: 'bad_segment' };
    }
    const as4Asns = parsedAs4.asns;
    if (rawAsns.includes(AS_TRANS) && rawAsns.length >= as4Asns.length) {
      const prefixLen = rawAsns.length - as4Asns.length;
      rawAsns = [...rawAsns.slice(0, prefixLen), ...as4Asns];
    }
  }

  // 折叠连续重复 (prepending)、过滤保留/私网 ASN、检查非连续环路
  const folded: number[] = [];
  let prev = -1;
  let seenLarge: Set<number> | null = null;

  for (let i = 0; i < rawAsns.length; i++) {
    const asn = rawAsns[i];
    if (isReservedOrPrivateAsn(asn)) {
      return { path: null, skipReason: 'reserved_asn' };
    }
    if (asn !== prev) {
      if (folded.length >= 16) {
        if (!seenLarge) seenLarge = new Set(folded);
        if (seenLarge.has(asn)) return { path: null, skipReason: 'loop' };
        seenLarge.add(asn);
      } else if (folded.includes(asn)) {
        return { path: null, skipReason: 'loop' };
      }
      folded.push(asn);
      prev = asn;
    }
  }

  if (folded.length < 2) {
    return { path: null, skipReason: 'short' };
  }

  return { path: folded };
}

function parsePeerIndexTable(payload: Buffer): PeerIndexTable {
  if (payload.length < 8) {
    throw new Error(`Truncated PEER_INDEX_TABLE payload: ${payload.length} bytes`);
  }
  const collectorBgpId = formatIpv4FromBuffer(payload, 0);
  const viewNameLen = payload.readUInt16BE(4);
  if (6 + viewNameLen + 2 > payload.length) {
    throw new Error('Truncated PEER_INDEX_TABLE viewName');
  }
  const viewName = payload.toString('utf8', 6, 6 + viewNameLen);
  const peerCount = payload.readUInt16BE(6 + viewNameLen);
  let off = 8 + viewNameLen;

  const peers: MrtPeerEntry[] = [];
  for (let i = 0; i < peerCount; i++) {
    if (off + 5 > payload.length) {
      throw new Error(`Truncated PEER_INDEX_TABLE peer entry #${i}`);
    }
    const peerType = payload[off];
    const isIpv6 = (peerType & 0x01) !== 0;
    const isAs4 = (peerType & 0x02) !== 0;
    const bgpId = formatIpv4FromBuffer(payload, off + 1);
    off += 5;

    const ipLen = isIpv6 ? 16 : 4;
    const asLen = isAs4 ? 4 : 2;
    if (off + ipLen + asLen > payload.length) {
      throw new Error(`Truncated PEER_INDEX_TABLE peer ip/asn at #${i}`);
    }
    const ip = isIpv6
      ? formatIpv6From16Bytes(payload.subarray(off, off + 16))
      : formatIpv4FromBuffer(payload, off);
    off += ipLen;
    const asn = isAs4 ? payload.readUInt32BE(off) : payload.readUInt16BE(off);
    off += asLen;

    peers.push({ index: i, peerType, isIpv6, isAs4, bgpId, ip, asn });
  }

  return { collectorBgpId, viewName, peers };
}

function extractPathAttrs(
  payload: Buffer,
  start: number,
  end: number
): { asPathBuf: Buffer | null; as4PathBuf: Buffer | null; malformed: boolean } {
  let off = start;
  let asPathBuf: Buffer | null = null;
  let as4PathBuf: Buffer | null = null;

  while (off < end) {
    if (off + 2 > end) return { asPathBuf: null, as4PathBuf: null, malformed: true };
    const flags = payload[off];
    const code = payload[off + 1];
    off += 2;

    const extended = (flags & 0x10) !== 0;
    const lenBytes = extended ? 2 : 1;
    if (off + lenBytes > end) return { asPathBuf: null, as4PathBuf: null, malformed: true };
    const attrLen = extended ? payload.readUInt16BE(off) : payload[off];
    off += lenBytes;

    if (off + attrLen > end) return { asPathBuf: null, as4PathBuf: null, malformed: true };
    if (code === BGP_ATTR_AS_PATH) {
      asPathBuf = payload.subarray(off, off + attrLen);
    } else if (code === BGP_ATTR_AS4_PATH) {
      as4PathBuf = payload.subarray(off, off + attrLen);
    }
    off += attrLen;
  }

  return { asPathBuf, as4PathBuf, malformed: false };
}

function parseRibRecord(
  afi: 4 | 6,
  payload: Buffer,
  peers: MrtPeerEntry[]
): DecodedRibRecord {
  if (payload.length < 7) {
    throw new Error(`Truncated RIB_${afi === 4 ? 'IPV4' : 'IPV6'}_UNICAST payload`);
  }
  const sequenceNumber = payload.readUInt32BE(0);
  const prefixLen = payload[4];
  const maxPrefixLen = afi === 4 ? 32 : 128;
  if (prefixLen > maxPrefixLen) {
    throw new Error(`Invalid prefix length ${prefixLen} for IPv${afi}`);
  }
  const prefixByteLen = Math.ceil(prefixLen / 8);
  if (5 + prefixByteLen + 2 > payload.length) {
    throw new Error('Truncated RIB prefix header');
  }
  const prefixBytes = Buffer.from(payload.subarray(5, 5 + prefixByteLen));
  const prefixKey = formatMrtPrefix(afi, prefixBytes, prefixLen);
  const entryCount = payload.readUInt16BE(5 + prefixByteLen);

  let off = 7 + prefixByteLen;
  const entries: DecodedRibEntry[] = new Array(entryCount);

  for (let i = 0; i < entryCount; i++) {
    if (off + 8 > payload.length) {
      throw new Error(`Truncated RIB_ENTRY header at #${i}`);
    }
    const peerIndex = payload.readUInt16BE(off);
    const originatedTime = payload.readUInt32BE(off + 2);
    const attrLen = payload.readUInt16BE(off + 6);
    const attrStart = off + 8;
    const attrEnd = attrStart + attrLen;
    if (attrEnd > payload.length) {
      throw new Error(`Truncated RIB_ENTRY attributes at #${i}`);
    }
    off = attrEnd;

    const attrs = extractPathAttrs(payload, attrStart, attrEnd);
    if (attrs.malformed) {
      entries[i] = {
        peerIndex,
        originatedTime,
        cleanedPath: null,
        skipReason: 'bad_segment',
      };
      continue;
    }

    const peer = peers[peerIndex];
    const cleaned = cleanBgpAsPath(attrs.asPathBuf, {
      peerIsAs4: peer ? peer.isAs4 : undefined,
      as4PathBuf: attrs.as4PathBuf,
    });

    entries[i] = {
      peerIndex,
      originatedTime,
      cleanedPath: cleaned.path,
      skipReason: cleaned.skipReason,
    };
  }

  return {
    afi,
    sequenceNumber,
    prefixLen,
    prefixBytes,
    prefixKey,
    entries,
  };
}

export interface MrtDecoderHandlers {
  onPeerIndexTable?: (table: PeerIndexTable) => void;
  onRibRecord?: (record: DecodedRibRecord) => void;
}

/**
 * 增量流式 MRT TABLE_DUMP_V2 解码器。
 * 任意分片 Buffer chunk（包括跨头部/跨载荷边界拆分）均可正确解码。
 */
export class MrtTableDumpV2Decoder {
  private readonly handlers: MrtDecoderHandlers;
  private pending: Buffer = Buffer.alloc(0);
  private peers: MrtPeerEntry[] = [];
  private recordsDecoded = 0;
  private skippedUnknownType = 0;

  constructor(handlers: MrtDecoderHandlers = {}) {
    this.handlers = handlers;
  }

  public getPeers(): readonly MrtPeerEntry[] {
    return this.peers;
  }

  public push(chunk: Buffer): void {
    if (!chunk || chunk.length === 0) return;
    const buf =
      this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk;

    let off = 0;
    while (off + 12 <= buf.length) {
      const type = buf.readUInt16BE(off + 4);
      const subtype = buf.readUInt16BE(off + 6);
      const length = buf.readUInt32BE(off + 8);
      if (off + 12 + length > buf.length) {
        break;
      }

      const payload = buf.subarray(off + 12, off + 12 + length);
      off += 12 + length;

      if (type !== MRT_TYPE_TABLE_DUMP_V2) {
        this.skippedUnknownType++;
        continue;
      }

      this.recordsDecoded++;
      if (subtype === MRT_SUBTYPE_PEER_INDEX_TABLE) {
        const table = parsePeerIndexTable(payload);
        this.peers = table.peers;
        this.handlers.onPeerIndexTable?.(table);
      } else if (
        subtype === MRT_SUBTYPE_RIB_IPV4_UNICAST ||
        subtype === MRT_SUBTYPE_RIB_IPV6_UNICAST
      ) {
        const afi: 4 | 6 = subtype === MRT_SUBTYPE_RIB_IPV4_UNICAST ? 4 : 6;
        const record = parseRibRecord(afi, payload, this.peers);
        this.handlers.onRibRecord?.(record);
      } else {
        this.skippedUnknownType++;
      }
    }

    this.pending =
      off < buf.length ? Buffer.from(buf.subarray(off)) : Buffer.alloc(0);
  }

  public finish(): MrtDecodeStats {
    return {
      recordsDecoded: this.recordsDecoded,
      skippedUnknownType: this.skippedUnknownType,
      unparsedBytes: this.pending.length,
    };
  }
}

interface OriginMapBucket {
  neighbors: Map<number, number>;
  /** viaAsn -> (secondHopAsn -> observedPaths) */
  secondHopByVia: Map<number, Map<number, number>>;
}

/**
 * 多采集点 BGP 观测邻接统计聚合器。
 * 按 (collector, peerIndex, prefixKey, originAsn) 去重（MOAS 同前缀多源各自统计）。
 */
export class BgpAdjacencyAggregator {
  private readonly dedupScope: 'collector' | 'record';
  private readonly origins = new Map<number, OriginMapBucket>();
  private readonly collectors: string[] = [];
  private currentCollector = '';
  private decoder: MrtTableDumpV2Decoder | null = null;

  // 'collector' 模式：16 分片 Set，避开单 Set 2^24 容量上限
  private collectorSeenShards: Array<Set<string>> = [];
  // 'record' 模式（用于海量全量 dump 流式省内存）：同 prefix 连续分片记录去重缓存
  private lastPrefixKey = '';
  private lastSeenPairs: Set<number> = new Set();

  private recordsDecoded = 0;
  private entriesTotal = 0;
  private entriesKept = 0;
  private skippedNoAsPath = 0;
  private skippedBadSegment = 0;
  private skippedReservedAsn = 0;
  private skippedLoop = 0;
  private skippedShort = 0;
  private skippedDuplicate = 0;

  constructor(options?: { dedupScope?: 'collector' | 'record' }) {
    this.dedupScope = options?.dedupScope ?? 'collector';
  }

  private getShardIdx(key: string): number {
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h & 0x0f;
  }

  public beginCollector(collectorName: string): void {
    const clean = collectorName.trim();
    if (!clean) throw new Error('Collector name must not be empty');
    this.currentCollector = clean;
    if (!this.collectors.includes(clean)) {
      this.collectors.push(clean);
    }
    this.lastPrefixKey = '';
    this.lastSeenPairs = new Set();
    this.collectorSeenShards =
      this.dedupScope === 'collector'
        ? Array.from({ length: 16 }, () => new Set<string>())
        : [];

    this.decoder = new MrtTableDumpV2Decoder({
      onRibRecord: (record) => this.handleRibRecord(record),
    });
  }

  public ingestChunk(chunk: Buffer): void {
    if (!this.decoder) {
      throw new Error('beginCollector() must be called before ingestChunk()');
    }
    this.decoder.push(chunk);
  }

  public endCollector(): MrtDecodeStats {
    if (!this.decoder) {
      throw new Error('beginCollector() must be called before endCollector()');
    }
    const stats = this.decoder.finish();
    this.recordsDecoded += stats.recordsDecoded;
    this.decoder = null;
    this.collectorSeenShards = [];
    this.lastPrefixKey = '';
    this.lastSeenPairs = new Set();
    return stats;
  }

  private handleRibRecord(record: DecodedRibRecord): void {
    let recordPairs: Set<number>;
    if (this.dedupScope === 'record') {
      if (record.prefixKey === this.lastPrefixKey) {
        recordPairs = this.lastSeenPairs;
      } else {
        recordPairs = new Set<number>();
        this.lastPrefixKey = record.prefixKey;
        this.lastSeenPairs = recordPairs;
      }
    } else {
      recordPairs = new Set<number>();
    }

    for (let i = 0; i < record.entries.length; i++) {
      const entry = record.entries[i];
      this.entriesTotal++;

      if (!entry.cleanedPath) {
        switch (entry.skipReason) {
          case 'no_as_path':
            this.skippedNoAsPath++;
            break;
          case 'bad_segment':
            this.skippedBadSegment++;
            break;
          case 'reserved_asn':
            this.skippedReservedAsn++;
            break;
          case 'loop':
            this.skippedLoop++;
            break;
          case 'short':
            this.skippedShort++;
            break;
        }
        continue;
      }

      const path = entry.cleanedPath;
      const len = path.length;
      const originAsn = path[len - 1];
      const neighborAsn = path[len - 2];

      if (this.dedupScope === 'collector') {
        const dedupKey = `${entry.peerIndex}|${record.prefixKey}|${originAsn}`;
        const shard = this.collectorSeenShards[this.getShardIdx(dedupKey)];
        if (shard.has(dedupKey)) {
          this.skippedDuplicate++;
          continue;
        }
        shard.add(dedupKey);
      } else {
        const pairKey = entry.peerIndex * 4294967296 + originAsn;
        if (recordPairs.has(pairKey)) {
          this.skippedDuplicate++;
          continue;
        }
        recordPairs.add(pairKey);
      }

      this.entriesKept++;
      let bucket = this.origins.get(originAsn);
      if (!bucket) {
        bucket = { neighbors: new Map(), secondHopByVia: new Map() };
        this.origins.set(originAsn, bucket);
      }

      bucket.neighbors.set(
        neighborAsn,
        (bucket.neighbors.get(neighborAsn) || 0) + 1
      );

      if (len >= 3) {
        const secondHopAsn = path[len - 3];
        let bySec = bucket.secondHopByVia.get(neighborAsn);
        if (!bySec) {
          bySec = new Map();
          bucket.secondHopByVia.set(neighborAsn, bySec);
        }
        bySec.set(secondHopAsn, (bySec.get(secondHopAsn) || 0) + 1);
      }
    }
  }

  public finalize(options?: {
    topNeighbors?: number;
    topSecondHop?: number;
  }): {
    entries: BgpOriginAdjacencyEntry[];
    stats: BgpAggregationStats;
  } {
    const topN = options?.topNeighbors ?? 8;
    const topS = options?.topSecondHop ?? 6;
    const sortedOrigins = Array.from(this.origins.keys()).sort((a, b) => a - b);
    const entries: BgpOriginAdjacencyEntry[] = new Array(sortedOrigins.length);

    for (let i = 0; i < sortedOrigins.length; i++) {
      const originAsn = sortedOrigins[i];
      const bucket = this.origins.get(originAsn)!;

      const neighbors = Array.from(bucket.neighbors.entries())
        .map(([asn, observedPaths]) => ({ asn, observedPaths }))
        .sort((a, b) => b.observedPaths - a.observedPaths || a.asn - b.asn)
        .slice(0, topN);

      const secondHop: BgpSecondHopAggregate[] = [];
      for (let j = 0; j < neighbors.length; j++) {
        const via = neighbors[j].asn;
        const bySec = bucket.secondHopByVia.get(via);
        if (!bySec) continue;
        for (const [asn, observedPaths] of bySec.entries()) {
          secondHop.push({ asn, via, observedPaths });
        }
      }
      secondHop.sort(
        (a, b) =>
          b.observedPaths - a.observedPaths || a.asn - b.asn || a.via - b.via
      );

      entries[i] = {
        originAsn,
        neighbors,
        secondHop: secondHop.slice(0, topS),
      };
    }

    return {
      entries,
      stats: {
        collectors: [...this.collectors],
        recordsDecoded: this.recordsDecoded,
        entriesTotal: this.entriesTotal,
        entriesKept: this.entriesKept,
        skippedNoAsPath: this.skippedNoAsPath,
        skippedBadSegment: this.skippedBadSegment,
        skippedReservedAsn: this.skippedReservedAsn,
        skippedLoop: this.skippedLoop,
        skippedShort: this.skippedShort,
        skippedDuplicate: this.skippedDuplicate,
        originAsnCount: entries.length,
      },
    };
  }
}
