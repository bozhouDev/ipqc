import {
  countryCodeToZh,
  getIpRiskCacheKey,
  getNetworkCacheKey,
  parseIp,
  type ParsedIp,
} from '@/lib/datasets/ip-utils';
import { getDatasetStore } from '@/lib/datasets/store';
import { evaluateIpReport, type OnlineEnrichment } from '@/lib/scoring';
import { fetchCompliantOnlineSignals } from '@/lib/server/online-sources';
import { lookupPtrWithCache } from '@/lib/server/ptr';
import { signFeedbackToken } from '@/lib/server/security';
import {
  getStorage,
  type IpRiskCacheRecord,
  type NetworkCacheRecord,
} from '@/lib/server/storage';
import type { IpReport, PtrInfo } from '@/types/ipqc';

export interface QueryIpOptions {
  /** 强制跳过单 IP 缓存刷新实时风险源 */
  refresh?: boolean;
  /** 仅查本地离线库（极速 <5ms，供首屏/离网模式） */
  offlineOnly?: boolean;
  /** 是否签发被封回报防投毒令牌 */
  includeFeedbackToken?: boolean;
  /** 在线源最大等待时间 */
  onlineTimeoutMs?: number;
}

function mergeCachedRecords(
  net: NetworkCacheRecord | null,
  risk: IpRiskCacheRecord | null
): OnlineEnrichment | null {
  if (!net && !risk) return null;
  const source = [net?.source, risk?.source]
    .filter((x, i, arr) => Boolean(x) && arr.indexOf(x) === i)
    .join(' + ');
  const fetchedAt = risk?.fetchedAt ?? net?.fetchedAt ?? new Date().toISOString();

  return {
    source: source || '缓存源',
    fetchedAt,
    geo: net?.countryCode
      ? {
          source: net.source,
          countryCode: net.countryCode,
          countryName: net.countryName ?? countryCodeToZh(net.countryCode),
          region: net.region,
          city: net.city,
          latitude: net.latitude,
          longitude: net.longitude,
          timezone: net.timezone,
          isp: net.isp,
        }
      : null,
    asn: net?.asn ?? null,
    org: net?.org ?? null,
    companyType: net?.companyType ?? null,
    datacenterName: net?.datacenterName ?? null,
    isDatacenter: risk?.isDatacenter ?? null,
    isVpn: risk?.isVpn ?? null,
    isProxy: risk?.isProxy ?? null,
    isTor: risk?.isTor ?? null,
    isMobile: risk?.isMobile ?? null,
    isAbuser: risk?.isAbuser ?? null,
    isBot: risk?.isBot ?? null,
    isBogon: risk?.isBogon ?? null,
    abuserScore: risk?.abuserScore ?? null,
    abuserLevel: risk?.abuserLevel ?? null,
    riskScore: risk?.riskScore ?? null,
    vpnService: risk?.vpnService ?? null,
    dnsblHits: risk?.dnsblHits ?? [],
    dnsblChecked: risk?.dnsblChecked ?? 0,
  };
}

