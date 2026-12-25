/**
 * DNS 泄露检测：IPQC 权威节点观测与公共回显交叉核对。
 *
 * 严格遵循 P0/P1 规则：
 * - 为常见公共与国内 DNS 解析服务器翻译出可读服务商名（Cloudflare / Google / Quad9 / 阿里 / 腾讯 / 114 / 三大运营商等）；
 * - 文案严禁把 DNS 解析服务器地址说成“你的另一个 IP”；
 * - 识别全球 Anycast 公共 DNS（Google / Cloudflare / Quad9 / OpenDNS 等）防误报；
 * - 自建节点无有效观测时仍列出第三方回显，所有来源缺失时返回未知。
 */

import { observeDns } from './dns-observer';
import type {
  DnsLeakReport,
  DnsResolverInfo,
  ProbeResult,
  ProbeStatus,
} from '@/types/ipqc';
import {
  countryCodeToZh,
  fetchWithTimeout,
  isValidIp,
  normalizeCountryCode,
  nowIso,
  perfNow,
} from './utils';

export interface DnsProbeOptions {
  /** 默认仅浏览器运行；单测注入 fetch 时也可显式开启。 */
  useObserver?: boolean;
  /** 主出口国家码（用于比对解析器所在地是否一致） */
  exitCountry?: string | null;
  /** 单次请求超时，默认 5000ms */
  timeoutMs?: number;
  /** 各源探测并发次数 */
  counts?: {
    browserleaksV4?: number;
    browserleaksV6?: number;
    fastly?: number;
    surfsharkFallback?: number;
  };
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

const PUBLIC_ANYCAST_DNS_RE =
  /google|cloudflare|quad9|opendns|cisco|adguard|nextdns|cleanbrowsing|mullvad|control ?d|dns0|dns\.?sb|he\.net|hurricane electric|level ?3|gcore|akamai|fastly/i;

const CN_ISP_DNS_RE =
  /chinanet|china telecom|china unicom|china mobile|cernet|alibaba|aliyun|alidns|tencent|dnspod|114dns|baidu|cnnic|联通|电信|移动|铁通|广电|阿里|腾讯/i;

/**
 * 为 DNS 解析服务器匹配可读服务商名（结合 ISP 原文与常见公共解析器网段）
 */
export function resolveDnsProviderName(resolver: Pick<DnsResolverInfo, 'ip' | 'isp' | 'country'>): string {
  const isp = (resolver.isp ?? '').trim();
  const ip = (resolver.ip ?? '').trim();

  // 先按 ISP 关键词识别
  if (/cloudflare/i.test(isp)) return 'Cloudflare DNS';
  if (/google/i.test(isp)) return 'Google Public DNS';
  if (/quad9/i.test(isp)) return 'Quad9 DNS';
  if (/opendns|cisco/i.test(isp)) return 'OpenDNS (Cisco)';
  if (/adguard/i.test(isp)) return 'AdGuard DNS';
  if (/nextdns/i.test(isp)) return 'NextDNS';
  if (/control ?d/i.test(isp)) return 'Control D DNS';
  if (/mullvad/i.test(isp)) return 'Mullvad DNS';
  if (/alidns|alibaba|aliyun|阿里/i.test(isp)) return '阿里公共 DNS';
  if (/dnspod|tencent|腾讯/i.test(isp)) return '腾讯 DNSPod';
  if (/114dns|nanjiang|114/i.test(isp)) return '114 DNS';
  if (/chinanet|china telecom|电信/i.test(isp)) return '中国电信 DNS';
  if (/china unicom|联通/i.test(isp)) return '中国联通 DNS';
  if (/china mobile|移动/i.test(isp)) return '中国移动 DNS';
  if (/cernet|教育网/i.test(isp)) return '中国教育网 DNS';
  if (/fastly/i.test(isp)) return 'Fastly';
  if (/akamai/i.test(isp)) return 'Akamai';
  if (/amazon|aws/i.test(isp)) return 'AWS Route 53';

  // 再按知名公共 DNS 出口段识别（补全上游未返回 ISP 名称的场景）
  if (
    ip === '1.1.1.1' ||
    ip === '1.0.0.1' ||
    /^172\.(?:6[4-9]|7[01])\./.test(ip) ||
    /^104\.(?:1[6-9]|2\d|3[01])\./.test(ip) ||
    /^162\.15[89]\./.test(ip) ||
    /^2606:4700:/i.test(ip)
  ) {
    return 'Cloudflare DNS';
  }
  if (
    ip === '8.8.8.8' ||
    ip === '8.8.4.4' ||
    /^172\.253\./.test(ip) ||
    /^74\.125\./.test(ip) ||
    /^142\.25[01]\./.test(ip) ||
    /^2001:4860:/i.test(ip)
  ) {
    return 'Google Public DNS';
  }
  if (ip === '9.9.9.9' || ip === '149.112.112.112' || /^2620:fe::/i.test(ip)) {
    return 'Quad9 DNS';
  }
  if (/^223\.[56]\./.test(ip)) return '阿里公共 DNS';
  if (/^119\.2[89]\./.test(ip)) return '腾讯 DNSPod';
  if (/^114\.114\./.test(ip)) return '114 DNS';

  if (isp) return isp;
  return resolver.country ? `${countryCodeToZh(resolver.country)}解析服务器` : '递归 DNS 解析服务器';
}

export function isPublicAnycastDns(
  isp: string | null | undefined,
  ip?: string | null,
): boolean {
  if (isp && PUBLIC_ANYCAST_DNS_RE.test(isp)) return true;
  if (ip) {
    const provider = resolveDnsProviderName({ ip, isp: isp ?? null, country: null });
    return PUBLIC_ANYCAST_DNS_RE.test(provider);
  }
  return false;
}

export function isChineseIspDns(resolver: DnsResolverInfo): boolean {
  const cc = normalizeCountryCode(resolver.country);
  if (cc === 'CN') return true;
  const provider = resolveDnsProviderName(resolver);
  if (CN_ISP_DNS_RE.test(provider)) return true;
  if (resolver.isp && CN_ISP_DNS_RE.test(resolver.isp)) return true;
  return false;
}

function generateRandomSubdomain(length = 10): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  }
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

