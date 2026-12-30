import { NextResponse } from 'next/server';
import { cleanUmamiErrorBody, MAX_ERROR_BODY_BYTES } from './error-sanitize';
import { executeIdempotentRelay } from './idempotency';
import { UMAMI_ERROR_INGEST_ENABLED } from './ingest-flags';
import { hasOptOutCookie } from './opt-out';
import {
  cleanUmamiBody,
  extractDedupeKey,
  isPromoAbDiagEventName,
  isPromoAbEventName,
  isRetentionDiagEventName,
  isRetentionEventName,
  MAX_BODY_BYTES,
  validatePromoAbDiagEventData,
  validatePromoAbEventData,
  validateRetentionDiagEventData,
  validateRetentionEventData,
  type UmamiScalar,
} from './payload';
import {
  extractUmamiClientIp,
  getUmamiServerConfig,
  type UmamiServerConfig,
} from './umami-server';

export { UMAMI_ERROR_INGEST_ENABLED } from './ingest-flags';

const MAX_CACHE_LENGTH = 1000;
const RELAY_TIMEOUT_MS = 3000;

async function readBodyLimited(
  request: Request,
  maxBytes: number,
): Promise<{ text: string; byteLength: number } | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > maxBytes) return null;
  if (!request.body) return { text: '', byteLength: 0 };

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
  return { text: new TextDecoder().decode(merged), byteLength: total };
}

function sanitizeCacheToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_CACHE_LENGTH || /[\r\n]/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function pickCache(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  return sanitizeCacheToken((input as Record<string, unknown>).cache);
}

