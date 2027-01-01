import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AsnScaleInfo,
  BgpAdjacencyInfo,
  DatasetSourceMeta,
  GeoReference,
} from '@/types/ipqc';
import {
  type Avastel1dIndexV4,
  type BgpAdjacencyIndex,
  CLOUD_KIND_CDN_EDGE,
  CLOUD_KIND_DATACENTER,
  CLOUD_KIND_RELAY,
  CLOUD_KIND_VPN,
  CLOUD_KIND_WARP,
  decodeAvastel1dIndexV4,
  decodeBgpAdjacencyIndex,
  decodeRangeIndexV4,
  decodeRangeIndexV6Compat,
  decodeRangeIndexV6Full,
  decodeRangeIndexV6Hi,
  decodeRiskIndexV4,
  DROP_FLAG_BOT_PROXY,
  DROP_FLAG_SPAMHAUS,
  lookupAvastel1dV4,
  lookupBgpAdjacency,
  lookupNeighbor24V4,
  lookupRangeIndexV4,
  lookupRangeIndexV6Compat,
  lookupRangeIndexV6Full,
  lookupRangeIndexV6Hi,
  lookupRiskIpV4,
  type RangeIndexV4,
  type RangeIndexV6Compat,
  type RangeIndexV6Full,
  type RangeIndexV6Hi,
  RISK_V6_FLAG_BLOCKLIST_DE,
  type RiskIndexV4,
} from './binary-format';
import { parseIp, type ParsedIp } from './ip-utils';
import {
  buildOwnLibraryRuntimeIndex,
  lookupOwnLibrary,
  matchCuratedLeasingEntity,
  type OwnLibraryRuntimeIndex,
  type PublicOwnLibraryDerived,
} from './own-library';
import { resolveEffectiveAsnCategory } from './asn-classify';
import { isTier1Asn } from './tier1-asns';
import { type GeoReferenceIndex, openReferences } from './geo-references';

export { matchCuratedLeasingEntity };

export interface CompactAsnMeta {
  /** organization name */
  o: string;
  /** country code */
  c?: string;
  /** ipverse category (isp, hosting, business, education_research, government_admin...) */
  cat?: string;
  /** networkRole */
  r?: string;
  /** handle */
  h?: string;
  /** domain */
  d?: string;
  /** 自研免费 ASN 污染密度（每 10,000 个宣告 IPv4 中的命中数，整数） */
  pd?: number;
  /** 该 ASN 命中的高置信风险/VPN IP 总数 */
  fc?: number;
  /** 该 ASN 宣告 IPv4 总数 */
  tv?: number;
  /** RIR 登记的 ASN 分配日期（YYYY-MM-DD） */
  ad?: string;
  /** 是否在 Spamhaus ASN-DROP 中 */
  drop?: boolean;
}

export interface BgpAdjacencyMeta {
  scope: 'prefix' | 'origin_asn';
  collectors: string[];
  snapshotDate: string;
  originAsnCount?: number;
  inputBytes?: number;
  parseMs?: number;
  rssPeakMb?: number;
  fileSizeBytes?: number;
}

export interface DatasetManifest {
  version: number;
  unavailableReferences?: string[];
  builtAt: string;
  sources: Record<string, DatasetSourceMeta>;
}