export async function queryIpReport(
  ipOrParsed: string | ParsedIp,
  options: QueryIpOptions = {}
): Promise<IpReport | null> {
  const t0 = performance.now();
  const parsed =
    typeof ipOrParsed === 'string' ? parseIp(ipOrParsed) : ipOrParsed;
  if (!parsed) return null;

  const store = getDatasetStore();
  const offline = store.lookup(parsed);

  if (parsed.isPrivate || parsed.isBogon || options.offlineOnly) {
    const ptrNotQueried: PtrInfo = {
      status: 'not_queried',
      hostname: null,
      forwardConfirmed: false,
      ownershipVerified: false,
    };
    const report = evaluateIpReport({
      parsed,
      offline,
      online: null,
      ptr: ptrNotQueried,
      cacheStatus: options.offlineOnly ? 'bypass' : 'miss',
      degraded: Boolean(options.offlineOnly),
      degradeReason: options.offlineOnly
        ? '极速离线模式，仅基于本地全量离线索引计算'
        : null,
      latencyMs: Math.round(performance.now() - t0),
    });
    if (options.includeFeedbackToken && !parsed.isPrivate) {
      report.feedbackToken = signFeedbackToken(parsed.normalized);
    }
    return report;
  }

  const storage = getStorage();
  const netKey = getNetworkCacheKey(parsed);
  const riskKey = getIpRiskCacheKey(parsed);

  let cachedNet: NetworkCacheRecord | null = null;
  let cachedRisk: IpRiskCacheRecord | null = null;

  if (!options.refresh) {
    [cachedNet, cachedRisk] = await Promise.all([
      storage.getNetworkCache(netKey),
      storage.getIpRiskCache(riskKey),
    ]);
  } else {
    cachedNet = await storage.getNetworkCache(netKey);
    await storage.deleteIpRiskCache(riskKey);
  }

  let online: OnlineEnrichment | null = null;
  let cacheStatus: IpReport['cacheStatus'] = 'miss';
  let degraded = false;
  let degradeReason: string | null = null;

  const needGeo = !cachedNet;
  const needRisk = !cachedRisk;
  const ptrTimeoutMs = Math.min(options.onlineTimeoutMs ?? 900, 900);
  const ptrPromise = lookupPtrWithCache(parsed, {
    refresh: options.refresh,
    timeoutMs: ptrTimeoutMs,
    storage,
  }).catch(() => ({
    ptr: {
      status: 'error',
      hostname: null,
      forwardConfirmed: false,
      ownershipVerified: false,
      queriedAt: new Date().toISOString(),
      source: 'Cloudflare DoH PTR',
    } satisfies PtrInfo,
    cacheHit: false,
  }));

  let ptrResult: { ptr: PtrInfo; cacheHit: boolean };

  if (!needGeo && !needRisk) {
    ptrResult = await ptrPromise;
    online = mergeCachedRecords(cachedNet, cachedRisk);
    cacheStatus = options.refresh
      ? 'bypass'
      : ptrResult.cacheHit
        ? 'hit'
        : 'partial';
  } else {
    const [fetched, resolvedPtr] = await Promise.all([
      fetchCompliantOnlineSignals(parsed.normalized, parsed.version, {
        needGeo,
        needRisk,
        timeoutMs: options.onlineTimeoutMs ?? 1200,
      }),
      ptrPromise,
    ]);
    ptrResult = resolvedPtr;
    degraded = fetched.degraded;
    degradeReason = fetched.degradeReason;

    const nowIso = new Date().toISOString();
    const writes: Promise<void>[] = [];

    let nextNet = cachedNet;
    if (needGeo && fetched.geoEnrichment?.geo?.countryCode) {
      const g = fetched.geoEnrichment;
      nextNet = {
        countryCode: g.geo!.countryCode,
        countryName: g.geo!.countryName,
        region: g.geo!.region ?? null,
        city: g.geo!.city ?? null,
        latitude: g.geo!.latitude ?? null,
        longitude: g.geo!.longitude ?? null,
        timezone: g.geo!.timezone ?? null,
        isp: g.geo!.isp ?? null,
        asn: g.asn ?? null,
        org: g.org ?? null,
        companyType: null,
        datacenterName: null,
        source: g.source,
        fetchedAt: g.fetchedAt,
      };
      writes.push(storage.setNetworkCache(netKey, nextNet));
    }

    let nextRisk = cachedRisk;
    if (needRisk && (fetched.dnsblChecked > 0 || parsed.version === 6)) {
      nextRisk = {
        isDatacenter: null,
        isVpn: null,
        isProxy: null,
        isTor: null,
        isMobile: null,
        // 不在此处提前置 isAbuser，交由 scoring/engine.ts 结合 IP 类型判断家宽单家 SMTP DNSBL 误报
        isAbuser: null,
        isBot: null,
        isBogon: null,
        abuserScore: null,
        abuserLevel: null,
        riskScore: null,
        vpnService: null,
        dnsblHits: fetched.dnsblHits,
        dnsblChecked: fetched.dnsblChecked,
        source: fetched.dnsblChecked > 0 ? 'Cloudflare DoH DNSBL' : 'offline',
        fetchedAt: nowIso,
      };
      writes.push(storage.setIpRiskCache(riskKey, nextRisk));
    }

    if (writes.length > 0) {
      await Promise.all(writes);
    }

    cacheStatus = options.refresh
      ? 'bypass'
      : cachedNet || cachedRisk || ptrResult.cacheHit
        ? 'partial'
        : 'miss';
    online = mergeCachedRecords(nextNet, nextRisk);
  }

  const report = evaluateIpReport({
    parsed,
    offline,
    online,
    ptr: ptrResult.ptr,
    cacheStatus,
    degraded,
    degradeReason,
    latencyMs: Math.round(performance.now() - t0),
  });

  if (options.includeFeedbackToken) {
    report.feedbackToken = signFeedbackToken(parsed.normalized);
  }

  return report;
}

