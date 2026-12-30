/**
 * 双栈域名出口 + 各平台看到出口 + 一期网站分流测试模块
 *
 * 基于第零步实测结论（docs/research/step0-verification.md）与 P0/P1 严谨度升级：
 * - 双栈只用域名、绝不用裸 IP（如 1.1.1.1）：
 *   - IPv4：ipv4.icanhazip.com（主）/ api4.ipify.org（备）/ ipv4.seeip.org（兜底）
 *   - 国际 IPv6：ipv6.icanhazip.com / api6.ipify.org（纯 AAAA）
 *   - 国内双栈 IPv6：www.cloudflare-cn.com/cdn-cgi/trace（独立标注真实来源，绝不张冠李戴为 api6.ipify.org！）
 * - 未测得 IPv6 时诚实写“本次未测得 IPv6”（绝不武断写“不会发生 IPv6 侧漏”）；
 *   测得时明确区分是国际 IPv6 还是国内双栈 IPv6，并结合运营商前缀提示是否与 IPv4 存在跨地区差异。
 * - 国内外分流测试站：claude.ai、chatgpt.com、www.cloudflare.com、gitlab.com、github.com（连通）、
 *   国内多源并发（myip.ipip.net/json + 网易/字节 CDN HEAD + qualcomm.cn + my.ip.cn）；国内端点不因 category=china 就标告警。
 */

import type {
  EgressEndpointGroup,
  EgressEndpointResult,
  EgressReport,
  ProbeResult,
  ProbeStatus,
} from '@/types/ipqc';
import {
  createEgressRequestPool,
  firstInOrder,
  MOBILE_EGRESS_SLOTS,
  runProbeGroup,
  shouldUseMobileEgressQueue,
  type EgressRequests,
  type EgressTaskClock,
} from './egress-scheduling';
import {
  countryCodeToZh,
  extractIpFromText,
  fetchWithTimeout,
  identifyIpv6ProviderHint,
  isPublicIp,
  isValidIp,
  isValidIpv4,
  isValidIpv6,
  normalizeCountryCode,
  nowIso,
  parseCloudflareTrace,
  perfNow,
  type CloudflareTraceData,
} from './utils';

export interface FastPublicIpResult {
  ip: string;
  source: string;
  country?: string | null;
  latencyMs: number;
}