export interface OfflineLookupResult {
  datasetsLoaded: boolean;
  builtAt: string | null;
  asn: {
    asn: number | null;
    org: string | null;
    country: string | null;
    category: string | null;
    networkRole: string | null;
    handle: string | null;
    domain: string | null;
    /** 自研免费 ASN 污染密度（0..1，= pd / 10000） */
    pollutionRate: number | null;
    flaggedIps: number;
    totalIpv4: number;
    inAsnDrop: boolean;
    /** RIR 登记的 ASN 分配日期（YYYY-MM-DD） */
    allocatedDate?: string | null;
    /** 是否为国际无 transit 费 Tier 1 骨干网络 */
    isTier1?: boolean;
  };
  /** 第一关 ASN 规模与骨干标识（仅作展示，不单独改类型或分数） */
  asnScale?: AsnScaleInfo;
  /** 批次 7：RouteViews BGP 观测邻接（仅作展示，不标商业上游、不改分） */
  bgpAdjacency?: BgpAdjacencyInfo;
  geo: {
    countryCode: string | null;
    region: string | null;
    city: string | null;
    source: string | null;
  };
  /** 仅在报告详情中显示，不能进入定位投票、证据计数或评分。 */
  geoReferences?: GeoReference[];
  ipLocateDomain?: string;
  /** 兼容已使用旧版 v2 本地完整索引的部署。v3 对照库不写入这里。 */
  geoLite2?: {
    countryCode: string | null;
    region: string | null;
    city: string | null;
    source: string | null;
  } | null;
  /** 第二离线地理源（sapics/user-country PDDL） */
  secondaryGeoCountry: string | null;
  registeredCountry: string | null;
  risk: {
    ipsumHits: number;
    inBitwire: boolean;
    inBitwireInbound: boolean;
    isTorExit: boolean;
    isBotProxy: boolean;
    inSpamhausDrop: boolean;
    inBlocklistDe?: boolean;
    /** avastel 1 天名单独立提示（不复用 5 天名单 BOT_PROXY，不计分） */
    avastel1d?: {
      matched: boolean;
      source: 'avastel_1d';
      lastObserved: string;
    } | null;
  };
  /** 自有库派生查询结果（仅含允许公开的派生字段，严格遵守 3.0 隔离规则） */
  ownLibrary?: {
    vpnEntry?: {
      matched: boolean;
      provider: string | null;
      observedAt: string;
    } | null;
    openProxy?: {
      matched: boolean;
      observedAt: string;
      source: string;
    } | null;
    curatedIspProxyAsn?: {
      matched: boolean;
      entry: string;
      source: string;
    } | null;
  } | null;
  neighbor24: {
    cidr24: string | null;
    flaggedCount: number;
    highConfidenceCount: number;
  };
  cloud: {
    matched: boolean;
    provider: string | null;
    isDatacenter: boolean;
    isCdnEdge: boolean;
    isRelay: boolean;
    isVpn: boolean;
    isWarp?: boolean;
  };
}

interface DatasetBundle {
  manifest: DatasetManifest;
  references: GeoReferenceIndex[];
  unavailableReferences: string[];
  /** 目标 manifest.json 的 dev:ino:size:mtimeMs 指纹（可靠感知目录软链原子切换） */
  manifestFingerprint: string;
  asnV4: RangeIndexV4 | null;
  asnV6: RangeIndexV6Hi | null;
  asnMeta: Record<string, CompactAsnMeta>;
  // These are the backing buffers of the typed indexes, not duplicate data.
  binaryFiles: Map<string, Buffer>;
  asnMetaDigest: string;
  geoStringsDigest: string;
  geoV4: RangeIndexV4 | null;
  geoStrings: string[];
  geoV6: RangeIndexV6Hi | null;
  geoLite2V4: RangeIndexV4 | null;
  geoLite2Strings: string[];
  geoLite2V6: RangeIndexV6Hi | null;
  geo2V4: RangeIndexV4 | null;
  geo2V6: RangeIndexV6Hi | null;
  countryCodes: string[];
  regV4: RangeIndexV4 | null;
  regV6: RangeIndexV6Hi | null;
  riskV4: RiskIndexV4 | null;
  riskV6: RangeIndexV6Full | null;
  dropV4: RangeIndexV4 | null;
  dropV6: RangeIndexV6Full | null;
  cloudV4: RangeIndexV4 | null;
  cloudV6: RangeIndexV6Compat | null;
  cloudProviders: string[];
  torV6: Set<string>;
  bgpAdj: BgpAdjacencyIndex | null;
  bgpMeta: BgpAdjacencyMeta | null;
  avastel1dV4: Avastel1dIndexV4 | null;
  avastel1dV6: Map<string, string>;
  ownLibrary: OwnLibraryRuntimeIndex;
}

/** 公共 Anycast DNS 节点（绝不标记为 WARP 代理出口） */
const PUBLIC_CLOUDFLARE_DNS_IPS = new Set([
  '1.1.1.1',
  '1.0.0.1',
  '1.1.1.2',
  '1.0.0.2',
  '1.1.1.3',
  '1.0.0.3',
  '2606:4700:4700::1111',
  '2606:4700:4700::1001',
  '2606:4700:4700::1112',
  '2606:4700:4700::1002',
  '2606:4700:4700::1113',
  '2606:4700:4700::1003',
]);

/** 解析云/VPN/中继/WARP 位标志；命中 WARP 时剥离 isCdnEdge，确保不走普通 CDN Anycast 豁免 */
function decodeCloudEntry(
  cloudVal: number,
  cloudProviders: readonly string[],
  normalizedIp: string
): OfflineLookupResult['cloud'] {
  const kindFlags = (cloudVal >>> 16) & 0xff;
  const providerIdx = cloudVal & 0xffff;
  const isWarp =
    (kindFlags & CLOUD_KIND_WARP) !== 0 &&
    !PUBLIC_CLOUDFLARE_DNS_IPS.has(normalizedIp);
  return {
    matched: true,
    provider: cloudProviders[providerIdx] ?? null,
    isDatacenter: (kindFlags & CLOUD_KIND_DATACENTER) !== 0,
    isCdnEdge: isWarp ? false : (kindFlags & CLOUD_KIND_CDN_EDGE) !== 0,
    isRelay: (kindFlags & CLOUD_KIND_RELAY) !== 0,
    isVpn: (kindFlags & CLOUD_KIND_VPN) !== 0,
    isWarp,
  };
}

