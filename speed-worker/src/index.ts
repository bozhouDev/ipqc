/**
 * IPQC 自建零流量费测速边缘节点（Cloudflare Worker）
 *
 * 零第三方运行时依赖，仅提供 3 个只读/丢弃式无状态接口：
 * - GET  /ping           -> 200 "ok"（2 字节），用于同节点空闲延迟基线与并发高负载 ping
 * - GET  /down?bytes=N   -> 流式输出不可压缩随机字节（0 <= N <= 8,388,608，防压缩作弊、低 CPU/内存开销）
 * - POST /up             -> 流式接收并直接丢弃请求体（上限 4,194,304 字节，超限立刻 413 断开防刷）
 *
 * 安全防护：
 * - 严格 Origin 白名单 CORS（环境变量 ALLOWED_ORIGINS 可覆盖），非白名单 Origin 一律返回 403；
 * - OPTIONS 预检仅放行白名单 Origin；
 * - 不记录公网 IP，不持久化任何业务数据，不产生额外带宽计费（Cloudflare Workers 免费/基础套餐出站零流量费）。
 */

export const MAX_DOWN_BYTES = 8 * 1024 * 1024; // 8,388,608 bytes (8 MiB)
export const MAX_UP_BYTES = 4 * 1024 * 1024; // 4,194,304 bytes (4 MiB)
export const CHUNK_SIZE = 64 * 1024; // 65,536 bytes (crypto.getRandomValues 单次上限)

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://ipqc.cc',
  'https://www.ipqc.cc',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
] as const;

export interface SpeedWorkerEnv {
  ALLOWED_ORIGINS?: string;
}

export interface SpeedWorkerRequest extends Request {
  cf?: {
    colo?: string;
  };
}

let seedChunk64K: Uint8Array | null = null;
let seedWords16K: Uint32Array | null = null;

function getRandomSeed64K(): { bytes: Uint8Array; words: Uint32Array } {
  if (!seedChunk64K || !seedWords16K) {
    const buf = new Uint8Array(CHUNK_SIZE);
    crypto.getRandomValues(buf);
    seedChunk64K = buf;
    seedWords16K = new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  }
  return { bytes: seedChunk64K, words: seedWords16K };
}

function parseStrictOrigin(raw: string, allowTrailingSlash = false): string | null {
  const trimmed = allowTrailingSlash ? raw.trim().replace(/\/+$/, '') : raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return null;
  }
  if (trimmed !== parsed.origin) {
    return null;
  }
  return parsed.origin;
}

export function parseAllowedOrigins(raw?: string): Set<string> {
  const source =
    typeof raw === 'string' && raw.trim().length > 0
      ? raw.split(',')
      : [...DEFAULT_ALLOWED_ORIGINS];
  const allowed = new Set<string>();
  for (const item of source) {
    const normalized = parseStrictOrigin(item, true);
    if (normalized) allowed.add(normalized);
  }
  return allowed;
}

function resolveColo(request: SpeedWorkerRequest): string {
  const raw = request.cf?.colo;
  if (typeof raw === 'string' && /^[A-Za-z0-9_-]{2,16}$/.test(raw.trim())) {
    return raw.trim().toUpperCase();
  }
  return 'EDGE';
}

function createBaseHeaders(colo: string, allowedOrigin: string | null): Headers {
  const headers = new Headers({
    'Cache-Control': 'no-store, no-transform',
    'Timing-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'X-Edge-Colo, Content-Length',
    'X-Edge-Colo': colo,
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Origin',
  });
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
  }
  return headers;
}

function jsonResponse(
  payload: Record<string, unknown>,
  status: number,
  colo: string,
  allowedOrigin: string | null,
): Response {
  const headers = createBaseHeaders(colo, allowedOrigin);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(payload), { status, headers });
}

function parseDownBytesParam(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_DOWN_BYTES) {
    return null;
  }
  return value;
}

function buildRandomStream(totalBytes: number): ReadableStream<Uint8Array> {
  const { bytes: seedBytes, words: seedWords } = getRandomSeed64K();
  const totalWords = seedWords.length; // 16384 (2^14)
  let remaining = totalBytes;
  let chunkIndex = 0;
  let mask = ((Date.now() ^ (totalBytes * 2654435761)) >>> 0) || 0x9e3779b9;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (remaining <= 0) {
        controller.close();
        return;
      }
      const take = Math.min(CHUNK_SIZE, remaining);
      const out = new Uint8Array(take);
      const wordCount = take >>> 2;
      // 每块先做一次 xorshift32 与质数旋转偏移，确保相邻 64KB 块的任意字节位置均无周期重复
      mask ^= mask << 13;
      mask ^= mask >>> 17;
      mask ^= mask << 5;
      mask = (mask + 0x7f4a7c15 + chunkIndex * 1013904223) >>> 0;
      const wordOffset = (chunkIndex * 257) & (totalWords - 1);
      chunkIndex += 1;

      if (wordCount > 0) {
        const outWords = new Uint32Array(out.buffer, out.byteOffset, wordCount);
        let state = mask;
        for (let i = 0; i < wordCount; i += 1) {
          state = (state + 0x9e3779b9) | 0;
          outWords[i] = (seedWords[(i + wordOffset) & (totalWords - 1)] ^ state) >>> 0;
        }
        mask = state >>> 0;
      }

      const byteOffset = (wordOffset << 2) & (CHUNK_SIZE - 1);
      for (let i = wordCount << 2; i < take; i += 1) {
        mask = (mask + 0x9e3779b9) | 0;
        out[i] = seedBytes[(i + byteOffset) & (CHUNK_SIZE - 1)] ^ (mask & 0xff);
      }

      remaining -= take;
      controller.enqueue(out);
      if (remaining <= 0) {
        controller.close();
      }
    },
  });
}