/**
 * 解析 browserleaks.net 响应：{"1.2.3.4": ["US", "United States, Los Angeles", "Cloudflare, Inc."]}
 */
export function parseBrowserLeaksDnsPayload(
  payload: unknown,
  source: string,
): DnsResolverInfo[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const results: DnsResolverInfo[] = [];
  for (const [ip, rawMeta] of Object.entries(payload as Record<string, unknown>)) {
    if (!isValidIp(ip)) continue;
    let country: string | null = null;
    let isp: string | null = null;
    if (Array.isArray(rawMeta)) {
      country = normalizeCountryCode(typeof rawMeta[0] === 'string' ? rawMeta[0] : null);
      isp = typeof rawMeta[2] === 'string' && rawMeta[2].trim() ? rawMeta[2].trim() : null;
    } else if (rawMeta && typeof rawMeta === 'object') {
      const obj = rawMeta as Record<string, unknown>;
      country = normalizeCountryCode(
        typeof obj.country_code === 'string'
          ? obj.country_code
          : typeof obj.cc === 'string'
            ? obj.cc
            : null,
      );
      isp = typeof obj.isp === 'string' ? obj.isp : null;
    }
    results.push({ ip, country, isp, source });
  }
  return results;
}

/**
 * 解析 Fastly debug_resolver 响应：
 * {"dns_resolver_info": {"ip": "172.253.x.x", "as_number": 15169, "cc": "US", "as_name": "GOOGLE"}}
 */
export function parseFastlyResolverPayload(payload: unknown): DnsResolverInfo[] {
  if (!payload || typeof payload !== 'object') return [];
  const info = (payload as { dns_resolver_info?: Record<string, unknown> }).dns_resolver_info;
  if (!info || typeof info !== 'object') return [];
  const ip = typeof info.ip === 'string' ? info.ip.trim() : '';
  if (!isValidIp(ip)) return [];
  const country = normalizeCountryCode(typeof info.cc === 'string' ? info.cc : null);
  const asName = typeof info.as_name === 'string' ? info.as_name.trim() : '';
  const asNumber = info.as_number ? `AS${info.as_number}` : '';
  const isp = [asName, asNumber].filter(Boolean).join(' ') || null;
  return [{ ip, country, isp, source: 'fastly-analytics' }];
}

/**
 * 解析 Surfshark DNS 响应：
 * {"1.2.3.4": {"IP": "1.2.3.4", "CountryCode": "US", "Country": "United States", "ISP": "Cloudflare"}}
 */
