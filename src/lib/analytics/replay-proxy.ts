/**
 * Umami v3.5.1 会话回放第一方净化代理（纯业务逻辑模块，供路由与单元测试共用）：
 *
 * 1. GET /api/umami-replay/api/websites/[websiteId]/recorder
 *    - 强制校验 websiteId === configuredWebsiteId（不匹配直接 403，禁止开放代理）；
 *    - 返回 Cache-Control: public, max-age=60，零 Set-Cookie。
 *
 * 2. POST /api/umami-replay/api/record
 *    - 强制校验 payload.website === configuredWebsiteId 与非空 x-umami-cache 请求头；
 *    - 体积硬上限 550 KB（超限 413）、轻量按 IP 限流、返回 Cache-Control: no-store；
 *    - 服务端深度净化 `type: "record"`（rrweb 事件数组，含 umami:rrweb-event-fragment 分片）与 `type: "heatmap"`（点击/滚动批次）：
 *      * Meta (type === 4) 与 url-change 的 href/url 剥离全部 ?query 与 #hash；
 *      * 命中受禁敏感路由（/card、/cli、/compare、/api 及其 /en/ 对应路由）或代理凭据链接直接丢弃整批并返回 { ok: true, dropped: true }；
 *      * 深度防御：剥离 rrweb DOM 快照/增量事件（type: 2 / type: 3）attributes 中的非结构性文本属性（title/aria-label/alt/placeholder/value/srcdoc/非白名单 data-*）；
 *      * 热图通道（type: "heatmap" 或含 click/scroll 事件）严格执行闭集字段白名单、拦截任意非空 ?query 与受禁路由、丢弃非 click/scroll 异常事件、顶层仅保留 website/events/timestamp；
 *      * 兜底脱敏文本字段中的裸 IPv4/IPv6、?ip=/?m=/?t=、JWT；
 *    - 绝不在服务端打印任何回放载荷或访客 IP。
 */

import { NextResponse } from 'next/server';
import {
  checkRateLimit,
  getRateLimitIdentity,
} from '@/lib/server/security';
import {
  containsProxyShareUri,
  isValidIpv6Candidate,
  stripUrlQueryAndHash,
} from './error-sanitize';
import { UMAMI_REPLAY_INGEST_ENABLED } from './ingest-flags';
import { hasOptOutCookie } from './opt-out';
import { getUmamiServerConfig, type UmamiServerConfig } from './umami-server';

export { UMAMI_REPLAY_INGEST_ENABLED } from './ingest-flags';

export const MAX_REPLAY_RECORD_BYTES = 550 * 1024;
export const MAX_UMAMI_CACHE_HEADER_LEN = 1000;
export const REPLAY_PROXY_TIMEOUT_MS = 4000;
export const REPLAY_RATE_LIMIT_PER_MIN = 120;
export const REPLAY_RATE_WINDOW_MS = 60_000;

export const BLOCKED_REPLAY_ROUTE_PREFIXES = [
  '/card',
  '/cli',
  '/compare',
  '/api',
  '/en/card',
  '/en/cli',
  '/en/compare',
  '/en/api',
] as const;

export const HEATMAP_CLICK_NUMERIC_FIELDS = [
  'x',
  'y',
  'pageX',
  'pageY',
  'pageW',
  'pageH',
  'viewportW',
  'viewportH',
  'timestamp',
] as const;

export const HEATMAP_SCROLL_NUMERIC_FIELDS = [
  'scrollPct',
  'viewportW',
  'viewportH',
  'pageW',
  'pageH',
  'timestamp',
] as const;