async function handleUpload(
  request: SpeedWorkerRequest,
  colo: string,
  allowedOrigin: string | null,
): Promise<Response> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null && contentLengthHeader.trim() !== '') {
    if (!/^\d+$/.test(contentLengthHeader.trim())) {
      return jsonResponse(
        { ok: false, error: 'Invalid Content-Length header' },
        400,
        colo,
        allowedOrigin,
      );
    }
    const declaredLength = Number(contentLengthHeader.trim());
    if (!Number.isSafeInteger(declaredLength) || declaredLength > MAX_UP_BYTES) {
      return jsonResponse(
        {
          ok: false,
          error: `Payload too large (max ${MAX_UP_BYTES} bytes)`,
          maxBytes: MAX_UP_BYTES,
        },
        413,
        colo,
        allowedOrigin,
      );
    }
  }

  let receivedBytes = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          receivedBytes += value.byteLength;
          if (receivedBytes > MAX_UP_BYTES) {
            await reader.cancel().catch(() => {});
            return jsonResponse(
              {
                ok: false,
                error: `Payload too large (max ${MAX_UP_BYTES} bytes)`,
                maxBytes: MAX_UP_BYTES,
              },
              413,
              colo,
              allowedOrigin,
            );
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  return jsonResponse({ ok: true, receivedBytes, colo }, 200, colo, allowedOrigin);
}

export async function handleSpeedRequest(
  request: SpeedWorkerRequest,
  env: SpeedWorkerEnv = {},
): Promise<Response> {
  const colo = resolveColo(request);
  const allowedSet = parseAllowedOrigins(env.ALLOWED_ORIGINS);
  const originHeader = request.headers.get('origin');
  const parsedOrigin = originHeader !== null ? parseStrictOrigin(originHeader, false) : null;
  const allowedOrigin =
    parsedOrigin !== null && allowedSet.has(parsedOrigin) ? parsedOrigin : null;

  // 非白名单 Origin（含格式非法、带凭据/路径或空值）一律返回 403 防盗刷
  if (originHeader !== null && allowedOrigin === null) {
    return jsonResponse({ ok: false, error: 'Origin not allowed' }, 403, colo, null);
  }

  const method = request.method.toUpperCase();

  // OPTIONS 预检仅放行白名单 Origin
  if (method === 'OPTIONS') {
    if (!allowedOrigin) {
      return jsonResponse({ ok: false, error: 'Origin required for preflight' }, 403, colo, null);
    }
    const headers = createBaseHeaders(colo, allowedOrigin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type');
    headers.set('Access-Control-Max-Age', '86400');
    return new Response(null, { status: 204, headers });
  }

  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (pathname === '/ping') {
    if (method !== 'GET') {
      return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, colo, allowedOrigin);
    }
    const headers = createBaseHeaders(colo, allowedOrigin);
    headers.set('Content-Type', 'text/plain; charset=utf-8');
    headers.set('Content-Length', '2');
    return new Response('ok', { status: 200, headers });
  }

  if (pathname === '/down') {
    if (!allowedOrigin) {
      return jsonResponse({ ok: false, error: 'Origin required' }, 403, colo, null);
    }
    if (method !== 'GET') {
      return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, colo, allowedOrigin);
    }
    const bytes = parseDownBytesParam(url.searchParams.get('bytes'));
    if (bytes === null) {
      return jsonResponse(
        {
          ok: false,
          error: `bytes must be an integer between 0 and ${MAX_DOWN_BYTES}`,
          maxBytes: MAX_DOWN_BYTES,
        },
        400,
        colo,
        allowedOrigin,
      );
    }
    const headers = createBaseHeaders(colo, allowedOrigin);
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Length', String(bytes));
    if (bytes === 0) {
      return new Response(null, { status: 200, headers });
    }
    return new Response(buildRandomStream(bytes), { status: 200, headers });
  }

  if (pathname === '/up') {
    if (!allowedOrigin) {
      return jsonResponse({ ok: false, error: 'Origin required' }, 403, colo, null);
    }
    if (method !== 'POST') {
      return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, colo, allowedOrigin);
    }
    return handleUpload(request, colo, allowedOrigin);
  }

  return jsonResponse({ ok: false, error: 'Not found' }, 404, colo, allowedOrigin);
}

const speedWorker = {
  async fetch(request: SpeedWorkerRequest, env: SpeedWorkerEnv): Promise<Response> {
    return handleSpeedRequest(request, env);
  },
};

export default speedWorker;