export function parseSurfsharkDnsPayload(payload: unknown): DnsResolverInfo[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const results: DnsResolverInfo[] = [];
  for (const [key, raw] of Object.entries(payload as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const ip =
      typeof obj.IP === 'string' && isValidIp(obj.IP)
        ? obj.IP
        : isValidIp(key)
          ? key
          : null;
    if (!ip) continue;
    const country = normalizeCountryCode(
      typeof obj.CountryCode === 'string' ? obj.CountryCode : null,
    );
    const isp = typeof obj.ISP === 'string' && obj.ISP.trim() ? obj.ISP.trim() : null;
    results.push({ ip, country, isp, source: 'surfsharkdns' });
  }
  return results;
}

/**
 * 去重、合并并补全可读服务商名称
 */
export function deduplicateResolvers(list: DnsResolverInfo[]): DnsResolverInfo[] {
  const map = new Map<string, DnsResolverInfo>();
  for (const item of list) {
    if (!isValidIp(item.ip)) continue;
    const prev = map.get(item.ip);
    const country = normalizeCountryCode(item.country);
    if (!prev) {
      const normalizedIsp = resolveDnsProviderName({
        ip: item.ip,
        isp: item.isp ?? null,
        country,
      });
      map.set(item.ip, {
        ip: item.ip,
        country,
        isp: normalizedIsp,
        source: item.source,
      });
    } else {
      const mergedCountry = prev.country ?? country;
      const mergedRawIsp =
        prev.isp && !prev.isp.includes('解析服务器')
          ? prev.isp
          : item.isp ?? prev.isp;
      map.set(item.ip, {
        ip: item.ip,
        country: mergedCountry,
        isp: resolveDnsProviderName({
          ip: item.ip,
          isp: mergedRawIsp ?? null,
          country: mergedCountry,
        }),
        source: prev.source.includes(item.source) ? prev.source : `${prev.source} + ${item.source}`,
      });
    }
  }
  return [...map.values()];
}

function summarizeProviders(resolvers: DnsResolverInfo[]): string {
  const names = [
    ...new Set(
      resolvers.map((r) => {
        const provider = resolveDnsProviderName(r);
        return r.country ? `${provider}（${countryCodeToZh(r.country)}）` : provider;
      }),
    ),
  ];
  return names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '');
}

/**
 * 纯函数：根据采集到的递归解析服务器与出口国判定 DNS 状态
 */
