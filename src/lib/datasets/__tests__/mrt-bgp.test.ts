import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  decodeBgpAdjacencyIndex,
  encodeBgpAdjacencyIndex,
  encodeRangeIndexV4,
  encodeRangeIndexV6Hi,
  lookupBgpAdjacency,
} from '@/lib/datasets/binary-format';
import { ipv4ToInt, parseIp } from '@/lib/datasets/ip-utils';
import {
  AS_PATH_SEG_CONFED_SEQUENCE,
  AS_PATH_SEG_CONFED_SET,
  AS_PATH_SEG_SEQUENCE,
  AS_PATH_SEG_SET,
  AS_TRANS,
  BgpAdjacencyAggregator,
  BGP_ATTR_AS4_PATH,
  BGP_ATTR_AS_PATH,
  cleanBgpAsPath,
  isReservedOrPrivateAsn,
  MRT_SUBTYPE_PEER_INDEX_TABLE,
  MRT_SUBTYPE_RIB_IPV4_UNICAST,
  MRT_SUBTYPE_RIB_IPV6_UNICAST,
  MRT_TYPE_TABLE_DUMP_V2,
  MrtTableDumpV2Decoder,
} from '@/lib/datasets/mrt-parser';
import { DatasetStore } from '@/lib/datasets/store';

function wrapMrtRecord(
  type: number,
  subtype: number,
  payload: Buffer,
  timestamp = 1_765_344_000
): Buffer {
  const hdr = Buffer.alloc(12);
  hdr.writeUInt32BE(timestamp >>> 0, 0);
  hdr.writeUInt16BE(type, 4);
  hdr.writeUInt16BE(subtype, 6);
  hdr.writeUInt32BE(payload.length >>> 0, 8);
  return Buffer.concat([hdr, payload]);
}

function encodePeerIndexTable(
  viewName: string,
  peers: Array<{ isIpv6?: boolean; isAs4: boolean; ipBytes: Buffer; asn: number }>
): Buffer {
  const viewBuf = Buffer.from(viewName, 'utf8');
  const parts: Buffer[] = [];
  const head = Buffer.alloc(8 + viewBuf.length);
  head.set([192, 0, 2, 1], 0);
  head.writeUInt16BE(viewBuf.length, 4);
  viewBuf.copy(head, 6);
  head.writeUInt16BE(peers.length, 6 + viewBuf.length);
  parts.push(head);

  for (const p of peers) {
    const pt = (p.isIpv6 ? 0x01 : 0x00) | (p.isAs4 ? 0x02 : 0x00);
    const fixed = Buffer.alloc(5);
    fixed[0] = pt;
    fixed.set([198, 51, 100, 1], 1);
    const asnBuf = Buffer.alloc(p.isAs4 ? 4 : 2);
    if (p.isAs4) asnBuf.writeUInt32BE(p.asn >>> 0, 0);
    else asnBuf.writeUInt16BE(p.asn & 0xffff, 0);
    parts.push(fixed, p.ipBytes, asnBuf);
  }

  return wrapMrtRecord(
    MRT_TYPE_TABLE_DUMP_V2,
    MRT_SUBTYPE_PEER_INDEX_TABLE,
    Buffer.concat(parts)
  );
}