/** 正常热重载检测节流间隔（仅 1 次 statSync，可靠感知目录软链切换） */
const RELOAD_CHECK_INTERVAL_MS = 3_000;
/** 遇到损坏版本重载失败后的退避冷却期，防止每次请求重复读坏文件卡死 */
const FAILED_RELOAD_COOLDOWN_MS = 60_000;

/**
 * 严格读取可选二进制文件：
 * - 文件不存在：返回 null；
 * - 文件存在但读取失败或为空：抛出异常，中断本次热重载并保留旧版内存索引。
 */
function readBufferStrictIfExists(filePath: string, previous?: Buffer | null): Buffer | null {
  if (!fs.existsSync(filePath)) return null;
  // Compare in chunks so an unchanged file never needs a second full allocation.
  if (previous && fs.statSync(filePath).size === previous.length) {
    const fd = fs.openSync(filePath, 'r');
    try {
      const chunk = Buffer.allocUnsafe(Math.min(previous.length, 256 * 1024));
      let offset = 0;
      while (offset < previous.length) {
        const bytes = fs.readSync(fd, chunk, 0, Math.min(chunk.length, previous.length - offset), offset);
        if (!bytes || !previous.subarray(offset, offset + bytes).equals(chunk.subarray(0, bytes))) break;
        offset += bytes;
      }
      if (offset === previous.length) return previous;
    } finally {
      fs.closeSync(fd);
    }
  }
  const buf = fs.readFileSync(filePath);
  if (buf.byteLength === 0) {
    throw new Error(`Empty binary dataset file: ${path.basename(filePath)}`);
  }
  return buf;
}

/**
 * 严格读取可选 JSON 文件：
 * - 文件不存在：返回 fallback；
 * - 文件存在但 JSON 损坏：抛出异常，中断本次热重载并保留旧版内存索引。
 */
function readJsonStrictIfExists<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  const text = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(text) as T;
}

/** Avoid materializing another large string and object graph for an unchanged dictionary. */
function loadDictionary<T>(file: string, fallback: T, previous?: T, previousDigest?: string) {
  if (!fs.existsSync(file)) return { value: fallback, digest: '' };
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(256 * 1024);
    // Positional reads leave the file cursor at zero. Parse from this same open
    // file so that a concurrent rename cannot pair one digest with another value.
    let offset = 0;
    for (;;) {
      const bytes = fs.readSync(fd, chunk, 0, chunk.length, offset);
      if (!bytes) break;
      hash.update(chunk.subarray(0, bytes));
      offset += bytes;
    }
    const digest = hash.digest('hex');
    if (previous !== undefined && previousDigest === digest) return { value: previous, digest };
    return { value: JSON.parse(fs.readFileSync(fd, 'utf8')) as T, digest };
  } finally {
    fs.closeSync(fd);
  }
}

function statFingerprint(stat: fs.Stats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
}

export class DatasetStore {
  private readonly dataDir: string;
  private bundle: DatasetBundle | null = null;
  private lastCheckAt = 0;
  private lastFailedFingerprint: string | null = null;
  private failedCooldownUntil = 0;

  constructor(dataDir?: string) {
    this.dataDir =
      dataDir ||
      process.env.IPQC_DATA_DIR?.trim() ||
      path.join(process.cwd(), 'data');
  }