export const ANTHROPIC_DIRECT_CHECK_CMD =
  'curl -s -o /dev/null -w "Anthropic API HTTP %{http_code} (401=本次请求到达鉴权层, 403=本次请求被拒)\\n" https://api.anthropic.com/v1/models';

export function formatCliReport(
  report: IpReport,
  opts: {
    siteOrigin: string;
    /** true 表示带 ?ip= 查询指定目标 IP（非当前终端出口） */
    isExplicitLookup?: boolean;
    cliSessionLinked?: {
      token: string;
      browserIp: string | null;
      same: boolean | null;
    } | null;
  }
): string {
  const scoreVal =
    report.score.value !== null ? `${report.score.value} / 100` : '证据不足';
  const loc = [
    report.geo.primary.countryName ?? report.geo.primary.countryCode ?? '未知',
    report.geo.primary.region,
    report.geo.primary.city,
  ]
    .filter(Boolean)
    .join(' · ');

  const asnLine = report.asn.asn
    ? `AS${report.asn.asn}${report.asn.org ? ` (${report.asn.org})` : ''}`
    : '未知 ASN';

  const barFilled =
    report.score.value !== null ? Math.round(report.score.value / 5) : 0;
  const bar =
    report.score.value !== null
      ? `[${'█'.repeat(barFilled)}${'░'.repeat(20 - barFilled)}]`
      : '[░░░░░░░░░░░░░░░░░░░░]';

  const headerLines = opts.isExplicitLookup
    ? [
        `  目标 IP    : ${report.ip} (IPv${report.version})`,
        '  说明       : 指定 IP 查询结果（非本机出口），仅展示离线与公开信誉评估。',
      ]
    : [
        `  出口 IP    : ${report.ip} (IPv${report.version})`,
        '  说明       : 此为当前终端【访问本站】的出口 IP；若代理按域名分流，',
        '               访问 Claude / OpenAI 的实际出口可能与此处不同。',
      ];

  const lines: string[] = [
    '┌──────────────────────────────────────────────────────────────┐',
    '│  IPQC · 中文 IP 纯净度终端质检报告             https://ipqc.cc │',
    '└──────────────────────────────────────────────────────────────┘',
    '',
    ...headerLines,
    '',
    `  纯净度评分 : ${scoreVal}  ${bar}  【${report.score.label}】`,
    `  网络类型   : ${report.ipTypeLabel}${report.flags.cloudProvider ? ` (${report.flags.cloudProvider})` : ''}`,
    ...(report.ipTypeEvidence ? [`  判定依据   : ${report.ipTypeEvidence}`] : []),
    `  归属地     : ${loc}`,
    `  所属网络   : ${asnLine}`,
    `  原生/广播  : ${report.nativeCheck.label} (登记 ${report.nativeCheck.registeredCountry ?? '?'} / 定位 ${report.nativeCheck.locatedCountry ?? '?'})`,
    `  邻居污染   : ${report.neighbor.cidr24 ? `${report.neighbor.cidr24} 同 /24 有 ${report.neighbor.flaggedCount} 个地址被标记` : 'IPv6 暂不统计'}`,
    '',
    '  扣分与证据明细:',
  ];

  for (const item of report.score.breakdown) {
    const deltaStr = item.delta === 0 ? '  0' : String(item.delta).padStart(3);
    const capStr = typeof item.cap === 'number' ? ` [上限≤${item.cap}]` : '';
    lines.push(`    ${deltaStr}  ${item.label}${capStr}  (${item.source})`);
  }

  if (report.score.appliedCap) {
    lines.push(
      `    ※ 触发硬上限 <= ${report.score.appliedCap.cap} 分（${report.score.appliedCap.source}）`
    );
  }

  if (opts.cliSessionLinked) {
    lines.push('');
    lines.push('  ── 网页 ↔ 终端出口联动已亮灯 ──────────────────────────────');
    lines.push(`  会话令牌   : ${opts.cliSessionLinked.token}`);
    if (opts.cliSessionLinked.browserIp) {
      const verdict =
        opts.cliSessionLinked.same === true
          ? '✓ 一致（终端与浏览器走同一出口）'
          : '✗ 不一致（终端与浏览器出口不同，请检查终端代理环境变量）';
      lines.push(`  浏览器出口 : ${opts.cliSessionLinked.browserIp}`);
      lines.push(`  对比结论   : ${verdict}`);
    } else {
      lines.push('  状态       : 已回写终端出口，请切回网页查看实时对比结果。');
    }
  }

  lines.push('');
  lines.push('  ── 透明直测 Anthropic API（本机直接运行，无需执行远程脚本）──');
  lines.push(`  ${ANTHROPIC_DIRECT_CHECK_CMD}`);
  lines.push('  说明: 401 仅说明本次无 Key 请求到达鉴权层，403 仅说明本次请求被拒，不代表整个 ASN 受限。');
  lines.push('');
  const normalizedOrigin = opts.siteOrigin.replace(/\/+$/, '');
  const mdUrl = opts.isExplicitLookup
    ? `${normalizedOrigin}/?ip=${encodeURIComponent(report.ip)}&format=md`
    : `${normalizedOrigin}/?format=md`;
  lines.push(`  完整报告与环境检测: ${normalizedOrigin}/`);
  lines.push(`  一键复制 Markdown 卡: curl -s "${mdUrl}"`);
  lines.push('  数据署名: IP Geolocation by DB-IP (https://db-ip.com)');
  lines.push('');
  return lines.join('\n');
}