function encodeAsPathAttrValue(
  segments: Array<{ segType: number; asns: number[] }>,
  asnWidth: 2 | 4
): Buffer {
  const chunks: Buffer[] = [];
  for (const seg of segments) {
    const b = Buffer.alloc(2 + seg.asns.length * asnWidth);
    b[0] = seg.segType;
    b[1] = seg.asns.length;
    for (let i = 0; i < seg.asns.length; i++) {
      if (asnWidth === 4) b.writeUInt32BE(seg.asns[i] >>> 0, 2 + i * 4);
      else b.writeUInt16BE(seg.asns[i] & 0xffff, 2 + i * 2);
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

function encodeBgpAttr(
  code: number,
  value: Buffer,
  extended = false
): Buffer {
  const flags = 0x40 | (extended ? 0x10 : 0x00);
  const hdr = Buffer.alloc(extended ? 4 : 3);
  hdr[0] = flags;
  hdr[1] = code;
  if (extended) hdr.writeUInt16BE(value.length, 2);
  else hdr[2] = value.length;
  return Buffer.concat([hdr, value]);
}

function encodeRibRecord(options: {
  afi: 4 | 6;
  seq?: number;
  prefixLen: number;
  prefixBytes: Buffer;
  entries: Array<{ peerIndex: number; originatedTime?: number; attrs: Buffer }>;
}): Buffer {
  const pbyteLen = Math.ceil(options.prefixLen / 8);
  const hdr = Buffer.alloc(7 + pbyteLen);
  hdr.writeUInt32BE((options.seq ?? 1) >>> 0, 0);
  hdr[4] = options.prefixLen;
  options.prefixBytes.copy(hdr, 5, 0, pbyteLen);
  hdr.writeUInt16BE(options.entries.length, 5 + pbyteLen);

  const chunks: Buffer[] = [hdr];
  for (const e of options.entries) {
    const eh = Buffer.alloc(8);
    eh.writeUInt16BE(e.peerIndex, 0);
    eh.writeUInt32BE((e.originatedTime ?? 1_765_344_000) >>> 0, 2);
    eh.writeUInt16BE(e.attrs.length, 6);
    chunks.push(eh, e.attrs);
  }

  return wrapMrtRecord(
    MRT_TYPE_TABLE_DUMP_V2,
    options.afi === 4 ? MRT_SUBTYPE_RIB_IPV4_UNICAST : MRT_SUBTYPE_RIB_IPV6_UNICAST,
    Buffer.concat(chunks)
  );
}

describe('MRT TABLE_DUMP_V2 parser & BGP path cleaning', () => {
  it('cleans prepending and rejects AS_SET, confederation segments, loops, reserved ASNs, and short paths', () => {
    expect(isReservedOrPrivateAsn(0)).toBe(true);
    expect(isReservedOrPrivateAsn(AS_TRANS)).toBe(true);
    expect(isReservedOrPrivateAsn(64512)).toBe(true);
    expect(isReservedOrPrivateAsn(65536)).toBe(true);
    expect(isReservedOrPrivateAsn(4200000001)).toBe(true);
    expect(isReservedOrPrivateAsn(13335)).toBe(false);
    expect(isReservedOrPrivateAsn(396982)).toBe(false);

    // Prepending 折叠
    const prepended = encodeAsPathAttrValue(
      [{ segType: AS_PATH_SEG_SEQUENCE, asns: [3356, 3356, 174, 7922, 7922] }],
      4
    );
    expect(cleanBgpAsPath(prepended)).toEqual({ path: [3356, 174, 7922] });

    // AS_SET(1) 跳过
    const withAsSet = encodeAsPathAttrValue(
      [
        { segType: AS_PATH_SEG_SEQUENCE, asns: [3356, 174] },
        { segType: AS_PATH_SEG_SET, asns: [7922, 701] },
      ],
      4
    );
    expect(cleanBgpAsPath(withAsSet)).toEqual({ path: null, skipReason: 'bad_segment' });

    // AS_CONFED_SEQUENCE(3) / AS_CONFED_SET(4) 跳过
    const withConfedSeq = encodeAsPathAttrValue(
      [
        { segType: AS_PATH_SEG_CONFED_SEQUENCE, asns: [65001] },
        { segType: AS_PATH_SEG_SEQUENCE, asns: [174, 7922] },
      ],
      4
    );
    expect(cleanBgpAsPath(withConfedSeq)).toEqual({ path: null, skipReason: 'bad_segment' });

    const withConfedSet = encodeAsPathAttrValue(
      [
        { segType: AS_PATH_SEG_SEQUENCE, asns: [174] },
        { segType: AS_PATH_SEG_CONFED_SET, asns: [65002, 65003] },
      ],
      4
    );
    expect(cleanBgpAsPath(withConfedSet)).toEqual({ path: null, skipReason: 'bad_segment' });

    // 非连续环路跳过
    const loopPath = encodeAsPathAttrValue(
      [{ segType: AS_PATH_SEG_SEQUENCE, asns: [174, 2914, 174, 7922] }],
      4
    );
    expect(cleanBgpAsPath(loopPath)).toEqual({ path: null, skipReason: 'loop' });

    // 保留 / 私网 ASN 跳过
    const reservedPath = encodeAsPathAttrValue(
      [{ segType: AS_PATH_SEG_SEQUENCE, asns: [174, 64512, 7922] }],
      4
    );
    expect(cleanBgpAsPath(reservedPath)).toEqual({ path: null, skipReason: 'reserved_asn' });

    // 折叠后长度 < 2 跳过
    const shortAfterFold = encodeAsPathAttrValue(
      [{ segType: AS_PATH_SEG_SEQUENCE, asns: [7922, 7922, 7922] }],
      4
    );
    expect(cleanBgpAsPath(shortAfterFold)).toEqual({ path: null, skipReason: 'short' });

    // 2-byte AS_PATH + RFC 6793 AS4_PATH 合并
    const as2WithTrans = encodeAsPathAttrValue(
      [{ segType: AS_PATH_SEG_SEQUENCE, asns: [174, AS_TRANS] }],
      2
    );
    const as4Tail = encodeAsPathAttrValue(
      [{ segType: AS_PATH_SEG_SEQUENCE, asns: [396982] }],
      4
    );
    expect(
      cleanBgpAsPath(as2WithTrans, { peerIsAs4: false, as4PathBuf: as4Tail })
    ).toEqual({ path: [174, 396982] });
  });

  it('decodes fragmented binary MRT TABLE_DUMP_V2 fixtures (IPv4/IPv6, MOAS, 2/4-byte ASN, dedup) into bgp-adj.bin & DatasetStore.lookup()', () => {
    const peerTable = encodePeerIndexTable('route-views2', [
      { isIpv6: false, isAs4: true, ipBytes: Buffer.from([128, 223, 0, 1]), asn: 3356 },
      { isIpv6: false, isAs4: false, ipBytes: Buffer.from([128, 223, 0, 2]), asn: 2914 },
      {
        isIpv6: true,
        isAs4: true,
        ipBytes: Buffer.from('20010500000000000000000000000001', 'hex'),
        asn: 1299,
      },
    ]);

    // 73.158.20.0/24 -> AS7922 (Comcast), peer0 (prepended 3356->174->7922), peer1 (2-byte 2914->7922), peer2 (loop skipped)
    const v4Comcast = encodeRibRecord({
      afi: 4,
      seq: 1,
      prefixLen: 24,
      prefixBytes: Buffer.from([73, 158, 20]),
      entries: [
        {
          peerIndex: 0,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [3356, 3356, 174, 7922, 7922] }],
              4
            ),
            true // test extended-length BGP attribute header
          ),
        },
        {
          peerIndex: 1,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [2914, 7922] }],
              2
            )
          ),
        },
        {
          peerIndex: 2,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [1299, 174, 1299, 7922] }],
              4
            )
          ),
        },
      ],
    });

    // 同 collector 内跨记录重复 (peerIndex=0, 73.158.20.0/24, AS7922) 应被去重不重复计数；
    // 同前缀 MOAS 不同 originAsn (AS7018) 应分开归入 AS7018！
    const v4DupAndMoas = encodeRibRecord({
      afi: 4,
      seq: 2,
      prefixLen: 24,
      prefixBytes: Buffer.from([73, 158, 20]),
      entries: [
        {
          peerIndex: 0,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [3356, 174, 7922] }],
              4
            )
          ),
        },
        {
          peerIndex: 1,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [6453, 2914, 7018] }],
              4
            )
          ),
        },
      ],
    });

    // 73.158.21.0/24 -> AS7922 via 174 (second observation for 174, secondHop 3356 via 174), plus AS_SET / reserved / short
    const v4Comcast2 = encodeRibRecord({
      afi: 4,
      seq: 3,
      prefixLen: 24,
      prefixBytes: Buffer.from([73, 158, 21]),
      entries: [
        {
          peerIndex: 0,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [3356, 174, 7922] }],
              4
            )
          ),
        },
        {
          peerIndex: 1,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [
                { segType: AS_PATH_SEG_SEQUENCE, asns: [2914] },
                { segType: AS_PATH_SEG_SET, asns: [7922, 174] },
              ],
              4
            )
          ),
        },
        {
          peerIndex: 2,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [1299, 64512, 7922] }],
              4
            )
          ),
        },
      ],
    });

    // IPv6 RIB (2606:4700:4700::/48) -> 32-bit ASN 396982 -> 13335
    const v6Cloudflare = encodeRibRecord({
      afi: 6,
      seq: 4,
      prefixLen: 48,
      prefixBytes: Buffer.from('260647004700', 'hex'),
      entries: [
        {
          peerIndex: 2,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [1299, 396982, 13335] }],
              4
            )
          ),
        },
        {
          peerIndex: 0,
          attrs: encodeBgpAttr(
            BGP_ATTR_AS_PATH,
            encodeAsPathAttrValue(
              [{ segType: AS_PATH_SEG_SEQUENCE, asns: [13335] }],
              4
            )
          ),
        },
      ],
    });

    const fullCollector1 = Buffer.concat([
      peerTable,
      v4Comcast,
      v4DupAndMoas,
      v4Comcast2,
      v6Cloudflare,
    ]);

    // 第二采集点：允许相同 (peerIndex, prefix, origin) 跨采集点独立统计
    const fullCollector2 = Buffer.concat([peerTable, v4Comcast]);

    // 先验证增量分片解析（每片 7 字节，故意横跨 MRT 头部与属性边界）
    const decoder = new MrtTableDumpV2Decoder();
    for (let i = 0; i < fullCollector1.length; i += 7) {
      decoder.push(fullCollector1.subarray(i, i + 7));
    }
    const decStats = decoder.finish();
    expect(decStats.unparsedBytes).toBe(0);
    expect(decStats.recordsDecoded).toBe(5);

    const aggregator = new BgpAdjacencyAggregator({ dedupScope: 'collector' });
    aggregator.beginCollector('route-views2');
    for (let i = 0; i < fullCollector1.length; i += 11) {
      aggregator.ingestChunk(fullCollector1.subarray(i, i + 11));
    }
    aggregator.endCollector();

    aggregator.beginCollector('route-views.linx');
    aggregator.ingestChunk(fullCollector2);
    aggregator.endCollector();

    const { entries, stats } = aggregator.finalize();
    expect(stats.collectors).toEqual(['route-views2', 'route-views.linx']);
    expect(stats.skippedDuplicate).toBe(1);
    expect(stats.skippedLoop).toBe(2);
    expect(stats.skippedBadSegment).toBe(1);
    expect(stats.skippedReservedAsn).toBe(1);
    expect(stats.skippedShort).toBe(1);

    const bgpBuf = encodeBgpAdjacencyIndex(entries);
    expect(bgpBuf.toString('ascii', 0, 4)).toBe('IPQB');
    const decodedIdx = decodeBgpAdjacencyIndex(bgpBuf);
    const adj7922 = lookupBgpAdjacency(decodedIdx, 7922)!;
    expect(adj7922.neighbors).toEqual([
      { asn: 174, observedPaths: 3 },
      { asn: 2914, observedPaths: 2 },
    ]);
    expect(adj7922.secondHop).toEqual([{ asn: 3356, via: 174 }]);

    // 写入临时数据集目录，经 DatasetStore.lookup() 端到端断言 IPv4 与 IPv6
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-bgp-e2e-'));
    try {
      const s4 = ipv4ToInt('73.158.20.0')!;
      const e4 = ipv4ToInt('73.158.21.255')!;
      fs.writeFileSync(
        path.join(tmpDir, 'asn-v4.bin'),
        encodeRangeIndexV4(
          Uint32Array.from([s4]),
          Uint32Array.from([e4]),
          Uint32Array.from([7922])
        )
      );
      const cfParsed = parseIp('2606:4700:4700::1111')!;
      fs.writeFileSync(
        path.join(tmpDir, 'asn-v6.bin'),
        encodeRangeIndexV6Hi(
          BigUint64Array.from([cfParsed.ipv6Hi!]),
          BigUint64Array.from([cfParsed.ipv6Hi! + 0xffffn]),
          Uint32Array.from([13335])
        )
      );
      fs.writeFileSync(
        path.join(tmpDir, 'asn-meta.json'),
        JSON.stringify({
          '7922': { o: 'Comcast Cable', c: 'US', cat: 'isp', tv: 42193664, ad: '1997-02-14' },
          '174': { o: 'Cogent Communications', c: 'US', cat: 'isp' },
          '2914': { o: 'NTT America Inc.', c: 'US', cat: 'isp' },
          '13335': { o: 'Cloudflare Inc.', c: 'US', cat: 'hosting', tv: 2051840, ad: '2010-07-14' },
          '396982': { o: 'Google Cloud', c: 'US', cat: 'hosting' },
        })
      );
      fs.writeFileSync(path.join(tmpDir, 'bgp-adj.bin'), bgpBuf);
      fs.writeFileSync(
        path.join(tmpDir, 'bgp-meta.json'),
        JSON.stringify({
          scope: 'origin_asn',
          collectors: stats.collectors,
          snapshotDate: '2026-12-10',
          originAsnCount: entries.length,
        })
      );
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ version: 2, builtAt: '2026-12-10T00:00:00Z', sources: {} })
      );

      const store = new DatasetStore(tmpDir);
      const resV4 = store.lookup('73.158.20.5');
      expect(resV4.asn.asn).toBe(7922);
      expect(resV4.asn.allocatedDate).toBe('1997-02-14');
      expect(resV4.asn.isTier1).toBe(false);
      expect(resV4.asnScale).toEqual({
        ipv4Announced: 42193664,
        allocatedDate: '1997-02-14',
        isTier1: false,
      });
      expect(resV4.bgpAdjacency).toEqual({
        scope: 'origin_asn',
        neighbors: [
          { asn: 174, name: 'Cogent Communications', observedPaths: 3, tier1: true },
          { asn: 2914, name: 'NTT America Inc.', observedPaths: 2, tier1: true },
        ],
        secondHop: [{ asn: 3356, via: 174 }],
        collectors: ['route-views2', 'route-views.linx'],
        snapshotDate: '2026-12-10',
      });

      const resV6 = store.lookup('2606:4700:4700::1111');
      expect(resV6.asn.asn).toBe(13335);
      expect(resV6.bgpAdjacency).toEqual({
        scope: 'origin_asn',
        neighbors: [
          { asn: 396982, name: 'Google Cloud', observedPaths: 1, tier1: false },
        ],
        secondHop: [{ asn: 1299, via: 396982 }],
        collectors: ['route-views2', 'route-views.linx'],
        snapshotDate: '2026-12-10',
      });

      // 测试 scripts/build-bgp-adjacency.mjs --input 本地非压缩 MRT 夹具端到端构建
      const mrtFixture = path.join(tmpDir, 'rib.20261210.0000.mrt');
      const cliOutDir = path.join(tmpDir, 'cli-out');
      fs.writeFileSync(mrtFixture, fullCollector1);
      const cliRes = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          path.join(process.cwd(), 'scripts/build-bgp-adjacency.mjs'),
          '--input',
          `route-views2:${mrtFixture}`,
          '--min-origin-asns',
          '1',
          '--out-dir',
          cliOutDir,
        ],
        { encoding: 'utf8' }
      );
      expect(cliRes.status).toBe(0);
      expect(fs.existsSync(path.join(cliOutDir, 'bgp-adj.bin'))).toBe(true);
      expect(fs.existsSync(path.join(cliOutDir, 'bgp-adj.bin.sha256'))).toBe(true);
      const cliMeta = JSON.parse(
        fs.readFileSync(path.join(cliOutDir, 'bgp-meta.json'), 'utf8')
      );
      expect(cliMeta.scope).toBe('origin_asn');
      expect(cliMeta.snapshotDate).toBe('2026-12-10');
      expect(cliMeta.originAsnCount).toBe(3);
      expect(cliMeta.fileSizeBytes).toBeLessThan(5 * 1024 * 1024);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps previous in-memory dataset when bgp-adj.bin or bgp-meta.json is corrupt during hot-reload', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-bgp-reload-'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const relV1 = path.join(tmpRoot, 'rel-v1');
      const relBadBgp = path.join(tmpRoot, 'rel-bad-bgp');
      const linkPath = path.join(tmpRoot, 'data');

      const writeBase = (dir: string, builtAt: string) => {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'asn-v4.bin'),
          encodeRangeIndexV4(
            Uint32Array.from([ipv4ToInt('73.158.20.0')!]),
            Uint32Array.from([ipv4ToInt('73.158.20.255')!]),
            Uint32Array.from([7922])
          )
        );
        fs.writeFileSync(
          path.join(dir, 'asn-meta.json'),
          JSON.stringify({ '7922': { o: 'Comcast Cable', c: 'US', cat: 'isp' } })
        );
        fs.writeFileSync(
          path.join(dir, 'manifest.json'),
          JSON.stringify({ version: 2, builtAt, sources: {} })
        );
      };

      writeBase(relV1, '2026-12-10T01:00:00Z');
      fs.writeFileSync(
        path.join(relV1, 'bgp-adj.bin'),
        encodeBgpAdjacencyIndex([
          {
            originAsn: 7922,
            neighbors: [{ asn: 174, observedPaths: 10 }],
            secondHop: [],
          },
        ])
      );
      fs.writeFileSync(
        path.join(relV1, 'bgp-meta.json'),
        JSON.stringify({
          scope: 'origin_asn',
          collectors: ['route-views2'],
          snapshotDate: '2026-12-10',
        })
      );

      fs.symlinkSync(relV1, linkPath);
      const store = new DatasetStore(linkPath);
      expect(store.lookup('73.158.20.5').bgpAdjacency?.neighbors[0]?.asn).toBe(174);

      writeBase(relBadBgp, '2026-12-10T02:00:00Z');
      fs.writeFileSync(path.join(relBadBgp, 'bgp-adj.bin'), Buffer.from('BADMAGIC1234'));
      const tmpLink = `${linkPath}.next`;
      fs.symlinkSync(relBadBgp, tmpLink);
      fs.renameSync(tmpLink, linkPath);

      store.forceReload();
      expect(errSpy).toHaveBeenCalled();
      expect(store.getMetadata().builtAt).toBe('2026-12-10T01:00:00Z');
      expect(store.lookup('73.158.20.5').bgpAdjacency?.neighbors[0]?.asn).toBe(174);
    } finally {
      errSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('survives --max-old-space-size=320 dual-bundle forceReload() + concurrent lookups without OOM', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-320mb-'));
    try {
      const realDataDir = process.env.IPQC_DATA_DIR?.trim();
      const hasRealData =
        Boolean(realDataDir) &&
        fs.existsSync(path.join(realDataDir!, 'manifest.json')) &&
        fs.existsSync(path.join(realDataDir!, 'geo-v4.bin'));

      // 构造 88,000 个源 ASN 的满负荷 bgp-adj.bin（模拟多采集点真实规模 ~3.7MB，控制在 < 5MB）
      const fullBgpEntries = Array.from({ length: 88_000 }, (_, idx) => {
        const originAsn = 1000 + idx;
        return {
          originAsn,
          neighbors: [
            { asn: 174, observedPaths: 50 + (idx % 100) },
            { asn: 2914, observedPaths: 20 + (idx % 40) },
            { asn: 3356, observedPaths: 10 + (idx % 20) },
          ],
          secondHop: [
            { asn: 1299, via: 174 },
            { asn: 6453, via: 174 },
            { asn: 3257, via: 2914 },
            { asn: 6762, via: 3356 },
          ],
        };
      });
      const fullBgpBin = encodeBgpAdjacencyIndex(fullBgpEntries);
      expect(fullBgpBin.byteLength).toBeLessThan(5 * 1024 * 1024);

      const relV1 = path.join(tmpRoot, 'rel-v1');
      const relV2 = path.join(tmpRoot, 'rel-v2');
      const dataLink = path.join(tmpRoot, 'data');
      fs.mkdirSync(relV1, { recursive: true });
      fs.mkdirSync(relV2, { recursive: true });

      const populateRelease = (dir: string, builtAt: string) => {
        if (hasRealData && realDataDir) {
          for (const fname of fs.readdirSync(realDataDir)) {
            if (fname === 'manifest.json' || fname === 'bgp-adj.bin' || fname === 'bgp-meta.json') {
              continue;
            }
            const src = path.join(realDataDir, fname);
            if (fs.statSync(src).isFile()) {
              fs.symlinkSync(src, path.join(dir, fname));
            }
          }
          const origManifest = JSON.parse(
            fs.readFileSync(path.join(realDataDir, 'manifest.json'), 'utf8')
          );
          fs.writeFileSync(
            path.join(dir, 'manifest.json'),
            JSON.stringify({ ...origManifest, builtAt })
          );
        } else {
          fs.writeFileSync(
            path.join(dir, 'asn-v4.bin'),
            encodeRangeIndexV4(
              Uint32Array.from([ipv4ToInt('73.158.20.0')!]),
              Uint32Array.from([ipv4ToInt('73.158.20.255')!]),
              Uint32Array.from([7922])
            )
          );
          fs.writeFileSync(
            path.join(dir, 'asn-meta.json'),
            JSON.stringify({ '7922': { o: 'Comcast Cable', c: 'US', cat: 'isp' } })
          );
          fs.writeFileSync(
            path.join(dir, 'manifest.json'),
            JSON.stringify({ version: 2, builtAt, sources: {} })
          );
        }
        fs.writeFileSync(path.join(dir, 'bgp-adj.bin'), fullBgpBin);
        fs.writeFileSync(
          path.join(dir, 'bgp-meta.json'),
          JSON.stringify({
            scope: 'origin_asn',
            collectors: ['route-views2', 'route-views.eqix', 'route-views.linx'],
            snapshotDate: '2026-12-10',
            originAsnCount: 88_000,
          })
        );
      };

      populateRelease(relV1, '2026-12-10T01:00:00Z');
      populateRelease(relV2, '2026-12-10T02:00:00Z');
      fs.symlinkSync(relV1, dataLink);

      const runnerScript = path.join(tmpRoot, 'mem-bench.ts');
      fs.writeFileSync(
        runnerScript,
        `
import fs from 'node:fs';
import { DatasetStore } from ${JSON.stringify(path.join(process.cwd(), 'src/lib/datasets/store.ts'))};

async function main() {
  const dataLink = process.argv[2];
  const relV2 = process.argv[3];
  const store = new DatasetStore(dataLink);

  let rssPeak = process.memoryUsage().rss;
  let heapPeak = process.memoryUsage().heapUsed;
  const sample = () => {
    const m = process.memoryUsage();
    if (m.rss > rssPeak) rssPeak = m.rss;
    if (m.heapUsed > heapPeak) heapPeak = m.heapUsed;
  };

  const ips = [
    '73.158.20.5',
    '129.250.35.250',
    '116.14.10.5',
    '1.1.1.1',
    '8.8.8.8',
    '2606:4700:4700::1111',
  ];

  // 冷启动加载与并发查询
  const initial = await Promise.all(ips.map((ip) => Promise.resolve(store.lookup(ip))));
  sample();
  if (!initial[0].datasetsLoaded) throw new Error('v1 datasets not loaded');
  const v1BuiltAt = store.getMetadata().builtAt;

  // 原子切换软链并执行双份并存热重载 + 并发查询
  const tmpLink = dataLink + '.next';
  fs.symlinkSync(relV2, tmpLink);
  fs.renameSync(tmpLink, dataLink);

  const reloadPromise = Promise.resolve().then(() => {
    store.forceReload();
    sample();
  });
  const concurrentLookups = Promise.all(
    Array.from({ length: 120 }, (_, i) => Promise.resolve(store.lookup(ips[i % ips.length])))
  );
  await Promise.all([reloadPromise, concurrentLookups]);
  sample();

  const v2BuiltAt = store.getMetadata().builtAt;
  if (v2BuiltAt === v1BuiltAt) {
    throw new Error('forceReload did not switch to v2');
  }
  const after = store.lookup('73.158.20.5');
  if (after.asn.asn !== 7922 || !after.bgpAdjacency || after.bgpAdjacency.neighbors.length === 0) {
    throw new Error('BGP adjacency missing after hot-reload');
  }

  console.log(JSON.stringify({
    ok: true,
    hasRealMainDatasets: ${JSON.stringify(hasRealData)},
    bgpBytes: ${fullBgpBin.byteLength},
    v1BuiltAt,
    v2BuiltAt,
    rssPeakMb: Number((rssPeak / 1048576).toFixed(1)),
    heapUsedPeakMb: Number((heapPeak / 1048576).toFixed(1)),
    arrayBuffersMb: Number((process.memoryUsage().arrayBuffers / 1048576).toFixed(1)),
  }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`
      );

      const child = spawnSync(
        process.execPath,
        ['--max-old-space-size=320', '--import', 'tsx', runnerScript, dataLink, relV2],
        { encoding: 'utf8', timeout: 30_000 }
      );

      if (child.status !== 0) {
        throw new Error(
          `320MB subprocess failed (status=${child.status}):\nstdout=${child.stdout}\nstderr=${child.stderr}`
        );
      }

      const report = JSON.parse(child.stdout.trim().split('\n').pop()!);
      console.info('[320MB reload benchmark]', report);
      expect(report.ok).toBe(true);
      expect(report.bgpBytes).toBeLessThan(5 * 1024 * 1024);
      expect(report.heapUsedPeakMb).toBeLessThan(320);
      expect(report.rssPeakMb).toBeLessThan(440);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