const FULL_URL_QUERY_HASH_RE =
  /(https?:\/\/[^\s"'\\<>)\]]*?)([?#][^\s"'\\<>)\]]*)/gi;

const SENSITIVE_QUERY_PARAM_RE =
  /(?:[?&])(?:ip|m|t|host|token|secret|password|passwd|pwd|auth|cookie)=[^\s"'\\&#<>)\]]+/gi;

const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const IPV4_RE =
  /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;

const IPV6_CANDIDATE_RE =
  /(^|[\s([{"'=/,;:\\])(\[?(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}\]?)(?=$|[\s)\]}"'/,;?#&\\]|:\d+\b)/g;

const SENSITIVE_ROUTE_VALUE =
  '(?:https?:\\/\\/[^"\\\\]+)?\\/(?:en\\/)?(?:card|cli|compare|api)(?:\\/|\\?|#|"|\\\\)';

// 仅在分片内出现 Meta (type:4)、url-change 或 canonical 指向受禁路由时丢弃，
// 避免首页 / 与 /claude FullSnapshot 中导航栏 <a href="/cli"> / <a href="/card"> 被误杀。
const FRAGMENT_SENSITIVE_PATTERNS: readonly RegExp[] = [
  // Meta 事件（"type":4 + "data":{"href":"..."}，兼容 timestamp 位置与字段顺序）
  new RegExp(
    `"type"\\s*:\\s*4\\b(?:\\s*,\\s*"timestamp"\\s*:\\s*\\d+)?\\s*,\\s*"data"\\s*:\\s*\\{[^}]{0,260}?"href"\\s*:\\s*"${SENSITIVE_ROUTE_VALUE}`,
    'i',
  ),
  new RegExp(
    `"data"\\s*:\\s*\\{[^}]{0,260}?"href"\\s*:\\s*"${SENSITIVE_ROUTE_VALUE}[^}]{0,260}?\\}(?:\\s*,\\s*"timestamp"\\s*:\\s*\\d+)?\\s*,\\s*"type"\\s*:\\s*4\\b`,
    'i',
  ),
  new RegExp(
    `"type"\\s*:\\s*4\\b[^}]{0,160}?"href"\\s*:\\s*"${SENSITIVE_ROUTE_VALUE}`,
    'i',
  ),
  // url-change 自定义事件（兼容正反顺序）
  new RegExp(
    `"tag"\\s*:\\s*"(?:umami:)?url-change"[^\\x00]{0,260}?"(?:url|href)"\\s*:\\s*"${SENSITIVE_ROUTE_VALUE}`,
    'i',
  ),
  new RegExp(
    `"(?:url|href)"\\s*:\\s*"${SENSITIVE_ROUTE_VALUE}[^\\x00]{0,260}?"tag"\\s*:\\s*"(?:umami:)?url-change"`,
    'i',
  ),
  // canonical 链接（限定在同一 attributes 对象内，绝不跨标签桥接到导航链接）
  new RegExp(
    `"rel"\\s*:\\s*"canonical"[^}]{0,220}?"href"\\s*:\\s*"${SENSITIVE_ROUTE_VALUE}`,
    'i',
  ),
  new RegExp(
    `"href"\\s*:\\s*"${SENSITIVE_ROUTE_VALUE}[^}]{0,220}?"rel"\\s*:\\s*"canonical"`,
    'i',
  ),
];

function hasSensitiveRouteInFragment(text: string): boolean {
  return FRAGMENT_SENSITIVE_PATTERNS.some((re) => re.test(text));
}

function noStoreJson(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

function noStoreEmpty(status: number): NextResponse {
  return new NextResponse(null, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

export function isSensitiveReplayRoute(urlOrPath: string): boolean {
  const trimmed = urlOrPath.trim();
  if (!trimmed) return false;
  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      pathname = trimmed.replace(/^https?:\/\/[^/?#]+/i, '');
    }
  }
  pathname = pathname.replace(/[?#].*$/, '');
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    // ignore malformed percent encoding
  }
  pathname = pathname.replace(/\/{2,}/g, '/').toLowerCase();
  if (!pathname.startsWith('/')) {
    pathname = `/${pathname}`;
  }

  for (const prefix of BLOCKED_REPLAY_ROUTE_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

export function hasNonEmptyUrlQuery(urlOrPath: string): boolean {
  const trimmed = urlOrPath.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.search.length > 1;
    } catch {
      // fall back to string parsing below
    }
  }
  const hashIdx = trimmed.indexOf('#');
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const qIdx = beforeHash.indexOf('?');
  return qIdx >= 0 && qIdx < beforeHash.length - 1;
}

export function sanitizeReplayFallbackText(raw: string): string {
  if (!raw) return raw;
  let out = raw;
  out = out.replace(FULL_URL_QUERY_HASH_RE, '$1');
  out = out.replace(SENSITIVE_QUERY_PARAM_RE, '[redacted]');
  out = out.replace(JWT_RE, '[token]');
  out = out.replace(IPV4_RE, '[ip]');
  out = out.replace(IPV6_CANDIDATE_RE, (full, prefix: string, candidate: string) => {
    if (isValidIpv6Candidate(candidate)) {
      return `${prefix}[ip]`;
    }
    return full;
  });
  return out;
}

function sanitizeCacheHeader(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_UMAMI_CACHE_HEADER_LEN || /[\r\n]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

async function readBodyLimited(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return '';

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

interface SanitizeWalkResult {
  dropped: boolean;
  value: unknown;
}

function isUrlChangeCustomEvent(ev: Record<string, unknown>): boolean {
  if (ev.type !== 5) return false;
  const data = ev.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const tag = (data as Record<string, unknown>).tag;
  return tag === 'url-change' || tag === 'umami:url-change';
}

function isFragmentEvent(ev: Record<string, unknown>): boolean {
  if (ev.type === 'umami:rrweb-event-fragment') return true;
  if (ev.type === 5 && ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data)) {
    const tag = (ev.data as Record<string, unknown>).tag;
    return tag === 'umami:rrweb-event-fragment';
  }
  return false;
}

function extractFragmentText(ev: Record<string, unknown>): string {
  const parts: string[] = [];
  const data = ev.data;
  if (typeof data === 'string') {
    parts.push(data);
  } else if (data && typeof data === 'object' && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>;
    if (typeof rec.value === 'string') parts.push(rec.value);
    if (typeof rec.data === 'string') parts.push(rec.data);
    if (typeof rec.payload === 'string') {
      parts.push(rec.payload);
    } else if (rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)) {
      const p = rec.payload as Record<string, unknown>;
      if (typeof p.value === 'string') parts.push(p.value);
      if (typeof p.data === 'string') parts.push(p.data);
      if (typeof p.chunk === 'string') parts.push(p.chunk);
    }
  }
  if (typeof ev.chunk === 'string') parts.push(ev.chunk);
  return parts.join('');
}

export const STRIPPED_RRWEB_TEXT_ATTRS = new Set([
  'title',
  'aria-label',
  'aria-description',
  'aria-valuetext',
  'aria-roledescription',
  'aria-placeholder',
  'alt',
  'placeholder',
  'value',
  'srcdoc',
]);

export const ALLOWED_RRWEB_DATA_ATTRS = new Set([
  'data-replay-block',
  'data-nosnippet',
  'data-theme',
  'data-open',
  'data-tone',
  'data-changed',
  'data-error',
  'data-locale',
  'data-tool',
  'data-export-hide',
  'data-faq-accordion',
  'data-faq-index',
  'data-seo-protect',
]);

function shouldStripRrwebAttribute(attrName: string): boolean {
  const lower = attrName.trim().toLowerCase();
  if (!lower) return true;
  if (STRIPPED_RRWEB_TEXT_ATTRS.has(lower)) return true;
  if (lower.startsWith('data-') && !ALLOWED_RRWEB_DATA_ATTRS.has(lower)) {
    return true;
  }
  return false;
}

function containsProxyUriDeep(value: unknown, depth = 0): boolean {
  if (depth > 16) return false;
  if (typeof value === 'string') return containsProxyShareUri(value);
  if (Array.isArray(value)) {
    return value.some((item) => containsProxyUriDeep(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).some(
      ([k, v]) => containsProxyShareUri(k) || containsProxyUriDeep(v, depth + 1),
    );
  }
  return false;
}

function getFragmentMeta(ev: Record<string, unknown>): {
  id: string;
  index: number;
  total: number | null;
} {
  const data = ev.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>;
    const payloadRec =
      rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)
        ? (rec.payload as Record<string, unknown>)
        : null;
    const rawId = rec.id ?? payloadRec?.id;
    const rawIdx = rec.index ?? payloadRec?.index;
    const rawTotal = rec.total ?? payloadRec?.total;
    return {
      id: typeof rawId === 'string' && rawId ? rawId : '__default__',
      index: typeof rawIdx === 'number' && Number.isFinite(rawIdx) ? rawIdx : 0,
      total:
        typeof rawTotal === 'number' && Number.isInteger(rawTotal) && rawTotal > 0
          ? rawTotal
          : null,
    };
  }
  return { id: '__default__', index: 0, total: null };
}

function cloneFragmentWithText(
  ev: Record<string, unknown>,
  nextText: string,
): Record<string, unknown> {
  const data = ev.data;
  if (typeof data === 'string') {
    return { ...ev, data: nextText };
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>;
    if (typeof rec.value === 'string') {
      return { ...ev, data: { ...rec, value: nextText } };
    }
    if (typeof rec.data === 'string') {
      return { ...ev, data: { ...rec, data: nextText } };
    }
    if (typeof rec.payload === 'string') {
      return { ...ev, data: { ...rec, payload: nextText } };
    }
    if (rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)) {
      const p = rec.payload as Record<string, unknown>;
      if (typeof p.value === 'string') {
        return { ...ev, data: { ...rec, payload: { ...p, value: nextText } } };
      }
      if (typeof p.data === 'string') {
        return { ...ev, data: { ...rec, payload: { ...p, data: nextText } } };
      }
      if (typeof p.chunk === 'string') {
        return { ...ev, data: { ...rec, payload: { ...p, chunk: nextText } } };
      }
    }
  }
  if (typeof ev.chunk === 'string') {
    return { ...ev, chunk: nextText };
  }
  return ev;
}

function sanitizeUrlField(val: string, checkSensitiveRoute: boolean): { dropped: boolean; value: string } {
  if (containsProxyShareUri(val)) {
    return { dropped: true, value: '' };
  }
  if (checkSensitiveRoute && isSensitiveReplayRoute(val)) {
    return { dropped: true, value: '' };
  }
  const stripped = stripUrlQueryAndHash(val);
  return { dropped: false, value: sanitizeReplayFallbackText(stripped) };
}

function sanitizeRrwebAttributesObject(
  attrs: Record<string, unknown>,
  context: { inMetaOrUrlChange: boolean; inFragment: boolean; inDomEvent: boolean; depth: number },
): SanitizeWalkResult {
  const out: Record<string, unknown> = {};
  const isCanonical =
    typeof attrs.rel === 'string' && attrs.rel.trim().toLowerCase() === 'canonical';

  for (const [ak, av] of Object.entries(attrs)) {
    if (shouldStripRrwebAttribute(ak)) {
      // 剥离前先检查代理分享链接，命中仍必须触发整批丢弃
      if (containsProxyUriDeep(av)) {
        return { dropped: true, value: null };
      }
      continue;
    }

    if ((ak === 'href' || ak === 'url') && typeof av === 'string') {
      const res = sanitizeUrlField(av, context.inMetaOrUrlChange || isCanonical);
      if (res.dropped) return { dropped: true, value: null };
      out[ak] = res.value;
      continue;
    }

    const res = walkSanitizeValue(av, {
      ...context,
      depth: context.depth + 1,
    });
    if (res.dropped) return { dropped: true, value: null };
    out[ak] = res.value;
  }

  return { dropped: false, value: out };
}

function walkSanitizeValue(
  value: unknown,
  context: { inMetaOrUrlChange: boolean; inFragment: boolean; inDomEvent: boolean; depth: number },
): SanitizeWalkResult {
  if (context.depth > 64) {
    return { dropped: false, value };
  }

  if (typeof value === 'string') {
    if (containsProxyShareUri(value)) {
      return { dropped: true, value: null };
    }
    if (context.inFragment && hasSensitiveRouteInFragment(value)) {
      return { dropped: true, value: null };
    }
    return { dropped: false, value: sanitizeReplayFallbackText(value) };
  }

  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    for (let i = 0; i < value.length; i += 1) {
      const res = walkSanitizeValue(value[i], {
        ...context,
        depth: context.depth + 1,
      });
      if (res.dropped) return { dropped: true, value: null };
      out[i] = res.value;
    }
    return { dropped: false, value: out };
  }

  if (value && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(src)) {
      if (
        context.inDomEvent &&
        k === 'attributes' &&
        v &&
        typeof v === 'object' &&
        !Array.isArray(v)
      ) {
        const res = sanitizeRrwebAttributesObject(v as Record<string, unknown>, {
          ...context,
          depth: context.depth + 1,
        });
        if (res.dropped) return { dropped: true, value: null };
        out[k] = res.value;
        continue;
      }

      if ((k === 'href' || k === 'url') && typeof v === 'string') {
        const res = sanitizeUrlField(v, context.inMetaOrUrlChange);
        if (res.dropped) return { dropped: true, value: null };
        out[k] = res.value;
        continue;
      }

      const res = walkSanitizeValue(v, {
        ...context,
        depth: context.depth + 1,
      });
      if (res.dropped) return { dropped: true, value: null };
      out[k] = res.value;
    }
    return { dropped: false, value: out };
  }

  return { dropped: false, value };
}

function sanitizeEventItem(event: unknown): SanitizeWalkResult {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return walkSanitizeValue(event, {
      inMetaOrUrlChange: false,
      inFragment: false,
      inDomEvent: false,
      depth: 0,
    });
  }

  const ev = event as Record<string, unknown>;
  const inMetaOrUrlChange = ev.type === 4 || isUrlChangeCustomEvent(ev);
  const inFragment = isFragmentEvent(ev);
  const inDomEvent = ev.type === 2 || ev.type === 3;

  // 对 url-change 若 payload 为纯字符串 URL 也做受禁路由校验
  if (inMetaOrUrlChange && ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data)) {
    const dataRec = ev.data as Record<string, unknown>;
    if (typeof dataRec.payload === 'string') {
      const check = sanitizeUrlField(dataRec.payload, true);
      if (check.dropped) return { dropped: true, value: null };
    }
  }

  return walkSanitizeValue(ev, {
    inMetaOrUrlChange,
    inFragment,
    inDomEvent,
    depth: 0,
  });
}

function isHeatmapPayload(
  input: Record<string, unknown>,
  rawEvents: unknown[] | null,
): boolean {
  if (input.type === 'heatmap') return true;
  if (!rawEvents) return false;
  return rawEvents.some(
    (item) =>
      Boolean(item) &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      ((item as Record<string, unknown>).type === 'click' ||
        (item as Record<string, unknown>).type === 'scroll'),
  );
}

function isDisallowedHeatmapUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return (
    containsProxyShareUri(trimmed) ||
    isSensitiveReplayRoute(trimmed) ||
    hasNonEmptyUrlQuery(trimmed)
  );
}

function sanitizeHeatmapEventUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isDisallowedHeatmapUrl(trimmed)) return null;
  const stripped = stripUrlQueryAndHash(trimmed);
  if (!stripped || isSensitiveReplayRoute(stripped)) return null;
  return sanitizeReplayFallbackText(stripped);
}

function sanitizeHeatmapRecordPayload(
  input: Record<string, unknown>,
  payload: Record<string, unknown>,
  rawEvents: unknown[] | null,
): { action: 'drop' } | { action: 'forward'; body: Record<string, unknown> } {
  // 1. 剥离任意未知字段前，先对整批做代理分享 URI 递归扫描，命中即整批丢弃
  if (containsProxyUriDeep(input)) {
    return { action: 'drop' };
  }

  // 2. 顶层 url/href 命中敏感路由或带非空查询串直接整批丢弃
  if (
    isDisallowedHeatmapUrl(payload.url) ||
    isDisallowedHeatmapUrl(payload.href) ||
    isDisallowedHeatmapUrl(input.url) ||
    isDisallowedHeatmapUrl(input.href)
  ) {
    return { action: 'drop' };
  }

  if (typeof payload.website !== 'string' || !payload.website.trim()) {
    return { action: 'drop' };
  }

  if (!rawEvents || rawEvents.length === 0) {
    return { action: 'drop' };
  }

  // 3. 仅允许闭集 click / scroll 事件与闭集字段白名单，杜绝快照/DOM 属性/文本混入
  const sanitizedEvents: Array<Record<string, unknown>> = new Array(rawEvents.length);
  for (let i = 0; i < rawEvents.length; i += 1) {
    const item = rawEvents[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { action: 'drop' };
    }
    const ev = item as Record<string, unknown>;
    if (ev.type !== 'click' && ev.type !== 'scroll') {
      return { action: 'drop' };
    }
    if (isDisallowedHeatmapUrl(ev.href)) {
      return { action: 'drop' };
    }
    const safeUrl = sanitizeHeatmapEventUrl(ev.url);
    if (!safeUrl) {
      return { action: 'drop' };
    }

    const cleanEvent: Record<string, unknown> = {
      type: ev.type,
      url: safeUrl,
    };
    const numericFields =
      ev.type === 'click'
        ? HEATMAP_CLICK_NUMERIC_FIELDS
        : HEATMAP_SCROLL_NUMERIC_FIELDS;
    for (const field of numericFields) {
      const val = ev[field];
      if (val === undefined) continue;
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return { action: 'drop' };
      }
      cleanEvent[field] = val;
    }

    sanitizedEvents[i] = cleanEvent;
  }

  // 4. 顶层 payload 仅保留 website、events、timestamp
  const cleanPayload: Record<string, unknown> = {
    website: payload.website,
    events: sanitizedEvents,
  };
  if (payload.timestamp !== undefined) {
    if (typeof payload.timestamp !== 'number' || !Number.isFinite(payload.timestamp)) {
      return { action: 'drop' };
    }
    cleanPayload.timestamp = payload.timestamp;
  }

  return {
    action: 'forward',
    body: {
      type: 'heatmap',
      payload: cleanPayload,
    },
  };
}

/**
 * 对完整 `/api/record` 载荷执行服务端深度净化。
 */
export function sanitizeReplayRecordPayload(
  input: Record<string, unknown>,
): { action: 'drop' } | { action: 'forward'; body: Record<string, unknown> } {
  const payload =
    input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)
      ? ({ ...(input.payload as Record<string, unknown>) })
      : null;

  if (!payload) {
    return { action: 'drop' };
  }

  const rawEvents = Array.isArray(payload.events)
    ? payload.events
    : Array.isArray(input.events)
      ? input.events
      : null;

  // 热图批次（type: "heatmap" 或事件数组含 click/scroll）走专用硬丢弃 + 闭集字段白名单净化
  if (isHeatmapPayload(input, rawEvents)) {
    return sanitizeHeatmapRecordPayload(input, payload, rawEvents);
  }

  // 1. 顶层 payload.url / payload.href 校验与剥离 query/hash
  if (typeof payload.url === 'string') {
    const res = sanitizeUrlField(payload.url, true);
    if (res.dropped) return { action: 'drop' };
    payload.url = res.value;
  }
  if (typeof payload.href === 'string') {
    const res = sanitizeUrlField(payload.href, true);
    if (res.dropped) return { action: 'drop' };
    payload.href = res.value;
  }

  if (rawEvents) {
    // 2. 按分片 id 归组拼接预检：防止受禁路由（Meta/url-change/canonical）或代理链接被拆在相邻分片之间；
    //    若完整分片组可解析为 rrweb type:2/type:3 DOM 事件，同步执行属性深度剥离后重新切片写回。
    const fragmentGroups = new Map<
      string,
      Array<{ rawIndex: number; index: number; total: number | null; seq: number; text: string }>
    >();
    let fragSeq = 0;
    for (let i = 0; i < rawEvents.length; i += 1) {
      const item = rawEvents[i];
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        if (isFragmentEvent(rec)) {
          const text = extractFragmentText(rec);
          if (text) {
            const meta = getFragmentMeta(rec);
            const bucket = fragmentGroups.get(meta.id) ?? [];
            bucket.push({
              rawIndex: i,
              index: meta.index,
              total: meta.total,
              seq: fragSeq++,
              text,
            });
            fragmentGroups.set(meta.id, bucket);
          }
        }
      }
    }

    const rewrittenFragmentEvents = new Map<number, Record<string, unknown>>();
    for (const bucket of fragmentGroups.values()) {
      bucket.sort((a, b) => (a.index !== b.index ? a.index - b.index : a.seq - b.seq));
      const joinedFragments = bucket.map((b) => b.text).join('');
      if (
        containsProxyShareUri(joinedFragments) ||
        hasSensitiveRouteInFragment(joinedFragments)
      ) {
        return { action: 'drop' };
      }

      const expectedTotal = bucket[0]?.total;
      if (expectedTotal && expectedTotal === bucket.length) {
        try {
          const parsedFrag = JSON.parse(joinedFragments) as unknown;
          if (
            parsedFrag &&
            typeof parsedFrag === 'object' &&
            !Array.isArray(parsedFrag) &&
            ((parsedFrag as Record<string, unknown>).type === 2 ||
              (parsedFrag as Record<string, unknown>).type === 3)
          ) {
            const cleanedFrag = sanitizeEventItem(parsedFrag);
            if (cleanedFrag.dropped) {
              return { action: 'drop' };
            }
            const serialized = JSON.stringify(cleanedFrag.value);
            const chunkSize = Math.ceil(serialized.length / bucket.length);
            for (let bi = 0; bi < bucket.length; bi += 1) {
              const entry = bucket[bi];
              const slice = serialized.slice(bi * chunkSize, (bi + 1) * chunkSize);
              rewrittenFragmentEvents.set(
                entry.rawIndex,
                cloneFragmentWithText(rawEvents[entry.rawIndex] as Record<string, unknown>, slice),
              );
            }
          }
        } catch {
          // 非完整 JSON 分片跳过结构化解析，保留下方文本级兜底脱敏
        }
      }
    }

    // 3. 逐条深度净化 rrweb 事件
    const sanitizedEvents: unknown[] = new Array(rawEvents.length);
    for (let i = 0; i < rawEvents.length; i += 1) {
      const targetEvent = rewrittenFragmentEvents.get(i) ?? rawEvents[i];
      const res = sanitizeEventItem(targetEvent);
      if (res.dropped) return { action: 'drop' };
      sanitizedEvents[i] = res.value;
    }

    if (Array.isArray(payload.events)) {
      payload.events = sanitizedEvents;
    } else {
      return {
        action: 'forward',
        body: { ...input, payload, events: sanitizedEvents },
      };
    }
  }

  return {
    action: 'forward',
    body: { ...input, payload },
  };
}