  private maybeLoad(force = false): DatasetBundle | null {
    const now = Date.now();
    if (!force && this.bundle && now - this.lastCheckAt < RELOAD_CHECK_INTERVAL_MS) {
      return this.bundle;
    }
    this.lastCheckAt = now;

    const manifestPath = path.join(this.dataDir, 'manifest.json');
    let stat: fs.Stats;
    try {
      // fs.statSync 自动穿透目录/文件软链，精确读取目标版本文件 inode 与 mtime
      stat = fs.statSync(manifestPath);
    } catch {
      return this.bundle;
    }

    const fingerprint = statFingerprint(stat);
    if (this.bundle && this.bundle.manifestFingerprint === fingerprint) {
      return this.bundle;
    }

    // 若与上次失败的坏版本指纹相同且仍在 60s 冷却期内，直接沿用旧内存版（避免高频重试坏盘）
    if (
      !force &&
      this.lastFailedFingerprint === fingerprint &&
      now < this.failedCooldownUntil
    ) {
      return this.bundle;
    }

    try {
      // 解析真实目录路径，确保本次加载的 15+ 文件全部来自同一快照目录（防止加载中途软链再次切换导致跨版本撕裂）
      const resolvedDir = fs.realpathSync(this.dataDir);
      const manifestRaw = JSON.parse(
        fs.readFileSync(path.join(resolvedDir, 'manifest.json'), 'utf8')
      ) as Partial<DatasetManifest>;

      if (
        !manifestRaw ||
        typeof manifestRaw.builtAt !== 'string' ||
        !manifestRaw.builtAt ||
        !manifestRaw.sources ||
        typeof manifestRaw.sources !== 'object'
      ) {
        throw new Error('Invalid manifest.json structure (missing builtAt or sources)');
      }

      const manifest = manifestRaw as DatasetManifest;
      // An in-place rebuild may leave v2 files on disk. Never re-enable their votes in v3.
      const legacyGeo = !(manifest.version >= 3);

      const prev = this.bundle;
      const binaryFiles = new Map<string, Buffer>();
      const readIndex = (name: string) => {
        const buf = readBufferStrictIfExists(
          path.join(/*turbopackIgnore: true*/ resolvedDir, name), prev?.binaryFiles.get(name),
        );
        if (buf) binaryFiles.set(name, buf);
        return buf;
      };
      const { value: asnMeta, digest: asnMetaDigest } = loadDictionary<Record<string, CompactAsnMeta>>(
        path.join(resolvedDir, 'asn-meta.json'), {}, prev?.asnMeta, prev?.asnMetaDigest,
      );
      const { value: geoStrings, digest: geoStringsDigest } = loadDictionary<string[]>(
        path.join(resolvedDir, 'geo-strings.json'), [], prev?.geoStrings, prev?.geoStringsDigest,
      );
      const asnV4Buf = readIndex('asn-v4.bin');
      const asnV6Buf = readIndex('asn-v6.bin');
      const geoV4Buf = readIndex('geo-v4.bin');
      const geoV6Buf = readIndex('geo-v6.bin');
      const geoLite2V4Buf = legacyGeo && readIndex('geo-geolite2-v4.bin');
      const geoLite2V6Buf = legacyGeo && readIndex('geo-geolite2-v6.bin');
      const geo2V4Buf = readIndex('geo2-v4.bin');
      const geo2V6Buf = readIndex('geo2-v6.bin');
      const regV4Buf = readIndex('reg-v4.bin');
      const regV6Buf = readIndex('reg-v6.bin');
      const riskV4Buf = readIndex('risk-v4.bin');
      const riskV6Buf = readIndex('risk-v6.bin');
      const dropV4Buf = readIndex('drop-v4.bin');
      const dropV6Buf = readIndex('drop-v6.bin');
      const cloudV4Buf = readIndex('cloud-v4.bin');
      const cloudV6Buf = readIndex('cloud-v6.bin');
      const bgpAdjBuf = readIndex('bgp-adj.bin');
      const avastel1dBuf = readIndex('avastel-1d.bin');

      const asnV4 = asnV4Buf ? decodeRangeIndexV4(asnV4Buf) : null;
      const asnV6 = asnV6Buf ? decodeRangeIndexV6Hi(asnV6Buf) : null;
      const geoV4 = geoV4Buf ? decodeRangeIndexV4(geoV4Buf) : null;
      const geoV6 = geoV6Buf ? decodeRangeIndexV6Hi(geoV6Buf) : null;
      const geoLite2V4 = geoLite2V4Buf ? decodeRangeIndexV4(geoLite2V4Buf) : null;
      const geoLite2V6 = geoLite2V6Buf ? decodeRangeIndexV6Hi(geoLite2V6Buf) : null;
      const geo2V4 = geo2V4Buf ? decodeRangeIndexV4(geo2V4Buf) : null;
      const geo2V6 = geo2V6Buf ? decodeRangeIndexV6Hi(geo2V6Buf) : null;
      const regV4 = regV4Buf ? decodeRangeIndexV4(regV4Buf) : null;
      const regV6 = regV6Buf ? decodeRangeIndexV6Hi(regV6Buf) : null;
      const riskV4 = riskV4Buf ? decodeRiskIndexV4(riskV4Buf) : null;
      const riskV6 = riskV6Buf ? decodeRangeIndexV6Full(riskV6Buf) : null;
      const dropV4 = dropV4Buf ? decodeRangeIndexV4(dropV4Buf) : null;
      const dropV6 = dropV6Buf ? decodeRangeIndexV6Full(dropV6Buf) : null;
      const cloudV4 = cloudV4Buf ? decodeRangeIndexV4(cloudV4Buf) : null;
      // cloud-v6.bin 支持向后兼容读取旧版 IPQ6 与新版精确 128 位 IPQ6F
      const cloudV6 = cloudV6Buf ? decodeRangeIndexV6Compat(cloudV6Buf) : null;
      const bgpAdj = bgpAdjBuf ? decodeBgpAdjacencyIndex(bgpAdjBuf) : null;
      const avastel1dV4 = avastel1dBuf ? decodeAvastel1dIndexV4(avastel1dBuf) : null;

      const bgpMeta = readJsonStrictIfExists<BgpAdjacencyMeta | null>(
        path.join(resolvedDir, 'bgp-meta.json'),
        null
      );
      if (bgpMeta !== null) {
        if (
          typeof bgpMeta !== 'object' ||
          Array.isArray(bgpMeta) ||
          (bgpMeta.scope !== 'origin_asn' && bgpMeta.scope !== 'prefix') ||
          !Array.isArray(bgpMeta.collectors) ||
          typeof bgpMeta.snapshotDate !== 'string'
        ) {
          throw new Error('Invalid bgp-meta.json structure');
        }
      }

      // 完整性硬校验：若 manifest 声明了核心数据源或旧版已加载核心表，则新版绝不能缺失或为空
      if ((manifest.sources['origin-asn'] || prev?.asnV4) && (!asnV4 || asnV4.count === 0)) {
        throw new Error('Reload integrity check failed: missing or empty asn-v4.bin');
      }
      if ((manifest.sources['dbip-lite'] || prev?.geoV4) && (!geoV4 || geoV4.count === 0)) {
        throw new Error('Reload integrity check failed: missing or empty geo-v4.bin');
      }
      if (
        (manifest.sources['stamparm-ipsum'] || prev?.riskV4) &&
        (!riskV4 || riskV4.ipCount === 0)
      ) {
        throw new Error('Reload integrity check failed: missing or empty risk-v4.bin');
      }

      const geoLite2Strings = legacyGeo ? readJsonStrictIfExists<string[]>(
        path.join(resolvedDir, 'geo-geolite2-strings.json'),
        []
      ) : [];
      const countryCodes = readJsonStrictIfExists<string[]>(
        path.join(resolvedDir, 'country-codes.json'),
        []
      );
      const cloudProviders = readJsonStrictIfExists<string[]>(
        path.join(resolvedDir, 'cloud-providers.json'),
        []
      );
      const torV6List = readJsonStrictIfExists<string[]>(
        path.join(resolvedDir, 'tor-v6.json'),
        []
      );
      const avastel1dV6Raw = readJsonStrictIfExists<Record<string, string>>(
        path.join(resolvedDir, 'avastel-1d-v6.json'),
        {}
      );
      const avastel1dV6 = new Map<string, string>();
      if (avastel1dV6Raw && typeof avastel1dV6Raw === 'object' && !Array.isArray(avastel1dV6Raw)) {
        for (const [rawIp, day] of Object.entries(avastel1dV6Raw)) {
          if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
            const key = parseIp(rawIp)?.normalized ?? rawIp.trim().toLowerCase();
            avastel1dV6.set(key, day);
          }
        }
      }
      const ownLibraryRaw = readJsonStrictIfExists<PublicOwnLibraryDerived | null>(
        path.join(resolvedDir, 'own-library-public.json'),
        null
      );
      const ownLibrary = buildOwnLibraryRuntimeIndex(ownLibraryRaw);

      if (geoV4 && geoV4.count > 0 && geoStrings.length === 0) {
        throw new Error('Reload integrity check failed: geo-strings.json empty');
      }

      const unavailableReferences = [...(manifest.unavailableReferences ?? [])];
      if (unavailableReferences.some((key) => manifest.sources[key])) {
        throw new Error('Conflicting reference availability metadata');
      }
      const references = legacyGeo
        ? []
        : openReferences(resolvedDir, manifest.sources, unavailableReferences, !!prev);
      if (legacyGeo && manifest.sources['maxmind-geolite2'] &&
          (!geoLite2V4?.count || !geoLite2V6?.count || !geoLite2Strings.length)) {
        // The historic public v2 package declared this source but omitted all three files.
        unavailableReferences.push('maxmind-geolite2');
      }
      const nextBundle: DatasetBundle = {
        manifest,
        references,
        unavailableReferences,
        manifestFingerprint: fingerprint,
        asnV4,
        asnV6,
        asnMeta,
        binaryFiles,
        asnMetaDigest,
        geoStringsDigest,
        geoV4,
        geoStrings,
        geoV6,
        geoLite2V4,
        geoLite2Strings,
        geoLite2V6,
        geo2V4,
        geo2V6,
        countryCodes,
        regV4,
        regV6,
        riskV4,
        riskV6,
        dropV4,
        dropV6,
        cloudV4,
        cloudV6,
        cloudProviders,
        torV6: new Set(
          torV6List.map((rawIp) => parseIp(rawIp)?.normalized ?? rawIp.trim().toLowerCase())
        ),
        bgpAdj,
        bgpMeta,
        avastel1dV4,
        avastel1dV6,
        ownLibrary,
      };

      // 全部校验通过，原子替换内存引用并清空失败冷却态
      this.bundle = nextBundle;
      prev?.references.forEach((index) => index.close());
      this.lastFailedFingerprint = null;
      this.failedCooldownUntil = 0;
    } catch (err) {
      // 严禁置空旧版 this.bundle 或抛出异常影响线上请求；记录退避冷却 60s
      this.lastFailedFingerprint = fingerprint;
      this.failedCooldownUntil = now + FAILED_RELOAD_COOLDOWN_MS;
      console.error(
        `[ipqc/datasets] Hot-reload failed for ${this.dataDir} (keeping previous in-memory dataset ${this.bundle?.manifest.builtAt ?? 'none'}, cooldown 60s):`,
        err instanceof Error ? err.message : String(err)
      );
    }

