/**
 * Umami v3.5.1 浏览器 JS 报错与会话回放共享脱敏工具（纯函数，客户端 + 服务端双重执行）。
 *
 * Phase 2 隐私铁律（JS 报错通道彻底去原文、固定类别白名单化）：
 * - 客户端与服务端均绝不透传原始 error.message、原始 error.stack、原始 event.message、原始 event.filename 或任意自定义 tags；
 * - name 严格限定为闭集错误类别枚举（AllowedErrorName）；
 * - message 严格限定为闭集安全错误代码枚举（AllowedErrorCode），零原始异常文本；
 * - url 严格限定为受控静态路径枚举（resolveControlledErrorPath），/guides/* -> /guides/[slug]，其余 -> /other；
 * - stack 仅允许最多 5 行本站第一方静态分片坐标（/^\/_next\/static\/chunks\/[A-Za-z0-9._-]+\.js:\d+:\d+$/），无匹配则省略；
 * - tags 严格限定闭集键值白名单（page / source / category），丢弃全部其他键及非枚举值。
 */

export const MAX_ERROR_BODY_BYTES = 48 * 1024;
export const MAX_ERROR_NAME_LEN = 64;
export const MAX_ERROR_MESSAGE_LEN = 64;
export const MAX_ERROR_STACK_LEN = 1024;
export const MAX_ERROR_URL_LEN = 128;
export const MAX_ERROR_TAGS_COUNT = 3;
export const MAX_ERROR_TAG_KEY_LEN = 32;
export const MAX_ERROR_TAG_VAL_LEN = 64;
export const MAX_SAFE_STACK_LINES = 5;

export const ALLOWED_ERROR_NAMES = [
  'TypeError',
  'ReferenceError',
  'RangeError',
  'SyntaxError',
  'URIError',
  'ChunkLoadError',
  'NetworkError',
  'AbortError',
  'SecurityError',
  'QuotaExceededError',
  'UnhandledRejection',
  'ScriptError',
  'UnknownError',
] as const;

export type AllowedErrorName = (typeof ALLOWED_ERROR_NAMES)[number];

const ALLOWED_ERROR_NAME_SET = new Set<string>(ALLOWED_ERROR_NAMES);

export const ALLOWED_ERROR_CODES = [
  'chunk_load_failed',
  'hydration_mismatch',
  'network_fetch_failed',
  'script_runtime_error',
  'unhandled_promise_rejection',
  'storage_quota_exceeded',
  'abort_error',
  'third_party_script_error',
  'unknown_client_error',
] as const;

export type AllowedErrorCode = (typeof ALLOWED_ERROR_CODES)[number];

const ALLOWED_ERROR_CODE_SET = new Set<string>(ALLOWED_ERROR_CODES);

export const ALLOWED_ERROR_SOURCES = [
  'window_error',
  'unhandled_rejection',
  'manual',
] as const;

export type AllowedErrorSource = (typeof ALLOWED_ERROR_SOURCES)[number];

const ALLOWED_ERROR_SOURCE_SET = new Set<string>(ALLOWED_ERROR_SOURCES);

export const ALLOWED_ERROR_PAGES = [
  'home',
  'en_home',
  'en_claude',
  'tools',
  'compare',
  'benchmarks',
  'residential_ip_check',
  'native_ip_check',
  'ip_blacklist_check',
  'vps_ip_check',
  'tiktok_ip_check',
  'muse',
  'ip_outbound_test',
  'webrtc_leak_test',
  'dns_leak_test',
  'ipv6_test',
  'network_boost',
  'en_residential_ip_check',
  'en_ip_blacklist_check',
  'en_ip_fraud_score',
  'en_tiktok_ip_check',
  'en_ip_leak_test',
  'en_ipv6_test',
  'en_benchmarks',
  'claude',
  'chatgpt',
  'codex',
  'gemini',
  'cli',
  'card',
  'guide',
  'methodology',
  'changelog',
  'corrections',
  'about',
  'privacy',
  'terms',
  'other',
] as const;

export type AllowedErrorPage = (typeof ALLOWED_ERROR_PAGES)[number];

const ALLOWED_ERROR_PAGE_SET = new Set<string>(ALLOWED_ERROR_PAGES);

