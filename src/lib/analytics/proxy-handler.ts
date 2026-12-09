import { NextResponse } from 'next/server';
import { hasOptOutCookie } from './opt-out';
import { cleanUmamiBody, MAX_BODY_BYTES } from './payload';
import {
  extractUmamiClientIp,
  getUmamiServerConfig,
  type UmamiServerConfig,
} from './umami-server';

const MAX_CACHE_LENGTH = 1000;
const RELAY_TIMEOUT_MS = 3000;

async function readBodyLimited(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > maxBytes) return null;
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

function pickCache(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const cache = (input as Record<string, unknown>).cache;
  return typeof cache === 'string' && cache.length > 0 && cache.length <= MAX_CACHE_LENGTH
    ? cache
    : undefined;
}

export async function handleUmamiProxyRequest(
  request: Request,
  configOverride?: UmamiServerConfig | null,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (hasOptOutCookie(request.headers.get('cookie'))) {
    return new NextResponse(null, { status: 204 });
  }

  let rawText: string | null;
  try {
    rawText = await readBodyLimited(request, MAX_BODY_BYTES);
  } catch {
    return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
  }
  if (rawText === null) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
  }

  const config = configOverride === undefined ? getUmamiServerConfig() : configOverride;
  const body = cleanUmamiBody(parsed, config?.website ?? 'unconfigured');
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

  const cache = pickCache(parsed);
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
    if (nextCache) {
      return NextResponse.json({ cache: nextCache });
    }
  } catch {
    // 统计失败不影响用户业务
  }

  return new NextResponse(null, { status: 204 });
}