    return this.bundle;
  }

  /** 强制触发重新检查磁盘索引（供构建后、探活脚本或测试调用） */
  public forceReload(): void {
    this.lastCheckAt = 0;
    this.maybeLoad(true);
  }

  public getMetadata(): {
    loaded: boolean;
    builtAt: string | null;
    sources: Record<string, DatasetSourceMeta>;
    unavailableReferences?: string[];
  } {
    const b = this.maybeLoad();
    if (!b) {
      return { loaded: false, builtAt: null, sources: {} };
    }
    const sources = { ...b.manifest.sources };
    for (const name of b.unavailableReferences) delete sources[name];
    return {
      loaded: true,
      builtAt: b.manifest.builtAt,
      sources,
      ...(b.unavailableReferences.length ? { unavailableReferences: [...b.unavailableReferences] } : {}),
    };
  }

  public lookup(
    ipOrParsed: string | ParsedIp,
    now?: Date | string | number
  ): OfflineLookupResult {
    const parsed =
      typeof ipOrParsed === 'string' ? parseIp(ipOrParsed) : ipOrParsed;
    const b = this.maybeLoad();

    const empty: OfflineLookupResult = {
      datasetsLoaded: Boolean(b),
      builtAt: b?.manifest.builtAt ?? null,
      asn: {
        asn: null,
        org: null,
        country: null,
        category: null,
        networkRole: null,
        handle: null,
        domain: null,
        pollutionRate: null,
        flaggedIps: 0,
        totalIpv4: 0,
        inAsnDrop: false,
        allocatedDate: null,
        isTier1: false,
      },
      geo: {
        countryCode: null,
        region: null,
        city: null,
        source: null,
      },
      geoLite2: null,
      secondaryGeoCountry: null,
      registeredCountry: null,
      risk: {
        ipsumHits: 0,
        inBitwire: false,
        inBitwireInbound: false,
        isTorExit: false,
        isBotProxy: false,
        inSpamhausDrop: false,
        inBlocklistDe: false,
        avastel1d: null,
      },
      ownLibrary: null,
      neighbor24: {
        cidr24: parsed?.cidr24 ?? null,
        flaggedCount: 0,
        highConfidenceCount: 0,
      },
      cloud: {
        matched: false,
        provider: null,
        isDatacenter: false,
        isCdnEdge: false,
        isRelay: false,
        isVpn: false,
        isWarp: false,
      },
    };

    if (!parsed || !b) return empty;

    const fillAsn = (asnNum: number | null) => {
      if (asnNum !== null && asnNum > 0) {
        const meta = b.asnMeta[String(asnNum)];
        const tv =
          typeof meta?.tv === 'number' && meta.tv > 0 ? meta.tv : null;
        const ad =
          typeof meta?.ad === 'string' && meta.ad.length > 0 ? meta.ad : null;
        const tier1 = isTier1Asn(asnNum);

        empty.asn = {
          asn: asnNum,
          org: meta?.o ? meta.o : null,
          country: meta?.c ?? null,
          category: resolveEffectiveAsnCategory(asnNum, meta?.cat ?? null),
          networkRole: meta?.r ?? null,
          handle: meta?.h ?? null,
          domain: meta?.d ?? null,
          pollutionRate:
            typeof meta?.pd === 'number' ? Number((meta.pd / 10000).toFixed(5)) : null,
          flaggedIps: meta?.fc ?? 0,
          totalIpv4: tv ?? 0,
          inAsnDrop: Boolean(meta?.drop),
          allocatedDate: ad,
          isTier1: tier1,
        };
        empty.asnScale = {
          ipv4Announced: tv,
          allocatedDate: ad,
          isTier1: tier1,
        };

        if (b.bgpAdj) {
          const adj = lookupBgpAdjacency(b.bgpAdj, asnNum);
          if (adj) {
            empty.bgpAdjacency = {
              scope: b.bgpMeta?.scope ?? 'origin_asn',
              neighbors: adj.neighbors.map((n) => ({
                asn: n.asn,
                name: b.asnMeta[String(n.asn)]?.o || `AS${n.asn}`,
                observedPaths: n.observedPaths,
                tier1: isTier1Asn(n.asn),
              })),
              secondHop: adj.secondHop.map((s) => ({
                asn: s.asn,
                via: s.via,
              })),
              collectors: b.bgpMeta?.collectors ? [...b.bgpMeta.collectors] : [],
              snapshotDate:
                b.bgpMeta?.snapshotDate ?? b.manifest.builtAt.slice(0, 10),
            };
          }
        }
      }
    };

    if (parsed.version === 4 && parsed.ipv4Int !== null) {
      const ipInt = parsed.ipv4Int;

      fillAsn(b.asnV4 ? lookupRangeIndexV4(b.asnV4, ipInt) : null);

      const gl2Id = b.geoLite2V4 ? lookupRangeIndexV4(b.geoLite2V4, ipInt) : null;
      if (gl2Id !== null && b.geoLite2Strings[gl2Id]) {
        const [cc, region, city] = b.geoLite2Strings[gl2Id].split('|');
        empty.geoLite2 = {
          countryCode: cc || null,
          region: region || null,
          city: city || null,
          source: 'MaxMind GeoLite2',
        };
      }

      const geoId = b.geoV4 ? lookupRangeIndexV4(b.geoV4, ipInt) : null;
      if (geoId !== null && b.geoStrings[geoId]) {
        const [cc, region, city] = b.geoStrings[geoId].split('|');
        empty.geo = {
          countryCode: cc || null,
          region: region || null,
          city: city || null,
          source: 'DB-IP Lite',
        };
      }

      const geo2Idx = b.geo2V4 ? lookupRangeIndexV4(b.geo2V4, ipInt) : null;
      if (geo2Idx !== null && b.countryCodes[geo2Idx]) {
        empty.secondaryGeoCountry = b.countryCodes[geo2Idx];
      }

      const regIdx = b.regV4 ? lookupRangeIndexV4(b.regV4, ipInt) : null;
      if (regIdx !== null && b.countryCodes[regIdx]) {
        empty.registeredCountry = b.countryCodes[regIdx];
      }

      if (b.riskV4) {
        const r = lookupRiskIpV4(b.riskV4, ipInt);
        empty.risk = {
          ...r,
          inSpamhausDrop: false,
          avastel1d: null,
        };
        const nb = lookupNeighbor24V4(b.riskV4, ipInt);
        empty.neighbor24 = {
          cidr24: parsed.cidr24,
          flaggedCount: nb.flaggedCount,
          highConfidenceCount: nb.highConfidenceCount,
        };
      }

      if (b.avastel1dV4) {
        const lastObserved = lookupAvastel1dV4(b.avastel1dV4, ipInt);
        if (lastObserved) {
          empty.risk.avastel1d = {
            matched: true,
            source: 'avastel_1d',
            lastObserved,
          };
        }
      }

      if (b.dropV4) {
        const dropVal = lookupRangeIndexV4(b.dropV4, ipInt);
        if (dropVal !== null) {
          if ((dropVal & DROP_FLAG_SPAMHAUS) !== 0) empty.risk.inSpamhausDrop = true;
          if ((dropVal & DROP_FLAG_BOT_PROXY) !== 0) empty.risk.isBotProxy = true;
        }
      }

      const cloudVal = b.cloudV4 ? lookupRangeIndexV4(b.cloudV4, ipInt) : null;
      if (cloudVal !== null) {
        empty.cloud = decodeCloudEntry(cloudVal, b.cloudProviders, parsed.normalized);
      }
    } else if (parsed.version === 6 && parsed.ipv6Hi !== null && parsed.ipv6Lo !== null) {
      const hi = parsed.ipv6Hi;
      const lo = parsed.ipv6Lo;

      fillAsn(b.asnV6 ? lookupRangeIndexV6Hi(b.asnV6, hi) : null);

      const gl2Idx = b.geoLite2V6 ? lookupRangeIndexV6Hi(b.geoLite2V6, hi) : null;
      if (gl2Idx !== null && b.countryCodes[gl2Idx]) {
        empty.geoLite2 = {
          countryCode: b.countryCodes[gl2Idx],
          region: null,
          city: null,
          source: 'MaxMind GeoLite2',
        };
      }

      const geoIdx = b.geoV6 ? lookupRangeIndexV6Hi(b.geoV6, hi) : null;
      if (geoIdx !== null && b.countryCodes[geoIdx]) {
        empty.geo = {
          countryCode: b.countryCodes[geoIdx],
          region: null,
          city: null,
          source: 'DB-IP Lite',
        };
      }

      const geo2Idx = b.geo2V6 ? lookupRangeIndexV6Hi(b.geo2V6, hi) : null;
      if (geo2Idx !== null && b.countryCodes[geo2Idx]) {
        empty.secondaryGeoCountry = b.countryCodes[geo2Idx];
      }

      const regIdx = b.regV6 ? lookupRangeIndexV6Hi(b.regV6, hi) : null;
      if (regIdx !== null && b.countryCodes[regIdx]) {
        empty.registeredCountry = b.countryCodes[regIdx];
      }

      if (b.torV6.has(parsed.normalized)) {
        empty.risk.isTorExit = true;
      }

      // 精确 128 位 IPv6 风险查询（Blocklist.de）
      if (b.riskV6) {
        const riskVal = lookupRangeIndexV6Full(b.riskV6, hi, lo);
        if (riskVal !== null && (riskVal & RISK_V6_FLAG_BLOCKLIST_DE) !== 0) {
          empty.risk.inBlocklistDe = true;
        }
      }

      // 精确 128 位 IPv6 Spamhaus DROPv6 查询
      if (b.dropV6) {
        const dropVal = lookupRangeIndexV6Full(b.dropV6, hi, lo);
        if (dropVal !== null) {
          if ((dropVal & DROP_FLAG_SPAMHAUS) !== 0) empty.risk.inSpamhausDrop = true;
          if ((dropVal & DROP_FLAG_BOT_PROXY) !== 0) empty.risk.isBotProxy = true;
        }
      }

      // 精确 128 位 IPv6 云/中继/VPN/WARP 查询（支持向后兼容旧版 IPQ6）
      const cloudVal = b.cloudV6 ? lookupRangeIndexV6Compat(b.cloudV6, hi, lo) : null;
      if (cloudVal !== null) {
        empty.cloud = decodeCloudEntry(cloudVal, b.cloudProviders, parsed.normalized);
      }

      if (b.avastel1dV6.size > 0) {
        const lastObserved =
          b.avastel1dV6.get(parsed.normalized) ??
          (parsed.cidr64 ? b.avastel1dV6.get(parsed.cidr64) : undefined);
        if (lastObserved) {
          empty.risk.avastel1d = {
            matched: true,
            source: 'avastel_1d',
            lastObserved,
          };
        }
      }
    }

    if (!parsed.isPrivate && !parsed.isBogon) {
      for (const index of b.references) {
        try {
          const { location, domain } = index.lookup(parsed, empty.asn.domain ? null : empty.asn.asn);
          if (location) (empty.geoReferences ??= []).push(location);
          if (domain) empty.ipLocateDomain = domain;
        } catch {
          index.close();
          b.references = b.references.filter((r) => r !== index);
          b.unavailableReferences.push(...index.sourceKeys);
          console.error('[ipqc/datasets] Disabling unreadable reference:', index.sourceKeys);
        }
      }
    }

    const ownHit = lookupOwnLibrary(b.ownLibrary, parsed, empty.asn.asn, now);
    if (ownHit) {
      empty.ownLibrary = ownHit;
    }

    return empty;
  }
}

const globalForDatasets = globalThis as unknown as {
  __ipqcDatasetStore?: DatasetStore;
};

export function getDatasetStore(): DatasetStore {
  if (!globalForDatasets.__ipqcDatasetStore) {
    globalForDatasets.__ipqcDatasetStore = new DatasetStore();
  }
  return globalForDatasets.__ipqcDatasetStore;
}