export const STATIC_CONTROLLED_ERROR_PATHS = [
  '/',
  '/en',
  '/en/claude',
  '/en/benchmarks',
  '/en/residential-ip-check',
  '/en/ip-blacklist-check',
  '/en/ip-fraud-score',
  '/en/tiktok-ip-check',
  '/en/ip-leak-test',
  '/en/ipv6-test',
  '/claude',
  '/chatgpt',
  '/codex',
  '/gemini',
  '/tools',
  '/compare',
  '/benchmarks',
  '/residential-ip-check',
  '/native-ip-check',
  '/ip-blacklist-check',
  '/vps-ip-check',
  '/tiktok-ip-check',
  '/muse',
  '/ip-outbound-test',
  '/webrtc-leak-test',
  '/dns-leak-test',
  '/ipv6-test',
  '/network-boost',
  '/cli',
  '/card',
  '/methodology',
  '/changelog',
  '/corrections',
  '/about',
  '/privacy',
  '/terms',
] as const;

export const CONTROLLED_ERROR_PATHS = [
  ...STATIC_CONTROLLED_ERROR_PATHS,
  '/guides/[slug]',
  '/other',
] as const;

export type ControlledErrorPath = (typeof CONTROLLED_ERROR_PATHS)[number];

const STATIC_CONTROLLED_ERROR_PATH_SET = new Set<string>(STATIC_CONTROLLED_ERROR_PATHS);

const PATH_TO_ERROR_PAGE: Record<ControlledErrorPath, AllowedErrorPage> = {
  '/': 'home',
  '/en': 'en_home',
  '/en/claude': 'en_claude',
  '/en/benchmarks': 'en_benchmarks',
  '/en/residential-ip-check': 'en_residential_ip_check',
  '/en/ip-blacklist-check': 'en_ip_blacklist_check',
  '/en/ip-fraud-score': 'en_ip_fraud_score',
  '/en/tiktok-ip-check': 'en_tiktok_ip_check',
  '/en/ip-leak-test': 'en_ip_leak_test',
  '/en/ipv6-test': 'en_ipv6_test',
  '/claude': 'claude',
  '/chatgpt': 'chatgpt',
  '/codex': 'codex',
  '/gemini': 'gemini',
  '/tools': 'tools',
  '/compare': 'compare',
  '/benchmarks': 'benchmarks',
  '/residential-ip-check': 'residential_ip_check',
  '/native-ip-check': 'native_ip_check',
  '/ip-blacklist-check': 'ip_blacklist_check',
  '/vps-ip-check': 'vps_ip_check',
  '/tiktok-ip-check': 'tiktok_ip_check',
  '/muse': 'muse',
  '/ip-outbound-test': 'ip_outbound_test',
  '/webrtc-leak-test': 'webrtc_leak_test',
  '/dns-leak-test': 'dns_leak_test',
  '/ipv6-test': 'ipv6_test',
  '/network-boost': 'network_boost',
  '/cli': 'cli',
  '/card': 'card',
  '/methodology': 'methodology',
  '/changelog': 'changelog',
  '/corrections': 'corrections',
  '/about': 'about',
  '/privacy': 'privacy',
  '/terms': 'terms',
  '/guides/[slug]': 'guide',
  '/other': 'other',
};

export const FIRST_PARTY_CHUNK_LINE_RE =
  /^\/_next\/static\/chunks\/[A-Za-z0-9._-]+\.js:\d+:\d+$/;

const FIRST_PARTY_HOSTS = new Set(['ipqc.cc', 'www.ipqc.cc']);

const FIRST_PARTY_URL_CHUNK_RE =
  /https?:\/\/([A-Za-z0-9.-]+)(\/_next\/static\/chunks\/[A-Za-z0-9._-]+\.js)(?:\?[^\s:)]*)?:(\d+):(\d+)/i;

const RELATIVE_CHUNK_RE =
  /(?:^|[\s(@])(\/_next\/static\/chunks\/[A-Za-z0-9._-]+\.js):(\d+):(\d+)(?=$|[\s)])/;

const EXTENSION_OR_NON_FIRST_PARTY_SCHEME_RE =
  /(?:chrome-extension|moz-extension|safari-extension|safari-web-extension|edge-extension|webkit-masked-url|file|webpack-internal):\/\//i;