export function formatCliMarkdownCard(report: IpReport, siteOrigin: string): string {
  const scoreVal =
    report.score.value !== null
      ? `**${report.score.value} / 100（${report.score.label}）**`
      : '**证据不足**';
  const loc = [
    report.geo.primary.countryName ?? report.geo.primary.countryCode ?? '未知',
    report.geo.primary.region,
    report.geo.primary.city,
  ]
    .filter(Boolean)
    .join(' · ');
  const asnLine = report.asn.asn
    ? `AS${report.asn.asn}${report.asn.org ? ` ${report.asn.org}` : ''}`
    : '未知';

  const canonicalHome = `${siteOrigin.replace(/\/+$/, '')}/`;
  const lines = [
    `### IPQC 质检报告 · \`${report.ip}\``,
    '',
    '| 检测维度 | 结果 |',
    '|---|---|',
    `| 纯净度评分 | ${scoreVal} |`,
    `| 网络类型 | ${report.ipTypeLabel}${report.flags.cloudProvider ? ` (${report.flags.cloudProvider})` : ''} |`,
    ...(report.ipTypeEvidence ? [`| 判定依据 | ${report.ipTypeEvidence} |`] : []),
    `| 归属地 | ${loc} |`,
    `| ASN | ${asnLine} |`,
    `| 原生 / 广播 | ${report.nativeCheck.label}（登记 ${report.nativeCheck.registeredCountry ?? '?'} / 定位 ${report.nativeCheck.locatedCountry ?? '?'}） |`,
    `| 同 /24 邻居污染 | ${report.neighbor.cidr24 ? `同 /24 有 ${report.neighbor.flaggedCount} 个地址被标记` : 'IPv6 暂不适用'} |`,
    '',
    `> 检测来源：[IPQC 中文 IP 纯净度质检](${canonicalHome}) · 算法公开透明 · 数据署名 DB-IP`,
    '',
  ];
  return lines.join('\n');
}
