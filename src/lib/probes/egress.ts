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
  EgressEndpointResult,
  EgressReport,
  ProbeResult,
  ProbeStatus,
} from '@/types/ipqc';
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
  /** 单项异步探测超时，默认 4500ms（4000–5000ms 区间，照顾代理 RTT） */
  timeoutMs?: number;
  /** 后端 /api/whoami 观测到的访问本站出口 IP（可选，用于汇总对比） */
  selfIp?: string | null;
  selfCountry?: string | null;
  /** 可注入 fetch 实现便于单元测试 */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface EgressProbeBundle {
  probe: ProbeResult<EgressReport>;
  /** 透传给 ai-platforms.ts 复用，避免重复请求同一 trace 端点 */
  traces: {
    claude: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
    chatgpt: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
    cloudflare: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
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
    const v6Country = normalizeCountryCode(domesticEp.country) ?? hint?.countryCode ?? 'CN';
    const hasConflict = Boolean(v4Country && v4Country !== v6Country);
    const providerLabel = hint ? `${countryCodeToZh(v6Country)} · ${hint.provider}` : countryCodeToZh(v6Country);

    return {
      ip: domesticEp.ip,
      source: domesticEp.source,
      scope: 'domestic_only',
      countryCode: v6Country,
      providerHint: hint?.provider ?? null,
      hasCrossRegionConflict: hasConflict,
      statusLabel: hasConflict ? '国内直连 IPv6' : '测得国内 IPv6',
      summary: hasConflict
        ? `国际 IPv6 探测未测得地址，但通过国内双栈站点（${domesticEp.source}）测得 IPv6（${providerLabel}），与当前${countryCodeToZh(v4Country)} IPv4 出口跨区。若访问支持 IPv6 的双栈网站，需留意是否走到了直连 IPv6。`
        : `国际 IPv6 未测得地址，但国内双栈站点（${domesticEp.source}）测得 IPv6（${providerLabel}）。`,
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

async function fetchIpv4Domain(
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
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
  for (const candidate of candidates) {
    try {
      const { response, latencyMs } = await fetchWithTimeout(
        candidate.url,
        { method: 'GET', timeoutMs, signal },
        fetchImpl,
      );
      if (!response.ok) continue;
      const body = await response.text();
      const ip = candidate.parse(body);
      if (ip && isValidIpv4(ip)) {
        return {
          id: 'ipv4',
          label: '国际 IPv4 出口',
          category: 'ipv4',
          ip,
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs,
          source: candidate.name,
          note: '纯 A 记录域名回显',
        };
      }
    } catch {
      // 自动尝试下一个 IPv4 域名源
    }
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
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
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
    const { response, latencyMs } = await fetchWithTimeout(
      candidate.url,
      { method: 'GET', timeoutMs, signal },
      fetchImpl,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.text();
    const ip = candidate.parse(body);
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
    url: string;
    source: string;
  },
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<{
  endpoint: EgressEndpointResult;
  trace: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
}> {
  const startedAt = perfNow();
  try {
    const { response, latencyMs } = await fetchWithTimeout(
      config.url,
      { method: 'GET', timeoutMs, signal },
      fetchImpl,
    );
    if (!response.ok) {
      return {
        endpoint: {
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
        },
        trace: null,
      };
    }
    const text = await response.text();
    const parsed = parseCloudflareTrace(text);
    return {
      endpoint: {
        id: config.id,
        label: config.label,
        category: config.category,
        ip: parsed.ip,
        country: parsed.loc,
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

interface VerifiedCfTraceProbeConfig {
  id: string;
  label: string;
  category: EgressEndpointResult['category'];
  url: string;
  source: string;
}

interface VerifiedJsonIpProbeConfig {
  id: string;
  label: string;
  category: EgressEndpointResult['category'];
  url: string;
  source: string;
  note?: string;
}

const VERIFIED_CF_TRACE_PROBES: VerifiedCfTraceProbeConfig[] = [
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
    url: 'https://www.cloudflare.com/cdn-cgi/trace',
    source: 'www.cloudflare.com/cdn-cgi/trace',
  },
  {
    id: 'gitlab',
    label: 'GitLab',
    category: 'global',
    url: 'https://gitlab.com/cdn-cgi/trace',
    source: 'gitlab.com/cdn-cgi/trace',
  },
  {
    id: 'npm',
    label: 'npm Registry',
    category: 'global',
    url: 'https://registry.npmjs.org/cdn-cgi/trace',
    source: 'registry.npmjs.org/cdn-cgi/trace',
  },
  {
    id: 'x',
    label: 'X (Twitter)',
    category: 'global',
    url: 'https://x.com/cdn-cgi/trace',
    source: 'x.com/cdn-cgi/trace',
  },
  {
    id: 'stackoverflow',
    label: 'Stack Overflow',
    category: 'global',
    url: 'https://stackoverflow.com/cdn-cgi/trace',
    source: 'stackoverflow.com/cdn-cgi/trace',
  },
  {
    id: 'notion',
    label: 'Notion',
    category: 'global',
    url: 'https://www.notion.so/cdn-cgi/trace',
    source: 'www.notion.so/cdn-cgi/trace',
  },
];

const VERIFIED_JSON_IP_PROBES: VerifiedJsonIpProbeConfig[] = [
  {
    id: 'ipify_dual',
    label: 'ipify 双栈',
    category: 'global',
    url: 'https://api64.ipify.org?format=json',
    source: 'api64.ipify.org',
    note: 'A/AAAA 双栈回显',
  },
  {
    id: 'geojs',
    label: 'GeoJS',
    category: 'global',
    url: 'https://get.geojs.io/v1/ip.json',
    source: 'get.geojs.io/v1/ip.json',
    note: '独立 JSON 回显',
  },
];

async function fetchJsonIpEndpoint(
  config: VerifiedJsonIpProbeConfig,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<EgressEndpointResult> {
  const startedAt = perfNow();
  try {
    const { response, latencyMs } = await fetchWithTimeout(
      config.url,
      { method: 'GET', timeoutMs, signal },
      fetchImpl,
    );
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

    const text = await response.text();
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
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<EgressEndpointResult> {
  const startedAt = perfNow();

  const tryIpip = async () => {
    const { response, latencyMs } = await fetchWithTimeout(
      'https://myip.ipip.net/json',
      { method: 'GET', timeoutMs, signal },
      fetchImpl,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as {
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
    const { response, latencyMs } = await fetchWithTimeout(
      'https://necaptcha.nosdn.127.net/ab7f4275c1744aa28e0a8f3a1c58c532.png',
      { method: 'HEAD', timeoutMs, signal },
      fetchImpl,
    );
    const rawIp = response.headers.get('cdn-user-ip');
    const ip = rawIp ? extractIpFromText(rawIp) : null;
    if (!ip) throw new Error('No cdn-user-ip header');
    return {
      ip,
      country: 'CN',
      note: '网易 CDN 回显',
      latencyMs,
      source: 'necaptcha.nosdn.127.net',
    };
  };

  const tryBytedanceHead = async () => {
    const { response, latencyMs } = await fetchWithTimeout(
      'https://perfops.byte-test.com/500b-bench.jpg',
      { method: 'HEAD', timeoutMs, signal },
      fetchImpl,
    );
    const rawIp =
      response.headers.get('x-request-ip') || response.headers.get('x-response-cinfo');
    const ip = rawIp ? extractIpFromText(rawIp) : null;
    if (!ip) throw new Error('No byte-test IP header');
    return {
      ip,
      country: 'CN',
      note: '字节 CDN 回显',
      latencyMs,
      source: 'perfops.byte-test.com',
    };
  };

  const tryQualcommTrace = async () => {
    const { response, latencyMs } = await fetchWithTimeout(
      'https://www.qualcomm.cn/cdn-cgi/trace',
      { method: 'GET', timeoutMs, signal },
      fetchImpl,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parsed = parseCloudflareTrace(await response.text());
    if (!parsed.ip) throw new Error('No qualcomm trace ip');
    return {
      ip: parsed.ip,
      country: parsed.loc,
      note: parsed.colo ? `国内边缘 ${parsed.colo}` : 'qualcomm.cn trace',
      latencyMs,
      source: 'www.qualcomm.cn/cdn-cgi/trace',
    };
  };

  const tryIpCn = async () => {
    const { response, latencyMs } = await fetchWithTimeout(
      'https://my.ip.cn/',
      { method: 'GET', timeoutMs, signal },
      fetchImpl,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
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

  try {
    const winner = await Promise.any([
      tryIpip(),
      tryQualcommTrace(),
      tryNeteaseHead(),
      tryBytedanceHead(),
    ]);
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
  } catch {
    try {
      const backup = await tryIpCn();
      return {
        id: 'china',
        label: '国内站出口',
        category: 'china',
        ip: backup.ip,
        country: backup.country,
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: backup.latencyMs,
        source: backup.source,
        note: backup.note,
      };
    } catch {
      try {
        const year = new Date().getFullYear();
        const url = `https://${year}.ip138.com/`;
        const { response, latencyMs } = await fetchWithTimeout(
          url,
          { method: 'GET', timeoutMs, signal },
          fetchImpl,
        );
        if (response.ok) {
          const ip = extractIpFromText(await response.text());
          if (ip) {
            return {
              id: 'china',
              label: '国内站出口',
              category: 'china',
              ip,
              country: 'CN',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs,
              source: `${year}.ip138.com`,
              note: 'ip138 动态年份兜底',
            };
          }
        }
      } catch {
        // 全部国内出口均超时/不可达
      }
    }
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
 * GitHub 连通性辅助探测（GitHub 无公开 CORS IP 回显，仅测连通与响应耗时）
 */
async function fetchGithubReachability(
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<EgressEndpointResult> {
  const startedAt = perfNow();
  try {
    const { latencyMs } = await fetchWithTimeout(
      'https://github.com/favicon.ico',
      {
        method: 'GET',
        mode: 'no-cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        timeoutMs,
        signal,
      },
      fetchImpl,
    );
    return {
      id: 'github',
      label: 'GitHub（连通性）',
      category: 'global',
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
    conclusion = hasCnIntlSplit
      ? `检测到国内外分流，且国内双栈站点测得 IPv6${v6Label}`
      : `国内双栈站点测得 IPv6${v6Label}（国际 IPv6 本次未测得）`;
    summary = `国际/AI 站看到 ${intlIpv4 ?? '未知'}，国内站看到 ${chinaIp ?? '未知'}；同时通过 www.cloudflare-cn.com 测得国内 IPv6${v6Label}（${domesticDirectIpv6}）。若海外目标站开启双栈，需留意浏览器是否意外使用该 IPv6 通道。`;
    suggestion = '如在意双栈归属一致性，可核对本机 IPv6 出口地区与 IPv4 是否一致。';
  } else if (hasCnIntlSplit) {
    status = 'ok';
    conclusion = '国内外站点按预期分流（国内与海外各自独立出口）';
    summary = `国内站看到 ${chinaIp}，海外与 AI 站（${comparableAiEndpoints.map((e) => e.label).join(' / ') || 'Cloudflare'}）统一看到 ${intlIpv4}。`;
    suggestion = null;
  } else if (splitRoutingDetected) {
    status = 'notice';
    conclusion = `不同站点观察到 ${uniqueIps.length} 个不同出口 IP`;
    summary = `部分目标站看到了不同出口 IP（${uniqueIps.join('、')}），可在多站出口对照表中查看各自归属。`;
    suggestion = '核对多站出口表中的海外与 AI 站回显，确认是否符合预期。';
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
 * 并发执行双栈域名出口、18 站 CORS 实测与国内分流探测
 */
export async function runEgressProbe(
  options: EgressProbeOptions = {},
): Promise<EgressProbeBundle> {
  const startedAt = perfNow();
  const timeoutMs = options.timeoutMs ?? 4500;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const signal = options.signal;

  const [
    ipv4Res,
    ipv6Res,
    cfTraceResults,
    jsonIpResults,
    githubRes,
    chinaRes,
    chinaCfV6Res,
  ] = await Promise.all([
    fetchIpv4Domain(timeoutMs, fetchImpl, signal),
    fetchIpv6Domain(timeoutMs, fetchImpl, signal),
    Promise.all(
      VERIFIED_CF_TRACE_PROBES.map((cfg) =>
        fetchCfTraceEndpoint(cfg, timeoutMs, fetchImpl, signal),
      ),
    ),
    Promise.all(
      VERIFIED_JSON_IP_PROBES.map((cfg) =>
        fetchJsonIpEndpoint(cfg, timeoutMs, fetchImpl, signal),
      ),
    ),
    fetchGithubReachability(timeoutMs, fetchImpl, signal),
    fetchChinaExit(timeoutMs, fetchImpl, signal),
    fetchCfTraceEndpoint(
      {
        id: 'china_cf',
        label: '国内双栈站点',
        category: 'china',
        url: 'https://www.cloudflare-cn.com/cdn-cgi/trace',
        source: 'www.cloudflare-cn.com/cdn-cgi/trace',
      },
      timeoutMs,
      fetchImpl,
      signal,
    ),
  ]);

  const traceById = new Map(cfTraceResults.map((res) => [res.endpoint.id, res]));

  const endpoints: EgressEndpointResult[] = [];
  if (options.selfIp) {
    endpoints.push({
      id: 'self',
      label: '本站 (ipqc.cc)',
      category: 'self',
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

  endpoints.push(
    ipv4Res,
    ipv6Res,
    ...cfTraceResults.map((res) => res.endpoint),
    ...jsonIpResults,
    githubRes,
    chinaRes,
  );

  // 若 cloudflare-cn.com 探测到了 IPv6，明确保留其真实 source（www.cloudflare-cn.com/cdn-cgi/trace）与运营商提示
  const domesticDirectIpv6 =
    chinaCfV6Res.endpoint.ip && isValidIpv6(chinaCfV6Res.endpoint.ip)
      ? chinaCfV6Res.endpoint.ip
      : null;
  if (domesticDirectIpv6) {
    const hint = identifyIpv6ProviderHint(domesticDirectIpv6);
    endpoints.push({
      ...chinaCfV6Res.endpoint,
      label: '国内直连 IPv6',
      country: chinaCfV6Res.endpoint.country ?? hint?.countryCode ?? 'CN',
      status: 'ok',
      echoesIp: true,
      note: hint
        ? `由 cloudflare-cn.com 测得（${hint.provider}）`
        : '由 cloudflare-cn.com 测得的国内 IPv6',
    });
  }

  const probe = evaluateEgressEndpoints(endpoints, {
    domesticDirectIpv6,
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
  });

  return {
    probe,
    traces: {
      claude: traceById.get('claude')?.trace ?? null,
      chatgpt: traceById.get('chatgpt')?.trace ?? null,
      cloudflare: traceById.get('cloudflare')?.trace ?? null,
    },
    domesticDirectIpv6,
  };
}
