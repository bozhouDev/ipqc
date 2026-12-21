import { NextResponse } from 'next/server';
import { cleanUmamiErrorBody, MAX_ERROR_BODY_BYTES } from './error-sanitize';
import { UMAMI_ERROR_INGEST_ENABLED } from './ingest-flags';
import { hasOptOutCookie } from './opt-out';
import { cleanUmamiBody, MAX_BODY_BYTES } from './payload';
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

  if (!config) {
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