export interface FastPublicIpOptions {
  /** 单项请求超时，默认 4000ms */
  timeoutMs?: number;
  /** 国际源优先等待窗口，默认 2200ms（照顾跨境代理，避免国内直连 116ms 抢跑劫持国际代理出口） */
  intlGraceMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/**
 * 极速公网 IPv4 竞速器（供 /api/whoami 返回私网/回环地址时第一时间定位真实公网出口）：
 * - 第一梯队并发竞速：ipv4.icanhazip.com、api4.ipify.org?format=json、www.cloudflare.com/cdn-cgi/trace
 * - 第二梯队国内兜底：myip.ipip.net/json（同步起跑，仅在第一梯队全部失败或超过 intlGraceMs 仍未返回时启用，
 *   防止国内分流代理用户的 116ms 国内直连把真实国际出口劫持掉）
 */
export async function resolveFastPublicIpv4(
  options: FastPublicIpOptions = {},
): Promise<FastPublicIpResult | null> {
  const timeoutMs = options.timeoutMs ?? 4000;
  const intlGraceMs = Math.min(options.intlGraceMs ?? 2200, timeoutMs);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const externalSignal = options.signal;
  const startedAt = perfNow();

  const innerController = new AbortController();
  const onExternalAbort = () => innerController.abort();
  if (externalSignal) {
    if (externalSignal.aborted) return null;
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const cleanup = () => {
    innerController.abort();
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  };

  const askIcanhazip = async (): Promise<FastPublicIpResult> => {
    const { response, latencyMs } = await fetchWithTimeout(
      'https://ipv4.icanhazip.com/',
      { method: 'GET', timeoutMs, signal: innerController.signal },
      fetchImpl,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const ip = extractIpFromText(await response.text());
    if (!ip || !isValidIpv4(ip) || !isPublicIp(ip)) throw new Error('Invalid public IPv4');
    return { ip, source: 'ipv4.icanhazip.com', latencyMs };
  };

  const askIpify = async (): Promise<FastPublicIpResult> => {
    const { response, latencyMs } = await fetchWithTimeout(
      'https://api4.ipify.org?format=json',
      { method: 'GET', timeoutMs, signal: innerController.signal },
      fetchImpl,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    let ip: string | null = null;
    try {
      const json = JSON.parse(text) as { ip?: string };
      ip = json.ip && isValidIpv4(json.ip) ? json.ip : null;
    } catch {
      ip = extractIpFromText(text);
    }
    if (!ip || !isValidIpv4(ip) || !isPublicIp(ip)) throw new Error('Invalid public IPv4');
    return { ip, source: 'api4.ipify.org', latencyMs };
  };

  const askCloudflareTrace = async (): Promise<FastPublicIpResult> => {
    const { response, latencyMs } = await fetchWithTimeout(
      'https://www.cloudflare.com/cdn-cgi/trace',
      { method: 'GET', timeoutMs, signal: innerController.signal },
      fetchImpl,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parsed = parseCloudflareTrace(await response.text());
    if (!parsed.ip || !isValidIpv4(parsed.ip) || !isPublicIp(parsed.ip)) {
      throw new Error('Invalid CF public IPv4');
    }
    return {
      ip: parsed.ip,
      source: 'www.cloudflare.com/cdn-cgi/trace',
      country: parsed.loc,
      latencyMs,
    };
  };

  const askIpipCn = async (): Promise<FastPublicIpResult | null> => {
    try {
      const { response, latencyMs } = await fetchWithTimeout(
        'https://myip.ipip.net/json',
        { method: 'GET', timeoutMs, signal: innerController.signal },
        fetchImpl,
      );
      if (!response.ok) return null;
      const json = (await response.json()) as {
        data?: { ip?: string; location?: string[] };
      };
      const ip = json?.data?.ip ?? null;
      if (!ip || !isValidIpv4(ip) || !isPublicIp(ip)) return null;
      const locText = (json?.data?.location ?? []).join(' ');
      return {
        ip,
        source: 'myip.ipip.net/json',
        country: locText.includes('中国') ? 'CN' : null,
        latencyMs,
      };
    } catch {
      return null;
    }
  };

  const intlPromise: Promise<FastPublicIpResult | null> = Promise.any([
    askIcanhazip(),
    askIpify(),
    askCloudflareTrace(),
  ]).catch(() => null);

  const cnPromise: Promise<FastPublicIpResult | null> = askIpipCn();

  try {
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const result = await new Promise<FastPublicIpResult | null>((resolve) => {
      let settled = false;
      let cnResult: FastPublicIpResult | null | undefined = undefined;
      let intlFinished = false;
      let graceExpired = false;

      const finish = (val: FastPublicIpResult | null) => {
        if (settled) return;
        settled = true;
        if (graceTimer) clearTimeout(graceTimer);
        resolve(val);
      };

      graceTimer = setTimeout(() => {
        graceExpired = true;
        if (cnResult) {
          finish(cnResult);
        }
      }, intlGraceMs);

      intlPromise.then((res) => {
        intlFinished = true;
        if (res) {
          finish(res);
          return;
        }
        // 三个国际源全部失败 -> 立即采用已就绪的国内源，否则等国内源落袋
        if (cnResult !== undefined) {
          finish(cnResult);
        }
      });

      cnPromise.then((res) => {
        cnResult = res;
        if (intlFinished) {
          finish(res);
        } else if (graceExpired && res) {
          finish(res);
        }
      });
    });

    if (result) {
      return {
        ...result,
        latencyMs: result.latencyMs || Math.max(0, Math.round(perfNow() - startedAt)),
      };
    }
    return null;
  } finally {
    cleanup();
  }
}

export interface EgressProbeOptions {
  /** 专项页仅查双栈和国内回显，避免额外访问无关站点。 */
  stackOnly?: boolean;
  /** 单项异步探测超时，默认 4500ms（4000–5000ms 区间，照顾代理 RTT） */
  timeoutMs?: number;
  /** 后端 /api/whoami 观测到的访问本站出口 IP（可选，用于汇总对比） */
  selfIp?: string | null;
  selfCountry?: string | null;
  /** 探测配置档位：'home' 为全品类多站分流（零 AI 域名），'ai' 为 AI 专页（默认兼容） */
  egressProfile?: 'home' | 'ai';
  /** 显式指定时沿用原任务并发上限；手机端完整首页默认按实际请求复用名额。 */
  concurrency?: number;
  /** 单站完成时的局部快照回调（status 为 'running'） */
  onProgress?: (partial: ProbeResult<EgressReport>) => void;
  /** 由实时首页自检显式启用。仅在整组正常结束时返回计时摘要。 */
  measureTasks?: boolean;
  /** 可注入 fetch 实现便于单元测试 */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface EgressTaskTiming {
  id: string;
  queueMs: number;
  elapsedMs: number;
  timeouts: number;
  reachable: boolean;
}

export interface EgressTiming {
  pooled: boolean;
  sample: EgressTaskTiming;
  last: EgressTaskTiming;
  gapMs: number;
}

export interface EgressProbeBundle {
  probe: ProbeResult<EgressReport>;
  timing?: EgressTiming;
  /** 透传给 ai-platforms.ts 复用，避免重复请求同一 trace 端点 */
  traces: {
    claude: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
    chatgpt: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
    cloudflare: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
    chinaCf?: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
  };
  /** 是否在国际无 IPv6 时由国内站点捕获到了直连 IPv6 */
  domesticDirectIpv6: string | null;
}

export interface ObservedIpv6Detail {
  ip: string | null;
  /** 真实观测来源，绝不把 cloudflare-cn.com 标错为 api6.ipify.org */
  source: string;
  scope: 'international' | 'domestic_only' | 'none';
  countryCode: string | null;
  providerHint: string | null;
  hasCrossRegionConflict: boolean;
  statusLabel: string;
  summary: string;
}

/**
 * 统一从 EgressReport 派生诚实、来源准确的 IPv6 观测解读（供 environment.ts 与前端 DetailsSection 共用）
 */
export function getObservedIpv6Detail(
  egress: EgressReport | null | undefined,
  ipv4Country?: string | null,
): ObservedIpv6Detail {
  const v4Country = normalizeCountryCode(ipv4Country);
  if (!egress) {
    return {
      ip: null,
      source: 'ipv6.icanhazip.com / api6.ipify.org',
      scope: 'none',
      countryCode: null,
      providerHint: null,
      hasCrossRegionConflict: false,
      statusLabel: '检测中',
      summary: '正在通过纯 AAAA 域名检测 IPv6 出口…',
    };
  }

  const intlEp = egress.endpoints.find((e) => e.id === 'ipv6' && e.ip && isValidIpv6(e.ip));
  const domesticEp = egress.endpoints.find(
    (e) => e.id === 'china_cf' && e.ip && isValidIpv6(e.ip),
  );

  if (intlEp && intlEp.ip) {
    const hint = identifyIpv6ProviderHint(intlEp.ip);
    const v6Country = normalizeCountryCode(intlEp.country) ?? hint?.countryCode ?? null;
    const hasConflict = Boolean(v4Country && v6Country && v4Country !== v6Country);
    const providerSuffix = hint ? `（${hint.provider}）` : '';

    return {
      ip: intlEp.ip,
      source: intlEp.source,
      scope: 'international',
      countryCode: v6Country,
      providerHint: hint?.provider ?? null,
      hasCrossRegionConflict: hasConflict,
      statusLabel: hasConflict ? '跨区双栈差异' : '测得国际 IPv6',
      summary: hasConflict
        ? `通过 ${intlEp.source} 测得国际 IPv6${providerSuffix}（归属${countryCodeToZh(v6Country)}），与 IPv4 出口所在地区（${countryCodeToZh(v4Country)}）不一致；浏览器通常优先使用 IPv6。`
        : `通过 ${intlEp.source} 测得国际 IPv6${providerSuffix}，尚未确认与 IPv4 存在地区差异，可留意双栈归属是否一致。`,
    };
  }

  if (domesticEp && domesticEp.ip) {
    const hint = identifyIpv6ProviderHint(domesticEp.ip);
    const v6Country = normalizeCountryCode(domesticEp.country) ?? hint?.countryCode ?? null;
    const hasConflict = Boolean(v4Country && v6Country && v4Country !== v6Country);
    const providerLabel =
      hint && v6Country
        ? `${countryCodeToZh(v6Country)} · ${hint.provider}`
        : hint
          ? hint.provider
          : v6Country
            ? countryCodeToZh(v6Country)
            : '地区未知';

    return {
      ip: domesticEp.ip,
      source: domesticEp.source,
      scope: 'domestic_only',
      countryCode: v6Country,
      providerHint: hint?.provider ?? null,
      hasCrossRegionConflict: hasConflict,
      statusLabel: hasConflict ? '国内直连 IPv6' : '测得国内 IPv6',
      summary: hasConflict
        ? `国际 IPv6 探测未测得地址，仅国内双栈站点（${domesticEp.source}）测得 IPv6（${providerLabel}），与当前${countryCodeToZh(v4Country)} IPv4 出口不在同一地区；仅凭国内站回显尚不能判断海外站点的 IPv6 出口。`
        : `国际 IPv6 未测得地址，仅国内双栈站点（${domesticEp.source}）测得 IPv6（${providerLabel}），尚不能判断海外站点的 IPv6 出口。`,
    };
  }

  // 既无国际 IPv6 也无国内 IPv6：诚实标注“本次未测得”，绝不断言“不会发生 IPv6 侧漏”
  return {
    ip: null,
    source: 'ipv6.icanhazip.com / api6.ipify.org / www.cloudflare-cn.com',
    scope: 'none',
    countryCode: null,
    providerHint: null,
    hasCrossRegionConflict: false,
    statusLabel: '本次未测得',
    summary: '本次纯 AAAA 国际域名与国内双栈探测均未测得公网 IPv6 出口。',
  };
}

export interface SecondaryStackCandidate {
  ip: string;
  version: 4 | 6;
  scope: 'international' | 'domestic_only';
  source: string;
}

/**
 * 从双栈出口探测结果中提取与主报告协议族相反的公网副栈地址（用于自检模式双栈同屏对比）。
 * 优先选择国际纯协议栈出口；仅当无国际 IPv6 且测得国内双栈 IPv6 时保留为 domestic_only 参考。
 */
export function resolveSecondaryStackFromEgress(
  primaryIp: string | null | undefined,
  egress: EgressReport | null | undefined,
): SecondaryStackCandidate | null {
  if (!primaryIp || !egress || !isPublicIp(primaryIp)) return null;

  const primaryIsV6 = isValidIpv6(primaryIp);
  const endpoints = egress.endpoints ?? [];

  if (!primaryIsV6) {
    // 主报告为 IPv4：优先查找国际纯 IPv6 出口，再回退国内双栈站点测得的 IPv6
    const intlV6Ep =
      endpoints.find(
        (e) =>
          e.id === 'ipv6' &&
          e.reachable &&
          e.echoesIp !== false &&
          e.ip &&
          isValidIpv6(e.ip) &&
          isPublicIp(e.ip),
      ) ??
      endpoints.find(
        (e) =>
          e.category !== 'china' &&
          e.reachable &&
          e.echoesIp !== false &&
          e.ip &&
          isValidIpv6(e.ip) &&
          isPublicIp(e.ip),
      );
    if (intlV6Ep?.ip && intlV6Ep.ip !== primaryIp) {
      return {
        ip: intlV6Ep.ip,
        version: 6,
        scope: 'international',
        source: intlV6Ep.source,
      };
    }

    const domesticV6Ep = endpoints.find(
      (e) =>
        e.id === 'china_cf' &&
        e.reachable &&
        e.echoesIp !== false &&
        e.ip &&
        isValidIpv6(e.ip) &&
        isPublicIp(e.ip),
    );
    if (domesticV6Ep?.ip && domesticV6Ep.ip !== primaryIp) {
      return {
        ip: domesticV6Ep.ip,
        version: 6,
        scope: 'domestic_only',
        source: domesticV6Ep.source,
      };
    }

    if (
      egress.ipv6 &&
      isValidIpv6(egress.ipv6) &&
      isPublicIp(egress.ipv6) &&
      egress.ipv6 !== primaryIp
    ) {
      return {
        ip: egress.ipv6,
        version: 6,
        scope: 'international',
        source: '双栈域名探测',
      };
    }
    return null;
  }

  // 主报告为 IPv6：查找国际公网 IPv4 出口
  const intlV4Ep =
    endpoints.find(
      (e) =>
        e.id === 'ipv4' &&
        e.reachable &&
        e.echoesIp !== false &&
        e.ip &&
        isValidIpv4(e.ip) &&
        isPublicIp(e.ip),
    ) ??
    endpoints.find(
      (e) =>
        e.category !== 'china' &&
        e.reachable &&
        e.echoesIp !== false &&
        e.ip &&
        isValidIpv4(e.ip) &&
        isPublicIp(e.ip),
    );
  if (intlV4Ep?.ip && intlV4Ep.ip !== primaryIp) {
    return {
      ip: intlV4Ep.ip,
      version: 4,
      scope: 'international',
      source: intlV4Ep.source,
    };
  }

  if (
    egress.ipv4 &&
    isValidIpv4(egress.ipv4) &&
    isPublicIp(egress.ipv4) &&
    egress.ipv4 !== primaryIp
  ) {
    return {
      ip: egress.ipv4,
      version: 4,
      scope: 'international',
      source: '双栈域名探测',
    };
  }

  return null;
}

async function fetchIpv4Domain(
  requests: EgressRequests,
  signal: AbortSignal,
): Promise<EgressEndpointResult> {
  const candidates = [
    {
      name: 'ipv4.icanhazip.com',
      url: 'https://ipv4.icanhazip.com/',
      parse: (text: string) => extractIpFromText(text),
    },
    {
      name: 'api4.ipify.org',
      url: 'https://api4.ipify.org?format=json',
      parse: (text: string) => {
        try {
          const data = JSON.parse(text) as { ip?: string };
          return data.ip && isValidIpv4(data.ip) ? data.ip : null;
        } catch {
          return extractIpFromText(text);
        }
      },
    },
    {
      name: 'ipv4.seeip.org',
      url: 'https://ipv4.seeip.org/jsonip',
      parse: (text: string) => {
        try {
          const data = JSON.parse(text) as { ip?: string };
          return data.ip && isValidIpv4(data.ip) ? data.ip : null;
        } catch {
          return extractIpFromText(text);
        }
      },
    },
  ];

  const startedAt = perfNow();
  const winner = await firstInOrder(
    candidates.map((candidate) => async () => {
      const { response, latencyMs, text } = await requests.echo(candidate.url, signal);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const ip = candidate.parse(text);
      if (!ip || !isValidIpv4(ip)) throw new Error('Invalid IPv4');
      return { ip, latencyMs, source: candidate.name };
    }),
    signal,
    requests.overlapAfterMs,
  );
  if (winner) {
    return {
      id: 'ipv4',
      label: '国际 IPv4 出口',
      category: 'ipv4',
      ip: winner.ip,
      reachable: true,
      echoesIp: true,
      status: 'ok',
      latencyMs: winner.latencyMs,
      source: winner.source,
      note: '纯 A 记录域名回显',
    };
  }

  return {
    id: 'ipv4',
    label: '国际 IPv4 出口',
    category: 'ipv4',
    ip: null,
    reachable: false,
    echoesIp: true,
    status: 'unknown',
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
    source: 'ipv4.icanhazip.com / api4.ipify.org',
    note: '本次未测得国际 IPv4 出口',
  };
}

async function fetchIpv6Domain(
  requests: EgressRequests,
  signal: AbortSignal,
): Promise<EgressEndpointResult> {
  const candidates = [
    {
      name: 'ipv6.icanhazip.com',
      url: 'https://ipv6.icanhazip.com/',
      parse: (text: string) => extractIpFromText(text),
    },
    {
      name: 'api6.ipify.org',
      url: 'https://api6.ipify.org?format=json',
      parse: (text: string) => {
        try {
          const data = JSON.parse(text) as { ip?: string };
          return data.ip && isValidIpv6(data.ip) ? data.ip : null;
        } catch {
          return extractIpFromText(text);
        }
      },
    },
  ];

  const startedAt = perfNow();
  const attempts = candidates.map(async (candidate) => {
    const { response, latencyMs, text } = await requests.echo(candidate.url, signal);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const ip = candidate.parse(text);
    if (!ip || !isValidIpv6(ip)) throw new Error('No IPv6 address');
    return { ip, latencyMs, source: candidate.name };
  });

  try {
    const winner = await Promise.any(attempts);
    const hint = identifyIpv6ProviderHint(winner.ip);
    return {
      id: 'ipv6',
      label: '国际 IPv6 出口',
      category: 'ipv6',
      ip: winner.ip,
      country: hint?.countryCode ?? null,
      reachable: true,
      echoesIp: true,
      status: 'ok',
      latencyMs: winner.latencyMs,
      source: winner.source,
      note: hint ? `国际双栈回显（${hint.provider}）` : '测得国际 IPv6 出口',
    };
  } catch {
    return {
      id: 'ipv6',
      label: '国际 IPv6 出口',
      category: 'ipv6',
      ip: null,
      reachable: false,
      echoesIp: true,
      status: 'unknown',
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
      source: 'ipv6.icanhazip.com / api6.ipify.org',
      note: '本次未测得国际 IPv6 出口',
    };
  }
}

async function fetchCfTraceEndpoint(
  config: {
    id: string;
    label: string;
    category: EgressEndpointResult['category'];
    group?: EgressEndpointGroup;
    url: string;
    source: string;
  },
  requests: EgressRequests,
  signal?: AbortSignal,
): Promise<{
  endpoint: EgressEndpointResult;
  trace: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
}> {
  const startedAt = perfNow();
  try {
    const { response, latencyMs, text } = await requests.echo(config.url, signal);
    if (!response.ok) {
      return {
        endpoint: {
          id: config.id,
          label: config.label,
          category: config.category,
          ...(config.group ? { group: config.group } : {}),
          ip: null,
          reachable: false,
          echoesIp: true,
          status: 'unknown',
          latencyMs,
          source: config.source,
          note: `HTTP ${response.status}`,
        },
        trace: null,
      };
    }
    const parsed = parseCloudflareTrace(text);
    return {
      endpoint: {
        id: config.id,
        label: config.label,
        category: config.category,
        ...(config.group ? { group: config.group } : {}),
        ip: parsed.ip,
        country: normalizeCountryCode(parsed.loc),
        colo: parsed.colo,
        reachable: Boolean(parsed.ip),
        echoesIp: true,
        status: parsed.ip ? 'ok' : 'unknown',
        latencyMs,
        source: config.source,
        note: parsed.warp && parsed.warp !== 'off' ? `WARP: ${parsed.warp}` : null,
      },
      trace: { ...parsed, latencyMs, reachable: Boolean(parsed.ip) },
    };
  } catch {
    return {
      endpoint: {
        id: config.id,
        label: config.label,
        category: config.category,
        ...(config.group ? { group: config.group } : {}),
        ip: null,
        reachable: false,
        echoesIp: true,
        status: 'unknown',
        latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
        source: config.source,
        note: '请求超时或网络不可达',
      },
      trace: null,
    };
  }
}

export interface VerifiedCfTraceProbeConfig {
  id: string;
  label: string;
  category: EgressEndpointResult['category'];
  group?: EgressEndpointGroup;
  url: string;
  source: string;
}

interface VerifiedJsonIpProbeConfig {
  id: string;
  label: string;
  category: EgressEndpointResult['category'];
  group?: EgressEndpointGroup;
  url: string;
  source: string;
  note?: string;
}

export interface MajorConnectivityProbeConfig {
  id: string;
  label: string;
  url: string;
  source: string;
  mode: 'cors' | 'no-cors';
  group: 'major_connectivity';
}

/**
 * 首页全品类多站分流（22 个经 Chrome CORS 实测通过的去重 `/cdn-cgi/trace` 站点，零 AI 域名）
 */
export const HOME_EGRESS_PROBES: readonly VerifiedCfTraceProbeConfig[] = [
  // 社媒 / 内容
  {
    id: 'x',
    label: 'X (Twitter)',
    category: 'global',
    group: 'social',
    url: 'https://x.com/cdn-cgi/trace',
    source: 'x.com/cdn-cgi/trace',
  },
  {
    id: 'quora',
    label: 'Quora',
    category: 'global',
    group: 'social',
    url: 'https://www.quora.com/cdn-cgi/trace',
    source: 'www.quora.com/cdn-cgi/trace',
  },
  {
    id: 'medium',
    label: 'Medium',
    category: 'global',
    group: 'social',
    url: 'https://medium.com/cdn-cgi/trace',
    source: 'medium.com/cdn-cgi/trace',
  },
  {
    id: 'patreon',
    label: 'Patreon',
    category: 'global',
    group: 'social',
    url: 'https://www.patreon.com/cdn-cgi/trace',
    source: 'www.patreon.com/cdn-cgi/trace',
  },
  {
    id: 'producthunt',
    label: 'Product Hunt',
    category: 'global',
    group: 'social',
    url: 'https://www.producthunt.com/cdn-cgi/trace',
    source: 'www.producthunt.com/cdn-cgi/trace',
  },
  // 跨境电商
  {
    id: 'shopify',
    label: 'Shopify',
    category: 'global',
    group: 'ecommerce',
    url: 'https://www.shopify.com/cdn-cgi/trace',
    source: 'www.shopify.com/cdn-cgi/trace',
  },
  {
    id: 'shein',
    label: 'SHEIN',
    category: 'global',
    group: 'ecommerce',
    url: 'https://www.shein.com/cdn-cgi/trace',
    source: 'www.shein.com/cdn-cgi/trace',
  },
  // 自由职业 / 求职
  {
    id: 'upwork',
    label: 'Upwork',
    category: 'global',
    group: 'freelance',
    url: 'https://www.upwork.com/cdn-cgi/trace',
    source: 'www.upwork.com/cdn-cgi/trace',
  },
  {
    id: 'fiverr',
    label: 'Fiverr',
    category: 'global',
    group: 'freelance',
    url: 'https://www.fiverr.com/cdn-cgi/trace',
    source: 'www.fiverr.com/cdn-cgi/trace',
  },
  {
    id: 'indeed',
    label: 'Indeed',
    category: 'global',
    group: 'freelance',
    url: 'https://www.indeed.com/cdn-cgi/trace',
    source: 'www.indeed.com/cdn-cgi/trace',
  },
  // 加密 / 金融
  {
    id: 'coinbase',
    label: 'Coinbase',
    category: 'global',
    group: 'crypto',
    url: 'https://www.coinbase.com/cdn-cgi/trace',
    source: 'www.coinbase.com/cdn-cgi/trace',
  },
  // 办公 / 设计 / 教育
  {
    id: 'notion',
    label: 'Notion',
    category: 'global',
    group: 'productivity',
    url: 'https://www.notion.so/cdn-cgi/trace',
    source: 'www.notion.so/cdn-cgi/trace',
  },
  {
    id: 'canva',
    label: 'Canva',
    category: 'global',
    group: 'productivity',
    url: 'https://www.canva.com/cdn-cgi/trace',
    source: 'www.canva.com/cdn-cgi/trace',
  },
  {
    id: 'zoom',
    label: 'Zoom',
    category: 'global',
    group: 'productivity',
    url: 'https://zoom.us/cdn-cgi/trace',
    source: 'zoom.us/cdn-cgi/trace',
  },
  {
    id: 'udemy',
    label: 'Udemy',
    category: 'global',
    group: 'productivity',
    url: 'https://www.udemy.com/cdn-cgi/trace',
    source: 'www.udemy.com/cdn-cgi/trace',
  },
  // 开发 / 云
  {
    id: 'gitlab',
    label: 'GitLab',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://gitlab.com/cdn-cgi/trace',
    source: 'gitlab.com/cdn-cgi/trace',
  },
  {
    id: 'npm',
    label: 'npm Registry',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://registry.npmjs.org/cdn-cgi/trace',
    source: 'registry.npmjs.org/cdn-cgi/trace',
  },
  {
    id: 'stackoverflow',
    label: 'Stack Overflow',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://stackoverflow.com/cdn-cgi/trace',
    source: 'stackoverflow.com/cdn-cgi/trace',
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://www.cloudflare.com/cdn-cgi/trace',
    source: 'www.cloudflare.com/cdn-cgi/trace',
  },
  {
    id: 'digitalocean',
    label: 'DigitalOcean',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://www.digitalocean.com/cdn-cgi/trace',
    source: 'www.digitalocean.com/cdn-cgi/trace',
  },
  {
    id: 'namecheap',
    label: 'Namecheap',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://www.namecheap.com/cdn-cgi/trace',
    source: 'www.namecheap.com/cdn-cgi/trace',
  },
  {
    id: 'gitbook',
    label: 'GitBook',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://gitbook.com/cdn-cgi/trace',
    source: 'gitbook.com/cdn-cgi/trace',
  },
];

/**
 * 首页大平台连通性静态资源探测（方案 A：仅测静态资源请求完成与耗时，不回显 IP，不计入同族分流分母）
 */
export const HOME_MAJOR_CONNECTIVITY_PROBES: readonly MajorConnectivityProbeConfig[] = [
  // CORS 200 实测组（消除 no-cors 假阳性）
  {
    id: 'github',
    label: 'GitHub',
    url: 'https://github.githubassets.com/favicons/favicon.svg',
    source: 'github.githubassets.com/favicons/favicon.svg',
    mode: 'cors',
    group: 'major_connectivity',
  },
  {
    id: 'reddit',
    label: 'Reddit',
    url: 'https://www.redditstatic.com/desktop2x/img/favicon/favicon-32x32.png',
    source: 'www.redditstatic.com/.../favicon-32x32.png',
    mode: 'cors',
    group: 'major_connectivity',
  },
  {
    id: 'discord',
    label: 'Discord',
    url: 'https://cdn.discordapp.com/embed/avatars/0.png',
    source: 'cdn.discordapp.com/embed/avatars/0.png',
    mode: 'cors',
    group: 'major_connectivity',
  },
  {
    id: 'amazon',
    label: 'Amazon',
    url: 'https://images-na.ssl-images-amazon.com/images/G/01/x-locale/common/transparent-pixel._CB485935036_.gif',
    source: 'images-na.ssl-images-amazon.com/.../transparent-pixel.gif',
    mode: 'cors',
    group: 'major_connectivity',
  },
  {
    id: 'facebook',
    label: 'Facebook',
    url: 'https://www.facebook.com/images/fb_icon_325x325.png',
    source: 'www.facebook.com/images/fb_icon_325x325.png',
    mode: 'cors',
    group: 'major_connectivity',
  },
  // 真实 browser+curl 核验 HTTP 200/204 的 no-cors 静态资源组
  {
    id: 'youtube',
    label: 'YouTube',
    url: 'https://www.youtube.com/generate_204',
    source: 'www.youtube.com/generate_204 (no-cors)',
    mode: 'no-cors',
    group: 'major_connectivity',
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    url: 'https://www.tiktok.com/robots.txt',
    source: 'www.tiktok.com/robots.txt (no-cors)',
    mode: 'no-cors',
    group: 'major_connectivity',
  },
  {
    id: 'netflix',
    label: 'Netflix',
    url: 'https://www.netflix.com/favicon.ico',
    source: 'www.netflix.com/favicon.ico (no-cors)',
    mode: 'no-cors',
    group: 'major_connectivity',
  },
  {
    id: 'instagram',
    label: 'Instagram',
    url: 'https://static.cdninstagram.com/favicon.ico',
    source: 'static.cdninstagram.com/favicon.ico (no-cors)',
    mode: 'no-cors',
    group: 'major_connectivity',
  },
  {
    id: 'ebay',
    label: 'eBay',
    url: 'https://www.ebay.com/favicon.ico',
    source: 'www.ebay.com/favicon.ico (no-cors)',
    mode: 'no-cors',
    group: 'major_connectivity',
  },
  {
    id: 'paypal',
    label: 'PayPal',
    url: 'https://www.paypal.com/robots.txt',
    source: 'www.paypal.com/robots.txt (no-cors)',
    mode: 'no-cors',
    group: 'major_connectivity',
  },
];

/**
 * AI 专页探测档位（供 /claude /chatgpt /gemini 使用）
 */
export const AI_EGRESS_PROBES: readonly VerifiedCfTraceProbeConfig[] = [
  {
    id: 'claude',
    label: 'Claude',
    category: 'ai',
    url: 'https://claude.ai/cdn-cgi/trace',
    source: 'claude.ai/cdn-cgi/trace',
  },
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    category: 'ai',
    url: 'https://chatgpt.com/cdn-cgi/trace',
    source: 'chatgpt.com/cdn-cgi/trace',
  },
  {
    id: 'anthropic',
    label: 'Anthropic 官网',
    category: 'ai',
    url: 'https://www.anthropic.com/cdn-cgi/trace',
    source: 'www.anthropic.com/cdn-cgi/trace',
  },
  {
    id: 'claude_com',
    label: 'Claude.com',
    category: 'ai',
    url: 'https://claude.com/cdn-cgi/trace',
    source: 'claude.com/cdn-cgi/trace',
  },
  {
    id: 'openai',
    label: 'OpenAI 官网',
    category: 'ai',
    url: 'https://openai.com/cdn-cgi/trace',
    source: 'openai.com/cdn-cgi/trace',
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    category: 'ai',
    url: 'https://www.perplexity.ai/cdn-cgi/trace',
    source: 'www.perplexity.ai/cdn-cgi/trace',
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://www.cloudflare.com/cdn-cgi/trace',
    source: 'www.cloudflare.com/cdn-cgi/trace',
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://gitlab.com/cdn-cgi/trace',
    source: 'gitlab.com/cdn-cgi/trace',
  },
  {
    id: 'npm',
    label: 'npm Registry',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://registry.npmjs.org/cdn-cgi/trace',
    source: 'registry.npmjs.org/cdn-cgi/trace',
  },
  {
    id: 'x',
    label: 'X (Twitter)',
    category: 'global',
    group: 'social',
    url: 'https://x.com/cdn-cgi/trace',
    source: 'x.com/cdn-cgi/trace',
  },
  {
    id: 'stackoverflow',
    label: 'Stack Overflow',
    category: 'global',
    group: 'dev_cloud',
    url: 'https://stackoverflow.com/cdn-cgi/trace',
    source: 'stackoverflow.com/cdn-cgi/trace',
  },
  {
    id: 'notion',
    label: 'Notion',
    category: 'global',
    group: 'productivity',
    url: 'https://www.notion.so/cdn-cgi/trace',
    source: 'www.notion.so/cdn-cgi/trace',
  },
];

const VERIFIED_JSON_IP_PROBES: VerifiedJsonIpProbeConfig[] = [
  {
    id: 'ipify_dual',
    label: 'ipify 双栈',
    category: 'global',
    group: 'core',
    url: 'https://api64.ipify.org?format=json',
    source: 'api64.ipify.org',
    note: 'A/AAAA 双栈回显',
  },
  {
    id: 'geojs',
    label: 'GeoJS',
    category: 'global',
    group: 'core',
    url: 'https://get.geojs.io/v1/ip.json',
    source: 'get.geojs.io/v1/ip.json',
    note: '独立 JSON 回显',
  },
];

async function fetchJsonIpEndpoint(
  config: VerifiedJsonIpProbeConfig,
  requests: EgressRequests,
  signal?: AbortSignal,
): Promise<EgressEndpointResult> {
  const startedAt = perfNow();
  try {
    const { response, latencyMs, text } = await requests.echo(config.url, signal);
    if (!response.ok) {
      return {
        id: config.id,
        label: config.label,
        category: config.category,
        ip: null,
        reachable: false,
        echoesIp: true,
        status: 'unknown',
        latencyMs,
        source: config.source,
        note: `HTTP ${response.status}`,
      };
    }

    let candidateIp: string | null = null;
    let parsedCountry: string | null = null;
    try {
      const json = JSON.parse(text) as { ip?: unknown; country?: unknown };
      if (typeof json.ip === 'string' && isValidIp(json.ip.trim())) {
        candidateIp = json.ip.trim();
      }
      if (typeof json.country === 'string') {
        parsedCountry = normalizeCountryCode(json.country);
      }
    } catch {
      candidateIp = extractIpFromText(text);
    }

    if (!candidateIp) {
      candidateIp = extractIpFromText(text);
    }

    if (!candidateIp || !isValidIp(candidateIp)) {
      return {
        id: config.id,
        label: config.label,
        category: config.category,
        ...(config.group ? { group: config.group } : {}),
        ip: null,
        reachable: false,
        echoesIp: true,
        status: 'unknown',
        latencyMs,
        source: config.source,
        note: '未读取到有效出口 IP',
      };
    }

    const v6Hint = isValidIpv6(candidateIp) ? identifyIpv6ProviderHint(candidateIp) : null;
    return {
      id: config.id,
      label: config.label,
      category: config.category,
      ...(config.group ? { group: config.group } : {}),
      ip: candidateIp,
      country: parsedCountry ?? v6Hint?.countryCode ?? null,
      reachable: true,
      echoesIp: true,
      status: 'ok',
      latencyMs,
      source: config.source,
      note: v6Hint ? `双栈回显（${v6Hint.provider}）` : (config.note ?? null),
    };
  } catch {
    return {
      id: config.id,
      label: config.label,
      category: config.category,
      ...(config.group ? { group: config.group } : {}),
      ip: null,
      reachable: false,
      echoesIp: true,
      status: 'unknown',
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
      source: config.source,
      note: '请求超时或网络不可达',
    };
  }
}

/**
 * 国内出口并发兜底探测（全部经第零步 HTTPS + CORS 实测通过）
 */
async function fetchChinaExit(
  requests: EgressRequests,
  signal: AbortSignal,
): Promise<EgressEndpointResult> {
  const startedAt = perfNow();

  const tryIpip = async () => {
    const { response, latencyMs, text } = await requests.echo('https://myip.ipip.net/json', signal);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = JSON.parse(text) as {
      ret?: string;
      data?: { ip?: string; location?: string[] };
    };
    const ip = data?.data?.ip;
    if (!ip || !isValidIpv4(ip)) throw new Error('Invalid ipip.net ip');
    const loc = (data?.data?.location ?? []).filter(Boolean).join(' ');
    const country = loc.includes('中国') ? 'CN' : null;
    return { ip, country, note: loc || null, latencyMs, source: 'myip.ipip.net/json' };
  };

  const tryNeteaseHead = async () => {
    const { response, latencyMs } = await requests.headers(
      'https://necaptcha.nosdn.127.net/ab7f4275c1744aa28e0a8f3a1c58c532.png',
      { method: 'HEAD', signal },
    );
    const rawIp = response.headers.get('cdn-user-ip');
    const ip = rawIp ? extractIpFromText(rawIp) : null;
    if (!ip) throw new Error('No cdn-user-ip header');
    return {
      ip,
      country: null,
      note: '网易 CDN 回显',
      latencyMs,
      source: 'necaptcha.nosdn.127.net',
    };
  };

  const tryBytedanceHead = async () => {
    const { response, latencyMs } = await requests.headers(
      'https://perfops.byte-test.com/500b-bench.jpg',
      { method: 'HEAD', signal },
    );
    const rawIp =
      response.headers.get('x-request-ip') || response.headers.get('x-response-cinfo');
    const ip = rawIp ? extractIpFromText(rawIp) : null;
    if (!ip) throw new Error('No byte-test IP header');
    return {
      ip,
      country: null,
      note: '字节 CDN 回显',
      latencyMs,
      source: 'perfops.byte-test.com',
    };
  };

  const tryQualcommTrace = async () => {
    const { response, latencyMs, text } = await requests.echo('https://www.qualcomm.cn/cdn-cgi/trace', signal);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parsed = parseCloudflareTrace(text);
    if (!parsed.ip) throw new Error('No qualcomm trace ip');
    return {
      ip: parsed.ip,
      country: normalizeCountryCode(parsed.loc),
      note: parsed.colo ? `国内边缘 ${parsed.colo}` : 'qualcomm.cn trace',
      latencyMs,
      source: 'www.qualcomm.cn/cdn-cgi/trace',
    };
  };

  const tryIpCn = async () => {
    const { response, latencyMs, text } = await requests.echo('https://my.ip.cn/', signal);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const ip = extractIpFromText(text);
    if (!ip) throw new Error('No my.ip.cn ip');
    return {
      ip,
      country: text.includes('中国') ? 'CN' : null,
      note: 'my.ip.cn',
      latencyMs,
      source: 'my.ip.cn',
    };
  };

  const tryIp138 = async () => {
    const host = `${new Date().getFullYear()}.ip138.com`;
    const { response, latencyMs, text } = await requests.echo(`https://${host}/`, signal);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const ip = extractIpFromText(text);
    if (!ip) throw new Error('No ip138 ip');
    return {
      ip,
      country: text.includes('中国') ? 'CN' : null,
      note: 'ip138 动态年份兜底',
      latencyMs,
      source: host,
    };
  };

  const winner = await firstInOrder(
    [
      () => Promise.any([tryIpip(), tryQualcommTrace(), tryNeteaseHead(), tryBytedanceHead()]),
      tryIpCn,
      tryIp138,
    ],
    signal,
    requests.overlapAfterMs,
  );
  if (winner) {
    return {
      id: 'china',
      label: '国内站出口',
      category: 'china',
      ip: winner.ip,
      country: winner.country,
      reachable: true,
      echoesIp: true,
      status: 'ok',
      latencyMs: winner.latencyMs,
      source: winner.source,
      note: winner.note,
    };
  }

  return {
    id: 'china',
    label: '国内站出口',
    category: 'china',
    ip: null,
    reachable: false,
    echoesIp: true,
    status: 'unknown',
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
    source: 'myip.ipip.net / 网易 / 字节 / qualcomm.cn',
    note: '国内出口源均超时或不可达',
  };
}

/**
 * GitHub 连通性辅助探测（AI 专页兼容）
 */
async function fetchGithubReachability(
  requests: EgressRequests,
  signal?: AbortSignal,
): Promise<EgressEndpointResult> {
  const startedAt = perfNow();
  try {
    const { latencyMs } = await requests.headers(
      'https://github.com/favicon.ico',
      {
        method: 'GET',
        mode: 'no-cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal,
      },
    );
    return {
      id: 'github',
      label: 'GitHub（连通性）',
      category: 'global',
      group: 'major_connectivity',
      ip: null,
      reachable: true,
      echoesIp: false,
      status: 'ok',
      latencyMs,
      source: 'github.com/favicon.ico (no-cors)',
      note: '仅测网络连通（不回显出口 IP）',
    };
  } catch {
    return {
      id: 'github',
      label: 'GitHub（连通性）',
      category: 'global',
      group: 'major_connectivity',
      ip: null,
      reachable: false,
      echoesIp: false,
      status: 'unknown',
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
      source: 'github.com/favicon.ico (no-cors)',
      note: '连接超时或未响应',
    };
  }
}

/**
 * 大平台静态资源连通性探测（方案 A：仅测资源请求完成与耗时，不回显出口 IP）
 */
async function fetchMajorConnectivityEndpoint(
  config: MajorConnectivityProbeConfig,
  requests: EgressRequests,
  signal?: AbortSignal,
): Promise<EgressEndpointResult> {
  const startedAt = perfNow();
  try {
    const { response, latencyMs } = await requests.headers(
      config.url,
      {
        method: 'GET',
        mode: config.mode,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal,
      },
    );

    if (config.mode === 'cors') {
      if (!response.ok) {
        return {
          id: config.id,
          label: config.label,
          category: 'global',
          group: config.group,
          ip: null,
          reachable: false,
          echoesIp: false,
          status: 'unknown',
          latencyMs,
          source: config.source,
          note: `HTTP ${response.status}`,
        };
      }
    } else if (response.type !== 'opaque' && response.status >= 400) {
      return {
        id: config.id,
        label: config.label,
        category: 'global',
        group: config.group,
        ip: null,
        reachable: false,
        echoesIp: false,
        status: 'unknown',
        latencyMs,
        source: config.source,
        note: `HTTP ${response.status}`,
      };
    }

    return {
      id: config.id,
      label: config.label,
      category: 'global',
      group: config.group,
      ip: null,
      reachable: true,
      echoesIp: false,
      status: 'ok',
      latencyMs,
      source: config.source,
      note: '静态资源请求完成（仅测连通，不回显出口 IP）',
    };
  } catch {
    return {
      id: config.id,
      label: config.label,
      category: 'global',
      group: config.group,
      ip: null,
      reachable: false,
      echoesIp: false,
      status: 'unknown',
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
      source: config.source,
      note: '连接超时或未响应',
    };
  }
}

/**
 * 纯函数：汇总所有出口探测节点，判断分流、双栈来源与跨区差异
 */
export function evaluateEgressEndpoints(
  endpoints: EgressEndpointResult[],
  options: { domesticDirectIpv6?: string | null; latencyMs?: number } = {},
): ProbeResult<EgressReport> {
  const isComparable = (e: EgressEndpointResult): boolean =>
    e.reachable && e.echoesIp !== false && Boolean(e.ip);

  const ipv4Ep = endpoints.find((e) => e.id === 'ipv4' && isComparable(e));
  const ipv6Ep = endpoints.find((e) => e.id === 'ipv6' && isComparable(e));
  const chinaEp = endpoints.find((e) => e.id === 'china' && isComparable(e));
  const chinaCfEp = endpoints.find((e) => e.id === 'china_cf' && isComparable(e));

  const comparableIpv4Endpoints = endpoints.filter(
    (e) => isComparable(e) && isValidIpv4(e.ip!),
  );
  const comparableIpv6Endpoints = endpoints.filter(
    (e) => isComparable(e) && isValidIpv6(e.ip!),
  );

  const reachableCount = endpoints.filter((e) => e.reachable).length;
  const connectivityOnlyCount = endpoints.filter(
    (e) => e.reachable && e.echoesIp === false,
  ).length;
  const comparableIpv4Count = comparableIpv4Endpoints.length;
  const comparableIpv6Count = comparableIpv6Endpoints.length;

  const ipv4 =
    (ipv4Ep?.ip && isValidIpv4(ipv4Ep.ip) ? ipv4Ep.ip : null) ??
    comparableIpv4Endpoints.find((e) => e.category !== 'china')?.ip ??
    null;

  const intlIpv6 = ipv6Ep?.ip && isValidIpv6(ipv6Ep.ip) ? ipv6Ep.ip : null;
  const domesticDirectIpv6 =
    options.domesticDirectIpv6 ??
    (chinaCfEp?.ip && isValidIpv6(chinaCfEp.ip) ? chinaCfEp.ip : null);
  const ipv6 = intlIpv6 ?? domesticDirectIpv6;
  const hasIpv6 = Boolean(ipv6);
  const chinaIp = chinaEp?.ip ?? null;

  const uniqueIpv4s = [...new Set(comparableIpv4Endpoints.map((e) => e.ip!))];
  const uniqueIpv6s = [...new Set(comparableIpv6Endpoints.map((e) => e.ip!))];
  const uniqueIps = [...uniqueIpv4s, ...uniqueIpv6s];

  const splitRoutingDetected = uniqueIpv4s.length >= 2 || uniqueIpv6s.length >= 2;

  const comparableAiEndpoints = endpoints.filter(
    (e) => e.category === 'ai' && isComparable(e),
  );
  const aiV4Set = new Set(comparableAiEndpoints.map((e) => e.ip!).filter(isValidIpv4));
  const aiV6Set = new Set(comparableAiEndpoints.map((e) => e.ip!).filter(isValidIpv6));
  const aiSplit = aiV4Set.size >= 2 || aiV6Set.size >= 2;

  const claudeEp = endpoints.find((e) => e.id === 'claude' && isComparable(e));
  const chatgptEp = endpoints.find((e) => e.id === 'chatgpt' && isComparable(e));
  const cfEp = endpoints.find((e) => e.id === 'cloudflare' && isComparable(e));
  const intlIpv4 =
    [claudeEp, chatgptEp, cfEp].find((e) => e?.ip && isValidIpv4(e.ip))?.ip ?? ipv4;
  const hasCnIntlSplit = Boolean(
    chinaIp && intlIpv4 && isValidIpv4(chinaIp) && chinaIp !== intlIpv4,
  );

  const hasDomesticIpv6Only = Boolean(!intlIpv6 && domesticDirectIpv6);
  const domesticV6Hint = domesticDirectIpv6 ? identifyIpv6ProviderHint(domesticDirectIpv6) : null;

  const comparableTotalCount = comparableIpv4Count + comparableIpv6Count;

  let status: ProbeStatus = 'ok';
  let conclusion = '已测站点观察到同一出口 IP';
  let summary = '';
  let suggestion: string | null = null;

  if (reachableCount === 0) {
    status = 'unknown';
    conclusion = '本次未测得各站点的出口 IP（探测全部超时）';
    summary = '浏览器端全部出口探测点超时或未响应，暂无法对比各站点看到的出口 IP。';
    suggestion = '请检查网络连接后点击「重新检测」。';
  } else if (comparableTotalCount === 0) {
    status = 'ok';
    conclusion = `已测通 ${reachableCount} 站（仅测连通，未读到可比对的出口 IP）`;
    summary = '本次仅完成网络连通性探测，未获取到可比对的出口 IP 回显。';
    suggestion = null;
  } else if (aiSplit) {
    status = 'risk';
    const aiDesc = comparableAiEndpoints
      .map((e) => `${e.label}: ${e.ip}${e.country ? ` (${e.country})` : ''}`)
      .join('，');
    conclusion = '不同 AI 平台看到了不同的出口 IP';
    summary = `存在出口分叉：${aiDesc}。不同 AI 网站回显的出口地址不一致，请以各平台独立回显结果为准。`;
    suggestion = '对照多站出口表确认目标 AI 平台实际看到的出口是否符合你的预期。';
  } else if (hasDomesticIpv6Only) {
    status = 'notice';
    const v6Label = domesticV6Hint ? `（${domesticV6Hint.provider}）` : '';
    const hasAiEndpoints = comparableAiEndpoints.length > 0;
    conclusion = hasCnIntlSplit
      ? `检测到国内外分流，且国内双栈站点测得 IPv6${v6Label}`
      : `国内双栈站点测得 IPv6${v6Label}（国际 IPv6 本次未测得）`;
    summary = `${hasAiEndpoints ? '国际/AI 站' : '国际站点'}看到 ${intlIpv4 ?? '未知'}，国内站看到 ${chinaIp ?? '未知'}；同时通过 www.cloudflare-cn.com 测得国内 IPv6${v6Label}（${domesticDirectIpv6}）。若海外目标站开启双栈，需留意浏览器是否意外使用该 IPv6 通道。`;
    suggestion = '如在意双栈归属一致性，可核对本机 IPv6 出口地区与 IPv4 是否一致。';
  } else if (hasCnIntlSplit) {
    status = 'ok';
    conclusion = '国内外站点按预期分流（国内与海外各自独立出口）';
    const hasAiEndpoints = comparableAiEndpoints.length > 0;
    const intlLabelList = (
      hasAiEndpoints
        ? comparableAiEndpoints
        : comparableIpv4Endpoints.filter((e) => e.category === 'global').slice(0, 3)
    )
      .map((e) => e.label)
      .join(' / ');
    summary = `国内站看到 ${chinaIp}，${hasAiEndpoints ? '海外与 AI 站' : '海外站点'}（${intlLabelList || 'Cloudflare'}）统一看到 ${intlIpv4}。`;
    suggestion = null;
  } else if (splitRoutingDetected) {
    status = 'notice';
    const hasAiEndpoints = comparableAiEndpoints.length > 0;
    conclusion = `不同站点观察到 ${uniqueIps.length} 个不同出口 IP`;
    summary = `部分目标站看到了不同出口 IP（${uniqueIps.join('、')}），可在多站出口对照表中查看各自归属。`;
    suggestion = hasAiEndpoints
      ? '核对多站出口表中的海外与 AI 站回显，确认是否符合预期。'
      : '核对多站出口表中的各分类站点回显，确认是否符合预期。';
  } else {
    status = 'ok';
    const sameFamilyLabel =
      comparableIpv4Count > 0 && comparableIpv6Count > 0
        ? `IPv4 ${uniqueIpv4s[0]} / IPv6 ${uniqueIpv6s[0]}`
        : (uniqueIps[0] ?? '');
    conclusion = `可达 ${reachableCount} 站（可比对 ${comparableTotalCount} 站），同族出口一致 ${sameFamilyLabel}`.trim();
    summary = `所有可比对回显的站点均按同族一致出口（${sameFamilyLabel || '同一出口'}），未观察到多出口差异。`;
    suggestion = null;
  }

  const evidenceParts = endpoints
    .filter((e) => isComparable(e))
    .map((e) => `${e.label}→${e.ip}${e.country ? `(${e.country})` : ''}`);

  const report: EgressReport = {
    ipv4,
    ipv6,
    hasIpv6,
    chinaIp,
    endpoints,
    splitRoutingDetected,
    uniqueIps,
    summary,
    reachableCount,
    comparableIpv4Count,
    comparableIpv6Count,
    connectivityOnlyCount,
  };

  return {
    id: 'egress',
    name: '双栈出口与多站分流',
    status,
    conclusion,
    evidence: evidenceParts.length > 0 ? evidenceParts.join('；') : summary,
    suggestion,
    source: '双栈域名 + Cloudflare Trace + 多站 CORS + 国内多源并发探测',
    latencyMs: options.latencyMs ?? 0,
    data: report,
    updatedAt: nowIso(),
  };
}

/**
 * 并发执行双栈域名出口、全品类（或 AI 专页）分流与国内出口探测；
 * 限制并发数并在每个站点完成后流式回调 `onProgress`，避免最慢站点拖垮首屏。
 */
export async function runEgressProbe(
  options: EgressProbeOptions = {},
): Promise<EgressProbeBundle> {
  const startedAt = perfNow();
  const timeoutMs = options.timeoutMs ?? 4500;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const signal = options.signal;
  const profile = options.egressProfile ?? 'ai';
  const mobile =
    profile === 'home' &&
    !options.stackOnly &&
    options.concurrency == null &&
    shouldUseMobileEgressQueue();
  const concurrency = mobile ? MOBILE_EGRESS_SLOTS : Math.max(1, options.concurrency ?? 6);
  const requestsFor = createEgressRequestPool(fetchImpl, timeoutMs, mobile);
  const sharedRequests = requestsFor();
  const traceConfigs = profile === 'home' ? HOME_EGRESS_PROBES : AI_EGRESS_PROBES;

  let ipv4Res: EgressEndpointResult | null = null;
  let ipv6Res: EgressEndpointResult | null = null;
  let chinaRes: EgressEndpointResult | null = null;
  let chinaCfV6Res: {
    endpoint: EgressEndpointResult;
    trace: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
  } | null = null;
  const cfTraceResults = new Array<{
    endpoint: EgressEndpointResult;
    trace: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
  } | null>(traceConfigs.length).fill(null);
  const jsonIpResults = new Array<EgressEndpointResult | null>(VERIFIED_JSON_IP_PROBES.length).fill(
    null,
  );
  const connectivityResults = new Array<EgressEndpointResult | null>(
    profile === 'home' ? HOME_MAJOR_CONNECTIVITY_PROBES.length : 1,
  ).fill(null);

  const buildOrderedSnapshot = (): {
    endpoints: EgressEndpointResult[];
    domesticDirectIpv6: string | null;
    chinaCfTrace: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
  } => {
    const endpoints: EgressEndpointResult[] = [];
    if (options.selfIp) {
      endpoints.push({
        id: 'self',
        label: '本站 (ipqc.cc)',
        category: 'self',
        group: 'core',
        ip: options.selfIp,
        country: normalizeCountryCode(options.selfCountry),
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 0,
        source: '/api/whoami',
        note: '本站服务器看到的出口 IP',
      });
    }
    if (ipv4Res) endpoints.push({ ...ipv4Res, group: ipv4Res.group ?? 'core' });
    if (ipv6Res) endpoints.push({ ...ipv6Res, group: ipv6Res.group ?? 'core' });
    for (const res of cfTraceResults) {
      if (res) endpoints.push(res.endpoint);
    }
    for (const res of jsonIpResults) {
      if (res) endpoints.push(res);
    }
    for (const res of connectivityResults) {
      if (res) endpoints.push(res);
    }
    if (chinaRes) endpoints.push({ ...chinaRes, group: chinaRes.group ?? 'china' });

    const domesticDirectIpv6 =
      chinaCfV6Res?.endpoint.ip && isValidIpv6(chinaCfV6Res.endpoint.ip)
        ? chinaCfV6Res.endpoint.ip
        : null;
    if (chinaCfV6Res && domesticDirectIpv6) {
      const hint = identifyIpv6ProviderHint(domesticDirectIpv6);
      const resolvedCountry =
        normalizeCountryCode(chinaCfV6Res.endpoint.country) ?? hint?.countryCode ?? null;
      endpoints.push({
        ...chinaCfV6Res.endpoint,
        group: 'china',
        label: '国内双栈 IPv6',
        country: resolvedCountry,
        status: 'ok',
        echoesIp: true,
        note: hint
          ? `由 cloudflare-cn.com 测得（${hint.provider}）`
          : '由 cloudflare-cn.com 测得的双栈 IPv6',
      });
    }

    return {
      endpoints,
      domesticDirectIpv6,
      chinaCfTrace: chinaCfV6Res?.trace ?? null,
    };
  };

  type Task = (requests: EgressRequests) => Promise<EgressEndpointResult>;
  const stackTasks: Task[] = [
    async (requests) => {
      ipv4Res = await runProbeGroup(signal, (s) => fetchIpv4Domain(requests, s));
      return ipv4Res;
    },
    async (requests) => {
      ipv6Res = await runProbeGroup(signal, (s) => fetchIpv6Domain(requests, s));
      return ipv6Res;
    },
    async (requests) => {
      chinaRes = await runProbeGroup(signal, (s) => fetchChinaExit(requests, s));
      return chinaRes;
    },
    async (requests) => {
      chinaCfV6Res = await fetchCfTraceEndpoint(
        {
          id: 'china_cf',
          label: '国内双栈站点',
          category: 'china',
          group: 'china',
          url: 'https://www.cloudflare-cn.com/cdn-cgi/trace',
          source: 'www.cloudflare-cn.com/cdn-cgi/trace',
        },
        requests,
        signal,
      );
      return chinaCfV6Res.endpoint;
    },
  ];
  const tasks: Task[] = options.stackOnly ? stackTasks : [
    ...stackTasks,
    ...VERIFIED_JSON_IP_PROBES.map((cfg, idx): Task => async (requests) => {
      const result = await fetchJsonIpEndpoint(cfg, requests, signal);
      jsonIpResults[idx] = result;
      return result;
    }),
    ...traceConfigs.map((cfg, idx): Task => async (requests) => {
      const result = await fetchCfTraceEndpoint(cfg, requests, signal);
      cfTraceResults[idx] = result;
      return result.endpoint;
    }),
    ...(profile === 'home'
      ? HOME_MAJOR_CONNECTIVITY_PROBES.map((cfg, idx): Task => async (requests) => {
          const result = await fetchMajorConnectivityEndpoint(cfg, requests, signal);
          connectivityResults[idx] = result;
          return result;
        })
      : [
          async (requests: EgressRequests) => {
            const result = await fetchGithubReachability(requests, signal);
            connectivityResults[0] = result;
            return result;
          },
        ]),
  ];

  let nextIdx = 0;
  let completedCount = 0;
  const totalTasks = tasks.length;
  // 预先等概率选择一个任务作基线。最后结束的任务另记，不以耗时筛选基线。
  const measure = options.measureTasks && profile === 'home' && !options.stackOnly && options.concurrency == null;
  const sampleIndex = measure ? Math.floor(Math.random() * totalTasks) : -1;
  let sample: EgressTaskTiming | undefined;
  let last: EgressTaskTiming | undefined;
  let previousEnd = startedAt;
  let gapMs = 0;

  const runWorker = async () => {
    while (nextIdx < totalTasks && !signal?.aborted) {
      const idx = nextIdx++;
      try {
        const clock: EgressTaskClock | undefined = measure ? { timeouts: 0 } : undefined;
        const endpoint = await tasks[idx](clock ? requestsFor(clock) : sharedRequests);
        if (clock?.dispatchedAt !== undefined && !signal?.aborted) {
          const end = perfNow();
          last = {
            id: endpoint.id,
            queueMs: clock.dispatchedAt - startedAt,
            elapsedMs: end - clock.dispatchedAt,
            timeouts: clock.timeouts,
            reachable: endpoint.reachable,
          };
          if (idx === sampleIndex) sample = last;
          gapMs = end - previousEnd;
          previousEnd = end;
        }
      } finally {
        completedCount += 1;
        if (options.onProgress && !signal?.aborted && completedCount < totalTasks) {
          const snap = buildOrderedSnapshot();
          const partialProbe = evaluateEgressEndpoints(snap.endpoints, {
            domesticDirectIpv6: snap.domesticDirectIpv6,
            latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
          });
          options.onProgress({
            ...partialProbe,
            status: 'running',
          });
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, totalTasks) }, () => runWorker()),
  );

  const traceById = new Map(
    cfTraceResults
      .filter((res): res is NonNullable<typeof res> => res !== null)
      .map((res) => [res.endpoint.id, res]),
  );

  const finalSnap = buildOrderedSnapshot();
  const probe = evaluateEgressEndpoints(finalSnap.endpoints, {
    domesticDirectIpv6: finalSnap.domesticDirectIpv6,
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
  });

  return {
    probe,
    ...(!signal?.aborted && sample && last ? { timing: { sample, last, pooled: mobile, gapMs } } : {}),
    traces: {
      claude: traceById.get('claude')?.trace ?? null,
      chatgpt: traceById.get('chatgpt')?.trace ?? null,
      cloudflare: traceById.get('cloudflare')?.trace ?? null,
      chinaCf: finalSnap.chinaCfTrace,
    },
    domesticDirectIpv6: finalSnap.domesticDirectIpv6,
  };
}