const ANY_HTTP_HOST_RE = /https?:\/\/([A-Za-z0-9.-]+)/i;

export const PROXY_URI_RE =
  /\b(?:vless|vmess|trojan|ssr?|socks5h?|socks4a?|hysteria2?|hy2|tuic|wireguard|wg):\/\/[^\s"'<>)\]]+/gi;

const FULL_URL_WITH_QUERY_OR_HASH_RE =
  /(https?:\/\/[^\s"'\\<>)\]]*?)([?#][^\s"'\\<>)\]]*)/gi;

const STANDALONE_SENSITIVE_QUERY_RE =
  /(?:[?&])(?:ip|m|t|host|token|secret|password|passwd|pwd|key|api[_-]?key|auth|cookie|session|sig|signature|code)=[^\s"'\\&#<>)\]]+/gi;

const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;

const TOKEN_KV_RE =
  /(\b(?:token|auth|authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?token|x-umami-cache|x-api-key)\s*[:=]\s*)(?:["'])?([^\s,;'"&}\])]+)(?:["'])?/gi;

const SECRET_KV_RE =
  /(\b(?:password|passwd|pwd|secret|cookie|set-cookie|client[_-]?ip|x-forwarded-for|cf-connecting-ip)\s*[:=]\s*)(?:["'])?([^\s,;'"&}\])]+)(?:["'])?/gi;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const IPV4_GLOBAL_RE =
  /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;

const IPV4_TEST_RE =
  /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/;

// 匹配方括号或独立边界中的候选 IPv6 片段，再由 isValidIpv6Candidate 二次确认，避免误伤 HH:MM:SS 或 app.js:12:34
const IPV6_CANDIDATE_RE =
  /(^|[\s([{"'=/,;:])(\[?(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}\]?)(?=$|[\s)\]}"'/,;?#&]|:\d+\b)/g;

const ASN_RE = /\bAS\d{1,10}\b/gi;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCREEN_RE = /^\d{1,5}x\d{1,5}$/;
const LANG_RE = /^[a-z0-9_-]{2,32}$/i;
const RELEASE_RE = /^[a-z0-9._-]{1,40}$/i;
const ALLOWED_ENVIRONMENTS = new Set(['production', 'development', 'staging', 'test']);

export type ErrorTagScalar = string | number | boolean;

export interface SafeErrorTags {
  page?: AllowedErrorPage;
  source?: AllowedErrorSource;
  category?: AllowedErrorCode;
}

export interface UmamiErrorPayload {
  version: 1;
  website: string;
  eventId: string;
  timestamp: number;
  name: AllowedErrorName;
  message: AllowedErrorCode;
  stack?: string;
  handled: boolean;
  url: ControlledErrorPath;
  screen?: string;
  language?: string;
  release?: string;
  environment: string;
  tags?: SafeErrorTags;
}

export interface UmamiErrorSendBody {
  type: 'error';
  payload: UmamiErrorPayload;
}

export function generateErrorEventId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fallback below
  }
  const hex = () =>
    Math.floor((1 + Math.random()) * 0x10000)
      .toString(16)
      .slice(1);
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-a${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

export function containsProxyShareUri(text: string): boolean {
  PROXY_URI_RE.lastIndex = 0;
  return PROXY_URI_RE.test(text);
}

/**
 * 严格判定候选字符串是否为 IPv6（排除 HH:MM:SS 时间戳与 JS 堆栈 :line:col）。
 */
export function isValidIpv6Candidate(raw: string): boolean {
  const unbracketed = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  if (!unbracketed || unbracketed.length < 2 || unbracketed.length > 39) return false;
  if (!/^[0-9a-fA-F:]+$/.test(unbracketed)) return false;
  if (unbracketed.includes(':::')) return false;

  const doubleColonParts = unbracketed.split('::');
  if (doubleColonParts.length > 2) return false;

  if (doubleColonParts.length === 2) {
    // 含 :: 的压缩 IPv6（例如 ::1、fe80::1、2606:4700::1、2001:db8::）
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    if (left.length + right.length > 7) return false;
    if (left.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return false;
    if (right.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return false;
    // 排除纯 "::"（无任何十六进制数字），要求至少有一侧含合法十六进制组
    return left.length + right.length >= 1;
  }

  // 无 :: 的完整 IPv6 必须是 8 组（7 个冒号），绝不会误匹配 12:34:56 或 :12:34
  const groups = unbracketed.split(':');
  if (groups.length !== 8) return false;
  return groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
}

function replaceIpv6Literals(input: string): string {
  return input.replace(IPV6_CANDIDATE_RE, (full, prefix: string, candidate: string) => {
    if (isValidIpv6Candidate(candidate)) {
      return `${prefix}[ip]`;
    }
    return full;
  });
}

function sanitizePathSegments(pathname: string): string {
  const segs = pathname.split('/').map((seg) => {
    if (!seg) return seg;
    if (
      /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(seg) ||
      isValidIpv6Candidate(seg)
    ) {
      return '[ip]';
    }
    return seg;
  });
  return segs.join('/') || '/';
}

/**
 * 剥离任意 URL（完整或相对）中的 ?query 与 #hash，并对路径/主机中的裸 IP 脱敏。
 */
export function stripUrlQueryAndHash(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const safeHost =
        /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(u.hostname) ||
        isValidIpv6Candidate(u.hostname)
          ? '[ip]'
          : u.hostname;
      const portPart = u.port ? `:${u.port}` : '';
      return `${u.protocol}//${safeHost}${portPart}${sanitizePathSegments(u.pathname)}`;
    } catch {
      return trimmed.replace(/[?#].*$/, '');
    }
  }
  const withoutQueryHash = trimmed.replace(/[?#].*$/, '');
  return sanitizePathSegments(withoutQueryHash);
}

/**
 * 受控报错路径白名单映射：
 * - 剥离 origin、?query、#hash 及末尾斜杠；
 * - 仅允许已知静态规范路由；
 * - /guides/* 统一映射为 /guides/[slug]；
 * - 其余任意未知或动态路径统一映射为 /other。
 */
export function resolveControlledErrorPath(raw: unknown): ControlledErrorPath {
  if (typeof raw !== 'string') return '/other';
  const trimmed = raw.trim();
  if (!trimmed) return '/other';

  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname || '/';
    } catch {
      return '/other';
    }
  } else {
    pathname = trimmed.replace(/[?#].*$/, '');
  }

  pathname = pathname.trim();
  if (!pathname) return '/other';
  if (!pathname.startsWith('/')) {
    pathname = `/${pathname}`;
  }

  // 合并重复斜杠并去除末尾斜杠（根路径 / 除外）
  pathname = pathname.replace(/\/{2,}/g, '/').toLowerCase();
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }

  if (STATIC_CONTROLLED_ERROR_PATH_SET.has(pathname)) {
    return pathname as ControlledErrorPath;
  }

  if (pathname === '/guides/[slug]' || pathname.startsWith('/guides/')) {
    return '/guides/[slug]';
  }

  return '/other';
}

export function resolveErrorPageFromControlledPath(
  controlledPath: ControlledErrorPath,
): AllowedErrorPage {
  return PATH_TO_ERROR_PAGE[controlledPath] ?? 'other';
}

/**
 * 报错上报专用 url 规范化：严格映射至受控静态路径枚举。
 */
export function sanitizeErrorUrl(raw: unknown): ControlledErrorPath {
  return resolveControlledErrorPath(raw);
}

/**
 * 通用敏感文本兜底脱敏工具（供回放通道及通用脱敏测试复用；JS 报错通道不再透传任何自由文本）。
 */
export function sanitizeSensitiveText(raw: string, maxLen?: number): string {
  if (!raw) return '';
  let out = raw;

  out = out.replace(PROXY_URI_RE, '[redacted]');
  out = out.replace(FULL_URL_WITH_QUERY_OR_HASH_RE, '$1');
  out = out.replace(STANDALONE_SENSITIVE_QUERY_RE, '[redacted]');
  out = out.replace(JWT_RE, '[token]');
  out = out.replace(BEARER_RE, '$1[token]');
  out = out.replace(TOKEN_KV_RE, '$1[token]');
  out = out.replace(SECRET_KV_RE, '$1[redacted]');
  out = out.replace(EMAIL_RE, '[email]');
  out = out.replace(IPV4_GLOBAL_RE, '[ip]');
  out = replaceIpv6Literals(out);
  out = out.replace(ASN_RE, '[redacted]');

  if (typeof maxLen === 'number' && maxLen >= 0 && out.length > maxLen) {
    return out.slice(0, maxLen);
  }
  return out;
}

/**
 * 服务端/客户端共享闭集错误类别白名单校验：不在枚举内一律归为 UnknownError。
 */
export function normalizeAllowedErrorName(raw: unknown): AllowedErrorName {
  if (typeof raw !== 'string') return 'UnknownError';
  const trimmed = raw.trim();
  if (ALLOWED_ERROR_NAME_SET.has(trimmed)) {
    return trimmed as AllowedErrorName;
  }
  return 'UnknownError';
}

/**
 * 根据已知闭集错误类别映射到默认安全错误代码（用于服务端对旧客户端/任意自由文本强行重映射）。
 */
export function mapErrorNameToDefaultCode(name: AllowedErrorName): AllowedErrorCode {
  switch (name) {
    case 'ChunkLoadError':
      return 'chunk_load_failed';
    case 'NetworkError':
      return 'network_fetch_failed';
    case 'AbortError':
      return 'abort_error';
    case 'QuotaExceededError':
      return 'storage_quota_exceeded';
    case 'UnhandledRejection':
      return 'unhandled_promise_rejection';
    case 'ScriptError':
      return 'third_party_script_error';
    case 'TypeError':
    case 'ReferenceError':
    case 'RangeError':
    case 'SyntaxError':
    case 'URIError':
    case 'SecurityError':
      return 'script_runtime_error';
    default:
      return 'unknown_client_error';
  }
}

/**
 * 服务端闭集安全错误代码校验：仅放行严格命中 ALLOWED_ERROR_CODES 的代码，绝不透传任何自由文本。
 */
export function normalizeAllowedErrorCode(
  raw: unknown,
  fallbackName: AllowedErrorName = 'UnknownError',
): AllowedErrorCode {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (ALLOWED_ERROR_CODE_SET.has(trimmed)) {
      return trimmed as AllowedErrorCode;
    }
  }
  return mapErrorNameToDefaultCode(fallbackName);
}

function extractFirstPartyChunkCoordFromLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (EXTENSION_OR_NON_FIRST_PARTY_SCHEME_RE.test(trimmed)) return null;

  const urlMatch = FIRST_PARTY_URL_CHUNK_RE.exec(trimmed);
  if (urlMatch) {
    const host = urlMatch[1].toLowerCase();
    if (!FIRST_PARTY_HOSTS.has(host)) return null;
    const candidate = `${urlMatch[2]}:${urlMatch[3]}:${urlMatch[4]}`;
    if (FIRST_PARTY_CHUNK_LINE_RE.test(candidate) && !IPV4_TEST_RE.test(candidate)) {
      return candidate;
    }
    return null;
  }

  // 若行内含其它协议/域（如第三方 URL），直接丢弃
  if (trimmed.includes('://')) return null;

  const relMatch = RELATIVE_CHUNK_RE.exec(trimmed);
  if (relMatch) {
    const candidate = `${relMatch[1]}:${relMatch[2]}:${relMatch[3]}`;
    if (FIRST_PARTY_CHUNK_LINE_RE.test(candidate) && !IPV4_TEST_RE.test(candidate)) {
      return candidate;
    }
  }

  return null;
}

function extractFirstPartyChunkCoordFromFilename(
  filename: unknown,
  lineno?: number,
  colno?: number,
): string | null {
  if (typeof filename !== 'string') return null;
  if (typeof lineno !== 'number' || !Number.isInteger(lineno) || lineno < 0) return null;
  const col = typeof colno === 'number' && Number.isInteger(colno) && colno >= 0 ? colno : 0;
  return extractFirstPartyChunkCoordFromLine(`${filename.trim()}:${lineno}:${col}`);
}

/**
 * 提取受控安全堆栈：
 * - 仅保留匹配 `/^\/_next\/static\/chunks\/[A-Za-z0-9._-]+\.js:\d+:\d+$/` 的本站第一方分片坐标；
 * - 最多保留前 5 行；
 * - 绝不含第三方 URL、浏览器扩展路径、查询串、代码片段或异常原文；
 * - 无任何匹配时返回 undefined（省略 stack）。
 */
export function sanitizeSafeErrorStack(
  rawStack: unknown,
  fallbackFilename?: unknown,
  lineno?: number,
  colno?: number,
): string | undefined {
  const coords: string[] = [];

  if (typeof rawStack === 'string' && rawStack.trim()) {
    const lines = rawStack.split(/\r?\n/);
    for (const line of lines) {
      if (coords.length >= MAX_SAFE_STACK_LINES) break;
      const coord = extractFirstPartyChunkCoordFromLine(line);
      if (coord) {
        coords.push(coord);
      }
    }
  }

  if (coords.length === 0) {
    const fallbackCoord = extractFirstPartyChunkCoordFromFilename(
      fallbackFilename,
      lineno,
      colno,
    );
    if (fallbackCoord) {
      coords.push(fallbackCoord);
    }
  }

  return coords.length > 0 ? coords.join('\n') : undefined;
}

function hasThirdPartyOriginSignal(rawStack?: string, filename?: string): boolean {
  const probe = `${filename ?? ''}\n${rawStack ?? ''}`;
  if (!probe.trim()) return false;
  if (EXTENSION_OR_NON_FIRST_PARTY_SCHEME_RE.test(probe)) return true;

  for (const line of probe.split(/\r?\n/)) {
    const m = ANY_HTTP_HOST_RE.exec(line);
    if (m && !FIRST_PARTY_HOSTS.has(m[1].toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * 客户端本地报错分类器：
 * 在浏览器本地把原始异常映射为闭集 (name, code, safeStack)，绝不输出任何原始异常文案或非第一方路径。
 */
export function classifyClientError(input: {
  rawName?: string;
  rawMessage?: string;
  rawStack?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  source: AllowedErrorSource;
}): {
  name: AllowedErrorName;
  code: AllowedErrorCode;
  stack?: string;
} {
  const rawName = (input.rawName ?? '').trim();
  const rawMessage = (input.rawMessage ?? '').trim();
  const safeStack = sanitizeSafeErrorStack(
    input.rawStack,
    input.filename,
    input.lineno,
    input.colno,
  );

  const isChunkLoad =
    rawName === 'ChunkLoadError' ||
    /loading (?:css )?chunk|chunkloaderror|failed to fetch dynamically imported module|importing a module script failed/i.test(
      rawMessage,
    );

  const isHydration =
    /hydration|minified react error #(?:418|422|423|425)|text content does not match|did not match/i.test(
      rawMessage,
    );

  const isAbort =
    rawName === 'AbortError' ||
    /\baborterror\b|signal is aborted|the user aborted a request|request aborted/i.test(
      rawMessage,
    );

  const isQuota =
    rawName === 'QuotaExceededError' ||
    rawName === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota\s*exceeded|exceeded the quota/i.test(rawMessage);

  const isNetwork =
    rawName === 'NetworkError' ||
    /failed to fetch|networkerror|load failed|network request failed|err_network/i.test(
      rawMessage,
    );

  const isScriptError =
    rawName === 'ScriptError' || /^script error\.?$/i.test(rawMessage);

  const isThirdPartyOnly =
    isScriptError ||
    (!safeStack && hasThirdPartyOriginSignal(input.rawStack, input.filename));

  // 1. 归类闭集错误类别 name
  let name: AllowedErrorName;
  if (isChunkLoad) {
    name = 'ChunkLoadError';
  } else if (isAbort) {
    name = 'AbortError';
  } else if (isQuota) {
    name = 'QuotaExceededError';
  } else if (isNetwork) {
    name = 'NetworkError';
  } else if (isScriptError) {
    name = 'ScriptError';
  } else if (ALLOWED_ERROR_NAME_SET.has(rawName)) {
    name = rawName as AllowedErrorName;
  } else if (input.source === 'unhandled_rejection') {
    name = 'UnhandledRejection';
  } else {
    name = 'UnknownError';
  }

  // 2. 归类闭集安全错误代码 message/category
  let code: AllowedErrorCode;
  if (isChunkLoad) {
    code = 'chunk_load_failed';
  } else if (isHydration) {
    code = 'hydration_mismatch';
  } else if (isAbort) {
    code = 'abort_error';
  } else if (isQuota) {
    code = 'storage_quota_exceeded';
  } else if (isNetwork) {
    code = 'network_fetch_failed';
  } else if (isThirdPartyOnly) {
    code = 'third_party_script_error';
  } else if (input.source === 'unhandled_rejection' || name === 'UnhandledRejection') {
    code = 'unhandled_promise_rejection';
  } else if (
    name === 'TypeError' ||
    name === 'ReferenceError' ||
    name === 'RangeError' ||
    name === 'SyntaxError' ||
    name === 'URIError' ||
    name === 'SecurityError'
  ) {
    code = 'script_runtime_error';
  } else {
    code = 'unknown_client_error';
  }

  return {
    name,
    code,
    ...(safeStack ? { stack: safeStack } : {}),
  };
}

/**
 * 严格闭集 tags 白名单：
 * 仅允许 page（AnalyticsPageId 枚举）、source（window_error | unhandled_rejection | manual）、
 * category（AllowedErrorCode 枚举）；其余所有键及非枚举值一律丢弃。
 */
export function sanitizeErrorTags(input: unknown): SafeErrorTags | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const src = input as Record<string, unknown>;
  const out: SafeErrorTags = {};

  if (typeof src.page === 'string') {
    const page = src.page.trim();
    if (ALLOWED_ERROR_PAGE_SET.has(page)) {
      out.page = page as AllowedErrorPage;
    }
  }

  if (typeof src.source === 'string') {
    const source = src.source.trim();
    if (ALLOWED_ERROR_SOURCE_SET.has(source)) {
      out.source = source as AllowedErrorSource;
    }
  }

  if (typeof src.category === 'string') {
    const category = src.category.trim();
    if (ALLOWED_ERROR_CODE_SET.has(category)) {
      out.category = category as AllowedErrorCode;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeErrorRelease(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !RELEASE_RE.test(trimmed) || IPV4_TEST_RE.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/**
 * 服务端硬校验并闭集白名单重映射 Umami v3.5.1 `type: "error"` 载荷。
 * 无论请求来自新版客户端、旧客户端或任意构造请求，绝不放行任何自由文本、原始异常消息、非第一方堆栈或非白名单 tags。
 */
export function cleanUmamiErrorBody(
  input: unknown,
  website: string,
): UmamiErrorSendBody | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  if (raw.type !== 'error') return null;

  const src =
    raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
      ? (raw.payload as Record<string, unknown>)
      : raw;

  const hasName = typeof src.name === 'string' && src.name.trim().length > 0;
  const hasMessage = typeof src.message === 'string' && src.message.trim().length > 0;
  const hasStack = typeof src.stack === 'string' && src.stack.trim().length > 0;
  if (!hasName && !hasMessage && !hasStack) {
    return null;
  }

  const name = normalizeAllowedErrorName(src.name);
  const message = normalizeAllowedErrorCode(src.message, name);
  const stack = sanitizeSafeErrorStack(src.stack);
  const url = resolveControlledErrorPath(src.url);

  const rawEventId = typeof src.eventId === 'string' ? src.eventId.trim() : '';
  const eventId = UUID_RE.test(rawEventId) ? rawEventId : generateErrorEventId();

  const rawTs = src.timestamp;
  const timestamp =
    typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs > 0
      ? Math.floor(rawTs)
      : Date.now();

  const rawEnv = typeof src.environment === 'string' ? src.environment.trim() : '';
  const environment = ALLOWED_ENVIRONMENTS.has(rawEnv) ? rawEnv : 'production';

  const payload: UmamiErrorPayload = {
    version: 1,
    website,
    eventId,
    timestamp,
    name,
    message,
    ...(stack ? { stack } : {}),
    handled: Boolean(src.handled),
    url,
    environment,
  };

  if (typeof src.screen === 'string' && SCREEN_RE.test(src.screen.trim())) {
    payload.screen = src.screen.trim();
  }
  if (typeof src.language === 'string' && LANG_RE.test(src.language.trim())) {
    payload.language = src.language.trim();
  }
  const cleanRelease = sanitizeErrorRelease(src.release);
  if (cleanRelease) {
    payload.release = cleanRelease;
  }

  const tags = sanitizeErrorTags(src.tags);
  if (tags) {
    payload.tags = tags;
  }

  return { type: 'error', payload };
}
