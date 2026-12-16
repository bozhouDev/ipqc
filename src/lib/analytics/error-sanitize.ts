/**
 * Umami v3.5.1 浏览器 JS 报错与会话回放共享脱敏工具（纯函数，客户端 + 服务端双重执行）。
 *
 * 隐私铁律：
 * - 剥离所有 URL 的 ?query 与 #hash；
 * - 将 IPv4、IPv6、邮箱、JWT、代理分享链接、?ip=/?m=/?t=/凭据键值对、ASN（AS\d+）替换为安全占位符；
 * - 剔除所有含敏感关键字的 tags 键，确保零 PII 进入统计库。
 */

export const MAX_ERROR_BODY_BYTES = 48 * 1024;
export const MAX_ERROR_NAME_LEN = 200;
export const MAX_ERROR_MESSAGE_LEN = 2000;
export const MAX_ERROR_STACK_LEN = 16000;
export const MAX_ERROR_URL_LEN = 500;
export const MAX_ERROR_TAGS_COUNT = 20;
export const MAX_ERROR_TAG_KEY_LEN = 64;
export const MAX_ERROR_TAG_VAL_LEN = 200;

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

// 匹配方括号或独立边界中的候选 IPv6 片段，再由 isValidIpv6Candidate 二次确认，避免误伤 HH:MM:SS 或 app.js:12:34
const IPV6_CANDIDATE_RE =
  /(^|[\s([{"'=/,;:])(\[?(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}\]?)(?=$|[\s)\]}"'/,;?#&]|:\d+\b)/g;

const ASN_RE = /\bAS\d{1,10}\b/gi;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCREEN_RE = /^\d{1,5}x\d{1,5}$/;
const LANG_RE = /^[a-z0-9_-]{2,32}$/i;
const ENV_RE = /^[a-z0-9._-]{1,32}$/i;

export type ErrorTagScalar = string | number | boolean;

export interface UmamiErrorPayload {
  version: 1;
  website: string;
  eventId: string;
  timestamp: number;
  name: string;
  message: string;
  stack?: string;
  handled: boolean;
  url: string;
  screen?: string;
  language?: string;
  release?: string;
  environment: string;
  tags?: Record<string, ErrorTagScalar>;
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
 * 报错上报专用 url 规范化：仅保留 pathname，剥离 origin、?query、#hash，长度 <= 500。
 */
export function sanitizeErrorUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed) return '/';

  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname || '/';
    } catch {
      pathname = '/';
    }
  } else {
    pathname = trimmed.replace(/[?#].*$/, '');
  }

  if (!pathname.startsWith('/')) {
    pathname = `/${pathname}`;
  }
  const safePath = sanitizePathSegments(pathname);
  return safePath.slice(0, MAX_ERROR_URL_LEN) || '/';
}

/**
 * 强力文本脱敏（客户端 + 服务端双重执行）：
 * - 代理分享链接 -> [redacted]
 * - URL 的 ?query / #hash 剥离
 * - 独立 ?ip= / ?m= / ?t= / ?token= 等参数 -> [redacted]
 * - JWT / Bearer / 凭据键值 -> [token] / [redacted]
 * - 邮箱 -> [email]
 * - IPv4 / IPv6 -> [ip]
 * - ASN (AS\d+) -> [redacted]
 */
export function sanitizeSensitiveText(raw: string, maxLen?: number): string {
  if (!raw) return '';
  let out = raw;

  // 1. 代理分享链接优先整体脱敏
  out = out.replace(PROXY_URI_RE, '[redacted]');

  // 2. 完整 URL 剥离 ?query 与 #hash
  out = out.replace(FULL_URL_WITH_QUERY_OR_HASH_RE, '$1');

  // 3. 独立敏感查询参数
  out = out.replace(STANDALONE_SENSITIVE_QUERY_RE, '[redacted]');

  // 4. JWT 令牌
  out = out.replace(JWT_RE, '[token]');

  // 5. Bearer 与敏感凭据键值对
  out = out.replace(BEARER_RE, '$1[token]');
  out = out.replace(TOKEN_KV_RE, '$1[token]');
  out = out.replace(SECRET_KV_RE, '$1[redacted]');

  // 6. 邮箱地址
  out = out.replace(EMAIL_RE, '[email]');

  // 7. IPv4 与 IPv6
  out = out.replace(IPV4_GLOBAL_RE, '[ip]');
  out = replaceIpv6Literals(out);

  // 8. ASN（如 AS25820 / AS7922）
  out = out.replace(ASN_RE, '[redacted]');

  if (typeof maxLen === 'number' && maxLen >= 0 && out.length > maxLen) {
    return out.slice(0, maxLen);
  }
  return out;
}

const SENSITIVE_TAG_KEY_SUBSTR_RE =
  /(?:password|passwd|pwd|secret|token|cookie|email|auth|credential|user_agent|useragent|session_id)/i;
const SENSITIVE_TAG_KEY_BOUNDARY_RE =
  /(?:^|[_-])(?:ip|ipv4|ipv6|ipaddr|ipaddress|ptr|asn|ua)(?:$|[_-])/i;

export function isSensitiveErrorTagKey(rawKey: string): boolean {
  const key = rawKey.trim();
  if (!key) return true;
  // camelCase -> snake_case 以便统一识别 clientIp / userIp / ipAddress 等
  const snake = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  if (SENSITIVE_TAG_KEY_SUBSTR_RE.test(snake)) return true;
  if (SENSITIVE_TAG_KEY_BOUNDARY_RE.test(snake)) return true;
  return false;
}

export function sanitizeErrorTags(
  input: unknown,
): Record<string, ErrorTagScalar> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const out: Record<string, ErrorTagScalar> = {};
  let count = 0;

  for (const [rawKey, val] of Object.entries(input)) {
    if (count >= MAX_ERROR_TAGS_COUNT) break;
    const key = rawKey.trim().slice(0, MAX_ERROR_TAG_KEY_LEN);
    if (!key || isSensitiveErrorTagKey(key)) continue;

    if (typeof val === 'string') {
      out[key] = sanitizeSensitiveText(val, MAX_ERROR_TAG_VAL_LEN);
      count += 1;
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) continue;
      out[key] = val;
      count += 1;
    } else if (typeof val === 'boolean') {
      out[key] = val;
      count += 1;
    }
  }

  return count > 0 ? out : undefined;
}

/**
 * 服务端二次校验并脱敏 Umami v3.5.1 `type: "error"` 载荷。
 * 支持 `{ type: "error", payload: { ... } }` 与扁平 `{ type: "error", name, message, ... }`。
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

  const rawName = typeof src.name === 'string' ? src.name.trim() : '';
  const name = sanitizeSensitiveText(rawName || 'Error', MAX_ERROR_NAME_LEN) || 'Error';

  const rawMessage = typeof src.message === 'string' ? src.message : '';
  const message = sanitizeSensitiveText(rawMessage, MAX_ERROR_MESSAGE_LEN);

  const rawStack = typeof src.stack === 'string' ? src.stack : '';
  const stack = rawStack ? sanitizeSensitiveText(rawStack, MAX_ERROR_STACK_LEN) : undefined;

  if (!message && !stack) {
    return null;
  }

  const rawEventId = typeof src.eventId === 'string' ? src.eventId.trim() : '';
  const eventId = UUID_RE.test(rawEventId) ? rawEventId : generateErrorEventId();

  const rawTs = src.timestamp;
  const timestamp =
    typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs > 0
      ? Math.floor(rawTs)
      : Date.now();

  const url = sanitizeErrorUrl(src.url);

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
    environment:
      typeof src.environment === 'string' && ENV_RE.test(src.environment.trim())
        ? src.environment.trim()
        : 'production',
  };

  if (typeof src.screen === 'string' && SCREEN_RE.test(src.screen.trim())) {
    payload.screen = src.screen.trim();
  }
  if (typeof src.language === 'string' && LANG_RE.test(src.language.trim())) {
    payload.language = src.language.trim();
  }
  if (typeof src.release === 'string' && src.release.trim()) {
    const cleanRelease = sanitizeSensitiveText(src.release.trim(), 64);
    if (cleanRelease) payload.release = cleanRelease;
  }

  const tags = sanitizeErrorTags(src.tags);
  if (tags) {
    payload.tags = tags;
  }

  return { type: 'error', payload };
}