export async function handleReplayConfigRequest(
  request: Request,
  websiteId: string,
  configOverride?: UmamiServerConfig | null,
  fetcher: typeof fetch = fetch,
  options?: { forceEnabledForTest?: boolean },
): Promise<Response> {
  if (hasOptOutCookie(request.headers.get('cookie'))) {
    return noStoreJson({ replayEnabled: false }, 200);
  }

  const config = configOverride === undefined ? getUmamiServerConfig() : configOverride;
  if (!config || !websiteId || websiteId !== config.website) {
    return noStoreJson({ error: 'Forbidden' }, 403);
  }

  if (!(UMAMI_REPLAY_INGEST_ENABLED || options?.forceEnabledForTest)) {
    return noStoreJson(
      { enabled: false, replayEnabled: false, heatmapEnabled: false },
      200,
    );
  }

  try {
    const upstreamUrl = `${config.base}/api/websites/${encodeURIComponent(config.website)}/recorder`;
    const res = await fetcher(upstreamUrl, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(REPLAY_PROXY_TIMEOUT_MS),
    });

    if (!res.ok) {
      return noStoreJson({ replayEnabled: false }, 502);
    }

    const json = await res.json();
    return NextResponse.json(json, {
      status: 200,
      headers: {
        'Cache-Control': 'public, max-age=60',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  } catch {
    return noStoreJson({ replayEnabled: false }, 502);
  }
}

export async function handleReplayRecordRequest(
  request: Request,
  configOverride?: UmamiServerConfig | null,
  fetcher: typeof fetch = fetch,
  options?: { skipRateLimit?: boolean; forceEnabledForTest?: boolean },
): Promise<Response> {
  if (!(UMAMI_REPLAY_INGEST_ENABLED || options?.forceEnabledForTest)) {
    return noStoreEmpty(204);
  }

  if (hasOptOutCookie(request.headers.get('cookie'))) {
    return noStoreEmpty(204);
  }

  const cacheHeader = sanitizeCacheHeader(request.headers.get('x-umami-cache'));
  if (!cacheHeader) {
    return noStoreJson({ error: 'Missing x-umami-cache header' }, 400);
  }

  if (!options?.skipRateLimit) {
    const bucketKey = `umami-replay:${getRateLimitIdentity(request.headers)}`;
    const rate = checkRateLimit(bucketKey, REPLAY_RATE_LIMIT_PER_MIN, REPLAY_RATE_WINDOW_MS);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'Too many requests' },
        {
          status: 429,
          headers: {
            'Cache-Control': 'no-store',
            'Retry-After': String(rate.retryAfterSec),
            'X-Content-Type-Options': 'nosniff',
            'X-Robots-Tag': 'noindex, nofollow',
          },
        },
      );
    }
  }

  let rawText: string | null;
  try {
    rawText = await readBodyLimited(request, MAX_REPLAY_RECORD_BYTES);
  } catch {
    return noStoreJson({ error: 'Invalid payload' }, 400);
  }
  if (rawText === null) {
    return noStoreJson({ error: 'Payload too large' }, 413);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return noStoreJson({ error: 'Invalid payload' }, 400);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return noStoreJson({ error: 'Invalid payload' }, 400);
  }

  const bodyObj = parsed as Record<string, unknown>;
  const payloadObj =
    bodyObj.payload && typeof bodyObj.payload === 'object' && !Array.isArray(bodyObj.payload)
      ? (bodyObj.payload as Record<string, unknown>)
      : null;

  const config = configOverride === undefined ? getUmamiServerConfig() : configOverride;
  if (!config || !payloadObj || payloadObj.website !== config.website) {
    return noStoreJson({ error: 'Forbidden' }, 403);
  }

  const sanitized = sanitizeReplayRecordPayload(bodyObj);
  if (sanitized.action === 'drop') {
    return noStoreJson({ ok: true, dropped: true }, 200);
  }

  try {
    const res = await fetcher(`${config.base}/api/record`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-umami-cache': cacheHeader,
        'user-agent': request.headers.get('user-agent') || '',
      },
      body: JSON.stringify(sanitized.body),
      signal: AbortSignal.timeout(REPLAY_PROXY_TIMEOUT_MS),
    });

    if (!res.ok) {
      return noStoreJson({ ok: false }, 502);
    }
    return noStoreJson({ ok: true }, 200);
  } catch {
    return noStoreJson({ ok: false }, 502);
  }
}