export function evaluateDnsResolvers(
  rawResolvers: DnsResolverInfo[],
  options: {
    exitCountry?: string | null;
    beta?: boolean;
    latencyMs?: number;
  } = {},
): DnsLeakReport {
  const resolvers = deduplicateResolvers(rawResolvers);
  const exitCountry = normalizeCountryCode(options.exitCountry);
  const beta = options.beta ?? false;
  const latencyMs = options.latencyMs ?? 0;

  if (resolvers.length === 0) {
    return {
      status: 'unknown',
      beta: true,
      resolvers: [],
      hasLeak: null,
      conclusion: '本次未测得 DNS 解析服务器信息（探测超时或无返回）',
      evidence:
        '本次随机子域递归解析探测未在超时时间内收到上游返回，可能是网络延迟偏高或当前环境屏蔽了外部探测域名，暂无法判断 DNS 解析路径。',
      suggestion: '可稍后点击「重新检测」再次核对 DNS 解析服务商。',
      source: '无有效回显',
      latencyMs,
    };
  }

  const cnResolvers = resolvers.filter(isChineseIspDns);
  const overseasResolvers = resolvers.filter(
    (r) => !isChineseIspDns(r) && Boolean(normalizeCountryCode(r.country)),
  );
  const uniqueSources = [...new Set(resolvers.map((r) => r.source))].join(' / ');

  // 1. 出口在海外（非 CN），但域名解析经过了中国大陆解析服务器
  //    区分「全部走国内（all_cn -> critical）」与「既有海外又有国内（mixed_split -> notice 温和留意）」
  if (exitCountry && exitCountry !== 'CN' && cnResolvers.length > 0) {
    const providerText = summarizeProviders(cnResolvers);
    if (overseasResolvers.length > 0) {
      const overseasText = summarizeProviders(overseasResolvers);
      return {
        status: 'notice',
        beta,
        resolvers,
        hasLeak: false,
        cnLeakScope: 'mixed_split',
        conclusion: `测试域名同时经过海外（${overseasText}）与中国大陆（${providerText}）DNS 服务商`,
        evidence: `当前网页出口位于${countryCodeToZh(exitCountry)}，本次测试中部分域名经由海外解析器（${overseasText}），另有部分域名经过中国大陆递归解析器（${providerText}），常见于按域名分流或本地预解析。注：这里显示的是替你查域名的 DNS 服务器归属，而非你设备的第二个 IP。`,
        suggestion:
          '这常见于网络按域名分流。若希望所有测试域名统一走海外解析，可在浏览器「使用安全 DNS（DoH）」改选自定义海外公共 DNS，或关闭浏览器自带 DoH 交由系统网络统一接管后刷新复测。',
        source: uniqueSources || 'browserleaks.net + Fastly',
        latencyMs,
      };
    }

    return {
      status: 'critical',
      beta,
      resolvers,
      hasLeak: true,
      cnLeakScope: 'all_cn',
      conclusion: `域名解析全部经过中国大陆 DNS 服务商（${providerText}）`,
      evidence: `当前网页出口位于${countryCodeToZh(exitCountry)}，但所有返回结果的测试域名均经过中国大陆递归解析服务器（${providerText}）。注：这里显示的是替你查域名的 DNS 服务器归属，而非你设备的第二个 IP。`,
      suggestion:
        '在浏览器「设置 → 隐私和安全 → 安全 → 使用安全 DNS」开启并改选自定义海外公共 DNS（如 Cloudflare 1.1.1.1 或 Google Public DNS）；若系统网络已统一接管 DNS 或改后网页打不开，则设为关闭交由系统统一处理，随后刷新复测。',
      source: uniqueSources || 'browserleaks.net + Fastly',
      latencyMs,
    };
  }

  // 2. 区分同国解析服务器 / 全球 Anycast 公共 DNS / 跨国非公共运营商 DNS
  const nonSameNonPublic = resolvers.filter((r) => {
    if (!exitCountry || !r.country) return false;
    if (r.country === exitCountry) return false;
    return !isPublicAnycastDns(r.isp, r.ip);
  });

  const crossRegionAnycast = resolvers.filter((r) => {
    if (!exitCountry || !r.country) return false;
    return r.country !== exitCountry && isPublicAnycastDns(r.isp, r.ip);
  });

  if (nonSameNonPublic.length > 0) {
    const providerText = summarizeProviders(nonSameNonPublic);
    return {
      status: 'risk',
      beta,
      resolvers,
      hasLeak: true,
      conclusion: `检测到跨区非公共 DNS 解析服务器（${providerText}）`,
      evidence: `当前网页出口位于${countryCodeToZh(exitCountry)}，但负责解析域名的递归 DNS 服务器位于其他地区（${providerText}）。注：这是 DNS 服务器所在地，并非设备本身的另一出口 IP。`,
      suggestion:
        '可在浏览器「设置 → 隐私和安全 → 安全 → 使用安全 DNS」改为自定义公共 DNS（或关闭交由系统网络统一管理）后刷新复测，确认解析服务商地区符合预期。',
      source: uniqueSources || 'browserleaks.net + Fastly',
      latencyMs,
    };
  }

  if (crossRegionAnycast.length > 0) {
    const anycastNames = summarizeProviders(crossRegionAnycast);
    const status: ProbeStatus = 'ok';
    return {
      status,
      beta,
      resolvers,
      hasLeak: false,
      conclusion: `未发现本地运营商 DNS 泄露（使用公共 Anycast DNS：${anycastNames}）`,
      evidence: `观测到的递归解析服务器属于全球公共 Anycast DNS（${anycastNames}），这类服务会按网络路由就近应答，所在国家与出口国不同不一定代表泄露；本次未观察到中国大陆运营商 DNS。`,
      suggestion: null,
      source: uniqueSources || 'browserleaks.net + Fastly',
      latencyMs,
    };
  }

  const providerSummary = summarizeProviders(resolvers);
  if (!exitCountry || resolvers.some(r => !r.country)) {
    return {
      status: 'unknown', beta, resolvers, hasLeak: null, latencyMs,
      conclusion: `已识别解析器，缺少足够的地区信息（${providerSummary}）`,
      evidence: '无法完整对比出口与解析器地区，请按预期的 DNS 服务商复核。',
      source: uniqueSources,
    };
  }
  return {
    status: 'ok',
    beta,
    resolvers,
    hasLeak: false,
    conclusion: `DNS 解析位于${countryCodeToZh(exitCountry)}（${providerSummary}），与出口一致`,
    evidence: `本次负责查询测试域名的 DNS 解析服务器为 ${providerSummary}（共 ${resolvers.length} 个解析节点），未发现与出口冲突的本地运营商 DNS。`,
    suggestion: null,
    source: uniqueSources || 'browserleaks.net + Fastly',
    latencyMs,
  };
}

/**
 * 浏览器端同时运行 IPQC 权威观测与 BrowserLeaks、Fastly 交叉核对；全部未返回时再尝试 Surfshark。
 */
