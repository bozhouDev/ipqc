#!/usr/bin/env node
/**
 * 从 RouteViews 公开归档下载最新 MRT TABLE_DUMP_V2 RIB 快照（或读取 --input 本地夹具），
 * 通过系统 `bzip2 -dc` 流式解压并送入 mrt-parser.ts 解析，生成紧凑二进制索引：
 * - bgp-adj.bin（魔数 IPQB，基于排序 Uint32Array Block-CSR，全表内存 < 5MB）
 * - bgp-adj.bin.sha256
 * - bgp-meta.json + bgp-meta.json.sha256
 *
 * 数据来源：University of Oregon Route Views Project（CC BY 4.0）
 *
 * 用法：
 *   pnpm exec tsx scripts/build-bgp-adjacency.mjs [--max-collectors 3] [--out-dir data]
 *   pnpm exec tsx scripts/build-bgp-adjacency.mjs --input /tmp/wide.rib.bz2 --out-dir /tmp/out
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import {
  decodeBgpAdjacencyIndex,
  encodeBgpAdjacencyIndex,
  lookupBgpAdjacency,
} from '../src/lib/datasets/binary-format.ts';
import { BgpAdjacencyAggregator } from '../src/lib/datasets/mrt-parser.ts';

const USER_AGENT = 'ipqc-bgp-builder/1.0 (+https://ipqc.cc)';
const DEFAULT_COLLECTORS = ['route-views2', 'route-views.eqix', 'route-views.linx'];
const MAX_BGP_BIN_BYTES = 5 * 1024 * 1024; // 5MB 内存硬上限

function parseArgs(argv) {
  const opts = {
    outDir: process.env.IPQC_DATA_DIR || path.join(process.cwd(), 'data'),
    inputs: [],
    collectors: [...DEFAULT_COLLECTORS],
    maxCollectors: DEFAULT_COLLECTORS.length,
    minOriginAsns: null,
    timeoutMs: 240_000,
    dedupScope: 'record',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg === '--input' && argv[i + 1]) {
      opts.inputs.push(argv[++i]);
    } else if (arg === '--collectors' && argv[i + 1]) {
      opts.collectors = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--max-collectors' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 1) opts.maxCollectors = n;
    } else if (arg === '--min-origin-asns' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 0) opts.minOriginAsns = n;
    } else if (arg === '--timeout-ms' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 5000) opts.timeoutMs = n;
    } else if (arg === '--dedup-scope' && argv[i + 1]) {
      const scope = argv[++i];
      if (scope === 'collector' || scope === 'record') opts.dedupScope = scope;
    }
  }
  return opts;
}

function collectorBaseUrl(name) {
  if (name === 'route-views2' || name === 'bgpdata') {
    return 'https://archive.routeviews.org/bgpdata';
  }
  return `https://archive.routeviews.org/${name}/bgpdata`;
}

async function fetchText(url, timeoutMs = 20_000) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

async function resolveLatestRibUrl(collectorName) {
  const base = collectorBaseUrl(collectorName);
  const rootHtml = await fetchText(`${base}/`);
  const months = Array.from(
    new Set(rootHtml.match(/20\d{2}\.\d{2}/g) || [])
  ).sort();
  if (months.length === 0) {
    throw new Error(`No YYYY.MM directories found at ${base}/`);
  }

  // 从最新月份倒序查找（避开服务器提前创建但尚无 RIB 的未来月份目录）
  for (let i = months.length - 1; i >= Math.max(0, months.length - 3); i--) {
    const ym = months[i];
    const ribsUrl = `${base}/${ym}/RIBS/`;
    try {
      const html = await fetchText(ribsUrl);
      const files = Array.from(
        new Set(html.match(/rib\.\d{8}\.\d{4}\.bz2/g) || [])
      ).sort();
      if (files.length > 0) {
        const latestFile = files[files.length - 1];
        const m = /^rib\.(\d{4})(\d{2})(\d{2})\.(\d{4})\.bz2$/.exec(latestFile);
        const snapshotDate = m ? `${m[1]}-${m[2]}-${m[3]}` : null;
        return {
          url: `${ribsUrl}${latestFile}`,
          filename: latestFile,
          snapshotDate,
        };
      }
    } catch {
      // try older month
    }
  }

  throw new Error(`No rib.*.bz2 snapshot found for collector ${collectorName}`);
}

function isBzip2File(filePath) {
  if (filePath.endsWith('.bz2')) return true;
  const fd = fs.openSync(filePath, 'r');
  try {
    const magic = Buffer.alloc(3);
    const read = fs.readSync(fd, magic, 0, 3, 0);
    return read === 3 && magic.toString('ascii') === 'BZh';
  } finally {
    fs.closeSync(fd);
  }
}

async function streamMrtSourceIntoAggregator({
  sourceStream,
  compressedBz2,
  aggregator,
  collectorName,
  onRssSample,
}) {
  aggregator.beginCollector(collectorName);
  let inputBytes = 0;

  const byteCounter = new Transform({
    transform(chunk, _enc, cb) {
      inputBytes += chunk.length;
      onRssSample();
      cb(null, chunk);
    },
  });

  if (!compressedBz2) {
    await new Promise((resolve, reject) => {
      sourceStream.on('error', reject);
      byteCounter.on('error', reject);
      byteCounter.on('data', (chunk) => {
        try {
          aggregator.ingestChunk(chunk);
        } catch (err) {
          reject(err);
        }
      });
      byteCounter.on('end', resolve);
      sourceStream.pipe(byteCounter);
    });
    const stats = aggregator.endCollector();
    return { inputBytes, stats };
  }

  // 通过系统 bzip2 -dc 管道流式解压并解析
  const bzip2Proc = spawn('bzip2', ['-dc'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderrMsg = '';
  bzip2Proc.stderr.on('data', (d) => {
    if (stderrMsg.length < 2048) stderrMsg += d.toString('utf8');
  });

  const procDone = new Promise((resolve, reject) => {
    bzip2Proc.on('error', reject);
    bzip2Proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`bzip2 -dc exited with code ${code}: ${stderrMsg.trim()}`));
    });
  });

  const parseDone = new Promise((resolve, reject) => {
    bzip2Proc.stdout.on('error', reject);
    bzip2Proc.stdout.on('data', (chunk) => {
      onRssSample();
      try {
        aggregator.ingestChunk(chunk);
      } catch (err) {
        bzip2Proc.kill('SIGKILL');
        reject(err);
      }
    });
    bzip2Proc.stdout.on('end', resolve);
  });

  sourceStream.on('error', (err) => {
    bzip2Proc.stdin.destroy(err);
    bzip2Proc.kill('SIGTERM');
  });
  byteCounter.on('error', (err) => {
    bzip2Proc.stdin.destroy(err);
    bzip2Proc.kill('SIGTERM');
  });
  bzip2Proc.stdin.on('error', (err) => {
    if (err && err.code !== 'EPIPE') {
      sourceStream.destroy(err);
    }
  });

  sourceStream.pipe(byteCounter).pipe(bzip2Proc.stdin);

  await Promise.all([procDone, parseDone]);
  const stats = aggregator.endCollector();
  if (stats.unparsedBytes !== 0) {
    throw new Error(
      `Collector ${collectorName} ended with ${stats.unparsedBytes} unparsed trailing bytes`
    );
  }
  return { inputBytes, stats };
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function extractSnapshotDateFromName(name) {
  const m = /(\d{4})[-.]?(\d{2})[-.]?(\d{2})/.exec(name);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  let rssPeakBytes = process.memoryUsage().rss;
  const sampleRss = () => {
    const rss = process.memoryUsage().rss;
    if (rss > rssPeakBytes) rssPeakBytes = rss;
  };

  let totalLocalInputFileBytes = 0;
  const resolvedInputs = opts.inputs.map((rawInput) => {
    let collectorName;
    let filePath;
    const colonIdx = rawInput.indexOf(':');
    if (colonIdx > 0 && !fs.existsSync(rawInput) && fs.existsSync(rawInput.slice(colonIdx + 1))) {
      collectorName = rawInput.slice(0, colonIdx);
      filePath = path.resolve(rawInput.slice(colonIdx + 1));
    } else {
      filePath = path.resolve(rawInput);
      collectorName = path.basename(filePath).replace(/\.(mrt|rib)(\.bz2)?$/i, '') || 'fixture';
    }
    if (!fs.existsSync(filePath)) {
      throw new Error(`Input file not found: ${filePath}`);
    }
    totalLocalInputFileBytes += fs.statSync(filePath).size;
    return { collectorName, filePath };
  });

  // 小夹具（< 5MB）默认启用全 collector 精确跨记录去重；大快照（>= 5MB）使用省内存 record+连续分片去重
  const dedupScope =
    opts.inputs.length > 0 &&
    totalLocalInputFileBytes < 5 * 1024 * 1024 &&
    !process.argv.includes('--dedup-scope')
      ? 'collector'
      : opts.dedupScope;
  const aggregator = new BgpAdjacencyAggregator({ dedupScope });

  let totalInputBytes = 0;
  let latestSnapshotDate = null;
  const succeededCollectors = [];

  if (resolvedInputs.length > 0) {
    for (const { collectorName, filePath } of resolvedInputs) {
      const compressed = isBzip2File(filePath);
      console.log(`[bgp] 解析本地夹具 ${collectorName} (${filePath}, bz2=${compressed})...`);
      const { inputBytes, stats } = await streamMrtSourceIntoAggregator({
        sourceStream: fs.createReadStream(filePath),
        compressedBz2: compressed,
        aggregator,
        collectorName,
        onRssSample: sampleRss,
      });
      totalInputBytes += inputBytes;
      succeededCollectors.push(collectorName);
      const sd = extractSnapshotDateFromName(path.basename(filePath));
      if (sd && (!latestSnapshotDate || sd > latestSnapshotDate)) {
        latestSnapshotDate = sd;
      }
      console.log(
        `  ✓ ${collectorName}: records=${stats.recordsDecoded}, input=${(inputBytes / 1048576).toFixed(2)}MB`
      );
    }
  } else {
    const targetCollectors = opts.collectors.slice(0, opts.maxCollectors);
    for (const collectorName of targetCollectors) {
      try {
        const resolved = await resolveLatestRibUrl(collectorName);
        console.log(`[bgp] 下载并流式解析 ${collectorName}: ${resolved.url}`);
        const res = await fetch(resolved.url, {
          redirect: 'follow',
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(opts.timeoutMs),
        });
        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status} downloading ${resolved.url}`);
        }
        const { inputBytes, stats } = await streamMrtSourceIntoAggregator({
          sourceStream: Readable.fromWeb(res.body),
          compressedBz2: true,
          aggregator,
          collectorName,
          onRssSample: sampleRss,
        });
        totalInputBytes += inputBytes;
        succeededCollectors.push(collectorName);
        if (
          resolved.snapshotDate &&
          (!latestSnapshotDate || resolved.snapshotDate > latestSnapshotDate)
        ) {
          latestSnapshotDate = resolved.snapshotDate;
        }
        console.log(
          `  ✓ ${collectorName}: records=${stats.recordsDecoded}, input=${(inputBytes / 1048576).toFixed(2)}MB, rss=${(process.memoryUsage().rss / 1048576).toFixed(1)}MB`
        );
      } catch (err) {
        console.warn(`  [warn] Collector ${collectorName} 失败: ${err.message}`);
      }
    }

    if (succeededCollectors.length === 0) {
      throw new Error('All RouteViews collectors failed');
    }
  }

  sampleRss();
  const { entries, stats } = aggregator.finalize({
    topNeighbors: 8,
    topSecondHop: 6,
  });
  const minOrigins =
    opts.minOriginAsns !== null
      ? opts.minOriginAsns
      : opts.inputs.length > 0
        ? 1
        : 50_000;

  if (entries.length < minOrigins) {
    throw new Error(
      `BGP quality gate failed: originAsnCount=${entries.length} < required ${minOrigins}`
    );
  }

  const binBuf = encodeBgpAdjacencyIndex(entries);
  if (binBuf.byteLength > MAX_BGP_BIN_BYTES) {
    throw new Error(
      `bgp-adj.bin exceeds 5MB limit: ${binBuf.byteLength} bytes > ${MAX_BGP_BIN_BYTES}`
    );
  }

  // 反解与自检抽样
  const decoded = decodeBgpAdjacencyIndex(binBuf);
  if (decoded.originCount !== entries.length) {
    throw new Error('Decoded bgp-adj.bin originCount mismatch');
  }
  if (entries.length > 0) {
    const sample = entries[Math.floor(entries.length / 2)];
    const probed = lookupBgpAdjacency(decoded, sample.originAsn);
    if (!probed || probed.neighbors.length !== sample.neighbors.length) {
      throw new Error(`Decoded bgp-adj.bin lookup mismatch for AS${sample.originAsn}`);
    }
  }

  sampleRss();
  const parseMs = Date.now() - t0;
  const rssPeakMb = Number((rssPeakBytes / 1048576).toFixed(1));
  const snapshotDate = latestSnapshotDate || new Date().toISOString().slice(0, 10);
  const binSha256 = sha256Hex(binBuf);

  const meta = {
    scope: 'origin_asn',
    collectors: succeededCollectors,
    snapshotDate,
    originAsnCount: entries.length,
    inputBytes: totalInputBytes,
    parseMs,
    rssPeakMb,
    fileSizeBytes: binBuf.byteLength,
    sha256: binSha256,
    attribution:
      'University of Oregon Route Views Project (https://www.routeviews.org/, CC BY 4.0)',
    stats: {
      entriesTotal: stats.entriesTotal,
      entriesKept: stats.entriesKept,
      skippedNoAsPath: stats.skippedNoAsPath,
      skippedBadSegment: stats.skippedBadSegment,
      skippedReservedAsn: stats.skippedReservedAsn,
      skippedLoop: stats.skippedLoop,
      skippedShort: stats.skippedShort,
      skippedDuplicate: stats.skippedDuplicate,
    },
    builtAt: new Date().toISOString(),
  };

  const metaStr = JSON.stringify(meta, null, 2);
  const metaSha256 = sha256Hex(Buffer.from(metaStr, 'utf8'));

  fs.mkdirSync(opts.outDir, { recursive: true });
  const tmpBin = path.join(opts.outDir, `.bgp-adj.bin.tmp-${process.pid}`);
  const tmpBinSha = path.join(opts.outDir, `.bgp-adj.bin.sha256.tmp-${process.pid}`);
  const tmpMeta = path.join(opts.outDir, `.bgp-meta.json.tmp-${process.pid}`);
  const tmpMetaSha = path.join(opts.outDir, `.bgp-meta.json.sha256.tmp-${process.pid}`);

  fs.writeFileSync(tmpBin, binBuf);
  fs.writeFileSync(tmpBinSha, `${binSha256}  bgp-adj.bin\n`, 'utf8');
  fs.writeFileSync(tmpMeta, metaStr, 'utf8');
  fs.writeFileSync(tmpMetaSha, `${metaSha256}  bgp-meta.json\n`, 'utf8');

  fs.renameSync(tmpBin, path.join(opts.outDir, 'bgp-adj.bin'));
  fs.renameSync(tmpBinSha, path.join(opts.outDir, 'bgp-adj.bin.sha256'));
  fs.renameSync(tmpMeta, path.join(opts.outDir, 'bgp-meta.json'));
  fs.renameSync(tmpMetaSha, path.join(opts.outDir, 'bgp-meta.json.sha256'));

  console.log(
    `\n✅ BGP 观测邻接索引构建完成: origins=${meta.originAsnCount}, size=${(meta.fileSizeBytes / 1048576).toFixed(2)}MB, parseMs=${meta.parseMs}, rssPeak=${meta.rssPeakMb}MB -> ${opts.outDir}`
  );
}

main().catch((err) => {
  console.error('\n❌ BGP 观测邻接构建失败:', err);
  process.exit(1);
});
