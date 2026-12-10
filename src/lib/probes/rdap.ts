/**
 * 访客浏览器按需直连五大 RIR（ARIN / RIPE / APNIC / LACNIC + 巴西 Registro.br / AFRINIC）RDAP 查询模块
 *
 * 严格遵循方案 2.2 与 3.1 技术红线：
 * 1. 基于 IANA CC0 RDAP Bootstrap（rdap-bootstrap.ts）最长前缀匹配，自动排除私网/保留地址；
 * 2. 支持 LACNIC 307 跳转至 rdap.registro.br，不截断 100KB 级响应体（LACNIC 大段含大量 reverseDelegations）；
 * 3. 默认超时 3000ms（可由调用方按需覆盖），支持 AbortSignal 随时取消（切换 IP 立即中止旧请求）；
 * 4. 仅提取与清洗结构化派生字段：registry / handle / name / rawType / rdapStatus / range /
 *    directRegistrant（仅顶层 entities 中 role 含 registrant 且 vCard kind === 'org'）/
 *    curatedMatch / keywordTags / rwhoisHint / officialUrl；
 *    绝不保留或展示任何个人实体、联系人、电话、地址、完整 vCard、备注原文、原始 notices 或原始 JSON；
 * 5. 四不铁律：不写 localStorage、不缓存（cache: 'no-store'）、不进埋点、不进导出卡。
 */

import {
  buildOfficialRegistryUrl,
  buildRdapIpQueryUrl,
  RDAP_REGISTRY_BASE_URLS,
  resolveRdapRegistry,
  type RdapRegistry,
} from '@/lib/datasets/rdap-bootstrap';
import { isIpInRange, parseIp } from '@/lib/datasets/ip-utils';
import {
  extractRdapKeywordBreakdown,
  matchCuratedRegistryOrg,
} from '@/lib/residential/curated-lists';
import type {
  KnownRegistryId,
  RegistryDirectRegistrant,
  RegistryLookupResult,
} from '@/types/ipqc';
import { fetchWithTimeout, isValidIp } from './utils';

export const DEFAULT_RDAP_TIMEOUT_MS = 3000;

export interface RdapQueryOptions {
  /** 单次请求超时（默认 3000ms） */
  timeoutMs?: number;
  /** 可注入 fetch 实现便于单测 */
  fetchImpl?: typeof fetch;
  /** 外部中止信号（切换目标 IP 时立即取消旧查询） */
  signal?: AbortSignal;
}

const EMPTY_KEYWORD_TAGS = () => ({
  hosting: [] as string[],
  access: [] as string[],
  static: [] as string[],
});

const REGISTRY_SOURCE_LABEL: Record<KnownRegistryId, string> = {
  arin: 'ARIN RDAP',
  ripe: 'RIPE RDAP',
  apnic: 'APNIC RDAP',
  lacnic: 'LACNIC RDAP',
  afrinic: 'AFRINIC RDAP',
  registro_br: 'Registro.br RDAP',
};

const RWHOIS_PATTERN = /\brwhois\b|rwhois:\/\//i;