export async function runDnsLeakProbe(
  options: DnsProbeOptions = {},
): Promise<ProbeResult<DnsLeakReport>> {
  const startedAt = perfNow();
  const timeoutMs = options.timeoutMs ?? 5000;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const signal = options.signal;

  const useObserver = options.useObserver ?? typeof window !== 'undefined';
  const v4Count = options.counts?.browserleaksV4 ?? (useObserver ? 1 : 3);
  const v6Count = options.counts?.browserleaksV6 ?? (useObserver ? 1 : 2);
  const fastlyCount = options.counts?.fastly ?? (useObserver ? 1 : 3);
  const surfsharkCount = options.counts?.surfsharkFallback ?? 2;

  const tasks: Array<Promise<DnsResolverInfo[]>> = [];
  if (useObserver) tasks.push(observeDns(fetchImpl,signal));

  for (let i = 0; i < v4Count; i++) {
    const sub = generateRandomSubdomain(10);
    tasks.push(
      fetchWithTimeout(
        `https://${sub}.dns4.browserleaks.net/`,
        { method: 'GET', timeoutMs, signal },
        fetchImpl,
      )
        .then(async ({ response }) => {
          if (!response.ok) return [];
          return parseBrowserLeaksDnsPayload(await response.json(), 'browserleaks.net (v4)');
        })
        .catch(() => []),
    );
  }

  for (let i = 0; i < v6Count; i++) {
    const sub = generateRandomSubdomain(10);
    tasks.push(
      fetchWithTimeout(
        `https://${sub}.dns6.browserleaks.net/`,
        { method: 'GET', timeoutMs, signal },
        fetchImpl,
      )
        .then(async ({ response }) => {
          if (!response.ok) return [];
          return parseBrowserLeaksDnsPayload(await response.json(), 'browserleaks.net (v6)');
        })
        .catch(() => []),
    );
  }

  for (let i = 0; i < fastlyCount; i++) {
    const sub = generateRandomSubdomain(10);
    tasks.push(
      fetchWithTimeout(
        `https://${sub}.u.fastly-analytics.com/debug_resolver`,
        { method: 'GET', timeoutMs, signal },
        fetchImpl,
      )
        .then(async ({ response }) => {
          if (!response.ok) return [];
          return parseFastlyResolverPayload(await response.json());
        })
        .catch(() => []),
    );
  }

  const settled = await Promise.all(tasks);
  let collected = settled.flat();
  let usedFallback = false;

  if (collected.length === 0 && surfsharkCount > 0 && !signal?.aborted) {
    usedFallback = true;
    const fallbackTasks: Array<Promise<DnsResolverInfo[]>> = [];
    for (let i = 0; i < surfsharkCount; i++) {
      const sub = generateRandomSubdomain(10);
      fallbackTasks.push(
        fetchWithTimeout(
          `https://${sub}.ipv4.surfsharkdns.com/`,
          { method: 'GET', timeoutMs, signal },
          fetchImpl,
        )
          .then(async ({ response }) => {
            if (!response.ok) return [];
            return parseSurfsharkDnsPayload(await response.json());
          })
          .catch(() => []),
      );
    }
    collected = (await Promise.all(fallbackTasks)).flat();
  }

  const report = evaluateDnsResolvers(collected, {
    exitCountry: options.exitCountry,
    beta: usedFallback || (useObserver && !settled[0]?.length),
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
  });

  return wrapDnsProbeResult(report);
}

/**
 * 当主出口国家码稍后到达时，直接重算已有 DNS 探测结论，无需重复请求网络
 */
export function reevaluateDnsProbe(
  previous: ProbeResult<DnsLeakReport>,
  exitCountry: string | null | undefined,
): ProbeResult<DnsLeakReport> {
  if (!previous.data) return previous;
  const report = evaluateDnsResolvers(previous.data.resolvers, {
    exitCountry,
    beta: previous.data.beta,
    latencyMs: previous.latencyMs,
  });
  return wrapDnsProbeResult(report);
}

export function wrapDnsProbeResult(report: DnsLeakReport): ProbeResult<DnsLeakReport> {
  return {
    id: 'dns',
    name: report.beta ? 'DNS 解析服务商（Beta）' : 'DNS 解析服务商',
    status: report.status,
    conclusion: report.conclusion,
    evidence: report.evidence,
    suggestion: report.suggestion ?? null,
    source: report.source,
    latencyMs: report.latencyMs,
    data: report,
    updatedAt: nowIso(),
  };
}