export async function handleUmamiProxyRequest(
  request: Request,
  configOverride?: UmamiServerConfig | null,
  fetcher: typeof fetch = fetch,
  options?: { forceEnabledForTest?: boolean },
): Promise<Response> {
  if (hasOptOutCookie(request.headers.get('cookie'))) {
    return new NextResponse(null, { status: 204 });
  }

  let bodyRead: { text: string; byteLength: number } | null;
  try {
    bodyRead = await readBodyLimited(request, MAX_ERROR_BODY_BYTES);
  } catch {
    return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
  }
  if (bodyRead === null) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyRead.text);
  } catch {
    if (bodyRead.byteLength > MAX_BODY_BYTES) {
      return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
    }
    return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
  }

  const isErrorType =
    Boolean(parsed) &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    (parsed as Record<string, unknown>).type === 'error';

  // Phase 1/2 急停开关：默认停采 JS 报错通道，立即返回 204（no-store）且绝不转发上游；
  // 开启后经 cleanUmamiErrorBody 强制执行闭集白名单重映射，绝不放行任何原始异常文案；
  // 普通 type: 'event'（PV 与转化漏斗事件）不受影响。
  if (isErrorType && !(UMAMI_ERROR_INGEST_ENABLED || options?.forceEnabledForTest)) {
    return new NextResponse(null, {
      status: 204,
      headers: {
        'Cache-Control': 'no-store',
      },
    });
  }

  // 非 error 上报（event）维持 4 KB 硬上限；error 上报允许至 48 KB
  if (!isErrorType && bodyRead.byteLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  }

  const config = configOverride === undefined ? getUmamiServerConfig() : configOverride;
  const targetWebsite = config?.website ?? 'unconfigured';
  const body = isErrorType
    ? cleanUmamiErrorBody(parsed, targetWebsite)
    : cleanUmamiBody(parsed, targetWebsite);
  if (!body) {
    return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
  }

  const dedupeKey = !isErrorType ? extractDedupeKey(parsed) : null;
  const eventPayloadRecord = !isErrorType ? (body.payload as Record<string, unknown>) : null;
  const eventName = eventPayloadRecord?.name;
  const isRetentionEvent = !isErrorType && isRetentionEventName(eventName);
  const isRetentionDiagEvent = !isErrorType && isRetentionDiagEventName(eventName);
  const isPromoAbEvent = !isErrorType && isPromoAbEventName(eventName);
  const isPromoAbDiagEvent = !isErrorType && isPromoAbDiagEventName(eventName);

  // 闭环 B05：留存事件强制要求合法 dedupe_key 与闭集字段，缺键或错键直接 400 拒收，绝不落入普通事件路径
  if (isRetentionEvent) {
    const cleanedData = eventPayloadRecord?.data as Record<string, UmamiScalar> | undefined;
    if (!dedupeKey || !validateRetentionEventData(eventName, cleanedData)) {
      return NextResponse.json(
        { ok: false, confirmed: false, error: 'invalid_retention_event' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
  }

  // 匿名投递诊断事件 retention_diag 同样强制闭集字段与短期 dedupe_key（闭环 B02/B06：显式 200 确认，不把 204 当成功）
  if (isRetentionDiagEvent) {
    const cleanedData = eventPayloadRecord?.data as Record<string, UmamiScalar> | undefined;
    if (!dedupeKey || !validateRetentionDiagEventData(cleanedData)) {
      return NextResponse.json(
        { ok: false, confirmed: false, error: 'invalid_retention_diag_event' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
  }

  // 商业变现实验 v3 事件（promo_ab_enroll / promo_ab_outcome）：强制顶层短期 dedupe_key 与严格闭集字段（闭环 Codex P0-3 / P0-4）
  if (isPromoAbEvent) {
    const cleanedData = eventPayloadRecord?.data as Record<string, UmamiScalar> | undefined;
    if (!dedupeKey || !validatePromoAbEventData(eventName, cleanedData)) {
      return NextResponse.json(
        { ok: false, confirmed: false, error: 'invalid_promo_ab_event' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
  }

  if (isPromoAbDiagEvent) {
    const cleanedData = eventPayloadRecord?.data as Record<string, UmamiScalar> | undefined;
    if (!dedupeKey || !validatePromoAbDiagEventData(cleanedData)) {
      return NextResponse.json(
        { ok: false, confirmed: false, error: 'invalid_promo_ab_diag_event' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
  }

  if (!config) {
    if (dedupeKey || isRetentionEvent || isRetentionDiagEvent || isPromoAbEvent || isPromoAbDiagEvent) {
      return NextResponse.json(
        { ok: false, confirmed: false, error: 'analytics_unconfigured' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return new NextResponse(null, { status: 204 });
  }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': request.headers.get('user-agent') || '',
  };
  const clientIp = extractUmamiClientIp(request.headers);
  if (clientIp) headers['x-pw-client-ip'] = clientIp;

  const headerCache = sanitizeCacheToken(request.headers.get('x-umami-cache'));
  const bodyCache = pickCache(parsed);
  const cache = headerCache ?? bodyCache;
  if (cache) headers['x-umami-cache'] = cache;

  // 一次性留存计数事件（带 dedupe_key）：
  // 1. cleanUmamiBody 已彻底剥离 dedupe_key，绝不进入 Umami 或长期日志；
  // 2. 上游严格仅认精确 HTTP 200 + 合法非空 JSON 体（204 / 201 / 空体绝不算确认！）；
  // 3. 超时/异常/非 200 落入 unknown_upstream，10m 内同键重试绝不再次盲发上游（防上游双写）！
  if (dedupeKey) {
    const outcome = await executeIdempotentRelay(dedupeKey, async () => {
      const res = await fetcher(`${config.base}/api/send`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
      });
      if (res.status !== 200) return { confirmed: false };
      const upstream = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
        return { confirmed: false };
      }
      // 闭环 B05：显式失败体一律优先拒认，仅接受 Umami 明确成功结构（cache / sessionId / ok:true）
      if (
        upstream.ok === false ||
        upstream.success === false ||
        upstream.error != null ||
        upstream.status === 'error'
      ) {
        return { confirmed: false };
      }
      const nextCache = pickCache(upstream);
      const hasSessionAck =
        typeof upstream.sessionId === 'string' && upstream.sessionId.trim().length > 0;
      const hasExplicitSuccess = Boolean(nextCache) || hasSessionAck || upstream.ok === true;
      if (!hasExplicitSuccess) return { confirmed: false };
      return { confirmed: true, ...(nextCache ? { cache: nextCache } : {}) };
    });

    if (outcome.status === 'confirmed') {
      return NextResponse.json(
        {
          ok: true,
          confirmed: true,
          deduplicated: outcome.deduplicated,
          ...(outcome.cache ? { cache: outcome.cache } : {}),
        },
        {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    }
    return NextResponse.json(
      {
        ok: false,
        confirmed: false,
        uncertain: true,
        deduplicated: outcome.deduplicated,
        error: 'upstream_unconfirmed',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const res = await fetcher(`${config.base}/api/send`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    const upstream = (await res.json().catch(() => null)) as { cache?: unknown } | null;
    const nextCache = pickCache(upstream);
    if (res.ok && nextCache) {
      return NextResponse.json({ ok: true, cache: nextCache });
    }
    if (isErrorType && res.ok) {
      return NextResponse.json({ ok: true });
    }
  } catch {
    // 统计失败不影响用户业务
  }

  return new NextResponse(null, { status: 204 });
}