function makeUnavailableResult(
  registry: RegistryLookupResult['registry'],
  officialUrl: string,
  reason: string,
  status: 'unavailable' | 'unsupported' = 'unavailable',
): RegistryLookupResult {
  return {
    registry,
    status,
    handle: null,
    name: null,
    rawType: null,
    rdapStatus: [],
    range: null,
    directRegistrant: null,
    curatedMatch: null,
    keywordTags: EMPTY_KEYWORD_TAGS(),
    rwhoisHint: false,
    officialUrl,
    reason,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function detectEffectiveRegistry(
  initialRegistry: RdapRegistry,
  responseUrl: string | null | undefined,
  payload: Record<string, unknown>,
): KnownRegistryId {
  if (responseUrl) {
    try {
      const host = new URL(responseUrl).hostname.toLowerCase();
      if (host === 'rdap.registro.br' || host.endsWith('.registro.br')) {
        return 'registro_br';
      }
    } catch {
      if (responseUrl.toLowerCase().includes('registro.br')) {
        return 'registro_br';
      }
    }
  }

  const port43 = normalizeNonEmptyString(payload.port43);
  if (port43 && port43.toLowerCase().includes('registro.br')) {
    return 'registro_br';
  }

  if ('nicbr_autnum' in payload) {
    return 'registro_br';
  }

  if (Array.isArray(payload.links)) {
    for (const link of payload.links) {
      if (!isRecord(link)) continue;
      const href = normalizeNonEmptyString(link.href);
      if (href && href.toLowerCase().includes('rdap.registro.br')) {
        return 'registro_br';
      }
    }
  }

  return initialRegistry;
}

function extractVcardTextProp(
  props: unknown[],
  targetName: string,
): string | null {
  for (const row of props) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const propName = typeof row[0] === 'string' ? row[0].trim().toLowerCase() : '';
    if (propName !== targetName) continue;
    const rawVal = row[3];
    if (typeof rawVal === 'string') {
      const trimmed = rawVal.trim();
      if (trimmed) return trimmed;
    } else if (Array.isArray(rawVal)) {
      for (const item of rawVal) {
        if (typeof item === 'string' && item.trim()) {
          return item.trim();
        }
      }
    }
  }
  return null;
}

/**
 * 严格仅从顶层 entities 提取 role 含 'registrant' 且 vCard kind === 'org' 的组织实体，
 * 绝不提取个人实体（kind === 'individual'）、联系人、邮箱、电话或地址。
 */
function extractDirectRegistrant(
  payload: Record<string, unknown>,
  registry: KnownRegistryId,
): RegistryDirectRegistrant | null {
  if (!Array.isArray(payload.entities)) return null;

  for (const entity of payload.entities) {
    if (!isRecord(entity)) continue;
    const roles = Array.isArray(entity.roles)
      ? entity.roles
          .filter((r): r is string => typeof r === 'string')
          .map((r) => r.trim().toLowerCase())
      : [];
    if (!roles.includes('registrant')) continue;

    if (!Array.isArray(entity.vcardArray) || entity.vcardArray.length < 2) continue;
    const props = entity.vcardArray[1];
    if (!Array.isArray(props)) continue;

    const kind = extractVcardTextProp(props, 'kind')?.toLowerCase() ?? null;
    if (kind !== 'org') continue;

    const orgName =
      extractVcardTextProp(props, 'fn') ?? extractVcardTextProp(props, 'org');
    if (!orgName) continue;

    const handle = normalizeNonEmptyString(entity.handle) ?? '';
    return {
      name: orgName,
      handle,
      source: REGISTRY_SOURCE_LABEL[registry],
    };
  }

  return null;
}

function collectRemarkTextsTransiently(payload: Record<string, unknown>): string[] {
  const texts: string[] = [];
  if (!Array.isArray(payload.remarks)) return texts;

  for (const remark of payload.remarks) {
    if (!isRecord(remark)) continue;
    const title = normalizeNonEmptyString(remark.title);
    if (title) texts.push(title);
    if (Array.isArray(remark.description)) {
      for (const line of remark.description) {
        const s = normalizeNonEmptyString(line);
        if (s) texts.push(s);
      }
    }
  }
  return texts;
}

function detectRwhoisHint(
  payload: Record<string, unknown>,
  remarkTexts: readonly string[],
): boolean {
  const port43 = normalizeNonEmptyString(payload.port43);
  if (port43 && RWHOIS_PATTERN.test(port43)) {
    return true;
  }

  for (const text of remarkTexts) {
    if (RWHOIS_PATTERN.test(text)) return true;
  }

  const checkLinks = (links: unknown) => {
    if (!Array.isArray(links)) return false;
    for (const link of links) {
      if (!isRecord(link)) continue;
      const href = normalizeNonEmptyString(link.href);
      const rel = normalizeNonEmptyString(link.rel);
      const type = normalizeNonEmptyString(link.type);
      if (
        (href && RWHOIS_PATTERN.test(href)) ||
        (rel && RWHOIS_PATTERN.test(rel)) ||
        (type && RWHOIS_PATTERN.test(type))
      ) {
        return true;
      }
    }
    return false;
  };

  if (checkLinks(payload.links)) return true;

  if (Array.isArray(payload.entities)) {
    for (const entity of payload.entities) {
      if (isRecord(entity) && checkLinks(entity.links)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * 纯解析函数：从原始 RDAP JSON 对象严格清洗并派生 RegistryLookupResult，
 * 不保留任何 remarks 原文、个人实体、vCard 联系方式、notices 或原始 JSON。
 */
export function sanitizeRdapPayload(
  payload: unknown,
  context: {
    ip: string;
    initialRegistry: RdapRegistry;
    responseUrl?: string | null;
  },
): RegistryLookupResult {
  if (!isRecord(payload)) {
    return makeUnavailableResult(
      context.initialRegistry,
      buildOfficialRegistryUrl(context.initialRegistry, context.ip),
      '注册局返回格式异常',
    );
  }

  const registry = detectEffectiveRegistry(
    context.initialRegistry,
    context.responseUrl,
    payload,
  );
  const officialUrl = buildOfficialRegistryUrl(registry, context.ip);

  const handle = normalizeNonEmptyString(payload.handle);
  const name = normalizeNonEmptyString(payload.name);
  const rawType = normalizeNonEmptyString(payload.type);
  const rdapStatus = Array.isArray(payload.status)
    ? payload.status
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const startAddress = normalizeNonEmptyString(payload.startAddress);
  const endAddress = normalizeNonEmptyString(payload.endAddress);
  const range =
    startAddress && endAddress ? { start: startAddress, end: endAddress } : null;

  const directRegistrant = extractDirectRegistrant(payload, registry);
  const curatedMatch = directRegistrant
    ? matchCuratedRegistryOrg(directRegistrant.name)
    : null;

  // remarks 原文仅在函数作用域内瞬时提取关键词与 rwhois 线索，绝不保留或返回原文
  const remarkTexts = collectRemarkTextsTransiently(payload);
  const keywordBreakdown = extractRdapKeywordBreakdown(name, remarkTexts);
  const rwhoisHint = detectRwhoisHint(payload, remarkTexts);

  return {
    registry,
    status: 'ok',
    handle,
    name,
    rawType,
    rdapStatus,
    range,
    directRegistrant,
    curatedMatch,
    keywordTags: keywordBreakdown.keywordTags,
    nameHostingKeywords: keywordBreakdown.nameHostingKeywords,
    sanitizerVersion: keywordBreakdown.sanitizerVersion,
    rwhoisHint,
    officialUrl,
  };
}

const FALLBACK_RIR_ORDER: readonly RdapRegistry[] = ['arin', 'ripe', 'apnic', 'lacnic'];

async function fetchSingleBrowserRdap(
  registry: RdapRegistry,
  ip: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<
  | { kind: 'ok'; result: RegistryLookupResult }
  | { kind: 'http_404' }
  | { kind: 'http_429' }
  | { kind: 'http_err'; status: number }
> {
  const baseUrls = RDAP_REGISTRY_BASE_URLS[registry];
  const queryUrl = buildRdapIpQueryUrl(baseUrls[0], ip);
  const { response } = await fetchWithTimeout(
    queryUrl,
    {
      method: 'GET',
      headers: {
        Accept: 'application/rdap+json, application/json',
      },
      cache: 'no-store',
      redirect: 'follow',
      timeoutMs,
      signal,
    },
    fetchImpl,
  );

  if (response.status === 404) return { kind: 'http_404' };
  if (response.status === 429) return { kind: 'http_429' };
  if (!response.ok) return { kind: 'http_err', status: response.status };

  // 不做 64KB 等小容量截断（LACNIC 大段 JSON 可达 ~93KB）
  const text = await response.text();
  const parsed: unknown = JSON.parse(text);
  return {
    kind: 'ok',
    result: sanitizeRdapPayload(parsed, {
      ip,
      initialRegistry: registry,
      responseUrl: response.url || queryUrl,
    }),
  };
}

/**
 * 浏览器端按需直连对应 RIR RDAP 查询单个公网 IP 的网段登记信息（无缓存、不写 localStorage）。
 */
export async function queryBrowserRdap(
  rawIp: string,
  options: RdapQueryOptions = {},
): Promise<RegistryLookupResult> {
  const ip = typeof rawIp === 'string' ? rawIp.trim() : '';
  if (!ip || !isValidIp(ip)) {
    return makeUnavailableResult('unknown', '', 'IP 地址格式无效，无法定位注册局', 'unsupported');
  }

  const resolution = resolveRdapRegistry(ip);
  if (!resolution || resolution.rdapBaseUrls.length === 0) {
    return makeUnavailableResult(
      'unknown',
      '',
      '私网、回环或保留地址段不适用注册局 RDAP 查询',
      'unsupported',
    );
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_RDAP_TIMEOUT_MS;
  const deadlineMs = Date.now() + Math.max(100, timeoutMs);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const signal = options.signal;

  if (signal?.aborted) {
    return makeUnavailableResult(
      resolution.registry,
      resolution.officialUrl,
      '注册局查询已取消',
    );
  }

  try {
    const initRem = Math.max(100, deadlineMs - Date.now());
    const primaryBudget =
      resolution.registry === 'afrinic' && initRem > 2200
        ? Math.min(initRem, 1500)
        : initRem;
    let primary:
      | Awaited<ReturnType<typeof fetchSingleBrowserRdap>>
      | { kind: 'network_err' };
    try {
      primary = await fetchSingleBrowserRdap(
        resolution.registry,
        ip,
        primaryBudget,
        fetchImpl,
        signal,
      );
    } catch (primaryErr) {
      if (signal?.aborted) throw primaryErr;
      primary = { kind: 'network_err' };
    }

    if (primary.kind === 'ok') return primary.result;
    if (primary.kind === 'http_429') {
      return makeUnavailableResult(
        resolution.registry,
        resolution.officialUrl,
        '注册局暂时限速（HTTP 429），可稍后再试或点击官方链接查询',
      );
    }

    if (
      (primary.kind === 'http_404' ||
        primary.kind === 'http_err' ||
        primary.kind === 'network_err') &&
      deadlineMs - Date.now() > 600 &&
      !signal?.aborted
    ) {
      const parsedIpObj = parseIp(ip);
      const candidates = FALLBACK_RIR_ORDER.filter((r) => r !== resolution.registry);
      for (const candidate of candidates) {
        const rem = deadlineMs - Date.now();
        if (rem <= 500 || signal?.aborted) break;
        try {
          const fb = await fetchSingleBrowserRdap(candidate, ip, rem, fetchImpl, signal);
          if (
            fb.kind === 'ok' &&
            fb.result.status === 'ok' &&
            fb.result.range?.start &&
            fb.result.range?.end &&
            parsedIpObj &&
            isIpInRange(parsedIpObj, fb.result.range.start, fb.result.range.end)
          ) {
            return fb.result;
          }
        } catch {
          // try next candidate RIR if budget allows
        }
      }
    }

    return makeUnavailableResult(
      resolution.registry,
      resolution.officialUrl,
      primary.kind === 'http_404'
        ? '注册局暂时查不到（HTTP 404）'
        : primary.kind === 'http_err'
          ? `注册局暂时查不到（HTTP ${primary.status}）`
          : '注册局暂时不可达（网络或超时）',
    );
  } catch (err) {
    if (signal?.aborted) {
      return makeUnavailableResult(
        resolution.registry,
        resolution.officialUrl,
        '注册局查询已取消',
      );
    }
    const isAbortOrTimeout =
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError');
    return makeUnavailableResult(
      resolution.registry,
      resolution.officialUrl,
      isAbortOrTimeout
        ? '注册局响应超时（可点击下方官方链接直接查看）'
        : '注册局暂时查不到（浏览器跨域受限或网络不可达）',
    );
  }
}
