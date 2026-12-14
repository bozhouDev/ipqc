import { NextResponse } from 'next/server';
import { computeBlendedPercentile } from '@/lib/scoring/network-boost-rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 完全零隐私的进程内匿名分桶统计（仅存 0–100 整数分桶计数与总次）：
 * - 严禁读取或记录 IP、Cookie、User-Agent 或任何设备/网络标识；
 * - 冷启动阶段由先验参考分布兜底，随匿名样本累积平滑演进至全站实测分布。
 */
const scoreBuckets = new Array<number>(101).fill(0);
let totalSamples = 0;

const MAX_BODY_BYTES = 256;

const RESPONSE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
} as const;

type ReadBodyResult =
  | { ok: true; text: string }
  | { ok: false; status: 400 | 413; error: string };

async function readBodyLimited(request: Request, maxBytes: number): Promise<ReadBodyResult> {
  const rawContentLength = request.headers.get('content-length');
  if (rawContentLength !== null && rawContentLength.trim() !== '') {
    const trimmed = rawContentLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, status: 400, error: 'Invalid Content-Length header.' };
    }
    const declared = Number(trimmed);
    if (!Number.isSafeInteger(declared) || declared > maxBytes) {
      return { ok: false, status: 413, error: `Payload too large (max ${maxBytes} bytes).` };
    }
  }

  if (!request.body) {
    return { ok: true, text: '' };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, error: `Payload too large (max ${maxBytes} bytes).` };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

function jsonResponse(payload: unknown, status: number): NextResponse {
  return NextResponse.json(payload, {
    status,
    headers: RESPONSE_HEADERS,
  });
}

export async function GET(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const rawScore = searchParams.get('score');
  if (rawScore === null || rawScore.trim() === '') {
    return jsonResponse({ error: 'Missing or invalid score query parameter (0-100).' }, 400);
  }

  const parsed = Number(rawScore);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return jsonResponse({ error: 'Invalid score: expected finite number between 0 and 100.' }, 400);
  }

  return jsonResponse(computeBlendedPercentile(parsed, scoreBuckets, totalSamples), 200);
}

export async function POST(request: Request): Promise<NextResponse> {
  let rawText: string;
  try {
    const readResult = await readBodyLimited(request, MAX_BODY_BYTES);
    if (!readResult.ok) {
      return jsonResponse({ error: readResult.error }, readResult.status);
    }
    rawText = readResult.text;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: 'Invalid payload: expected JSON object with integer score.' }, 400);
  }

  const score = (body as { score?: unknown }).score;
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100) {
    return jsonResponse({ error: 'Invalid score: expected integer between 0 and 100.' }, 400);
  }

  if (totalSamples < Number.MAX_SAFE_INTEGER) {
    scoreBuckets[score] += 1;
    totalSamples += 1;
  }

  return jsonResponse(computeBlendedPercentile(score, scoreBuckets, totalSamples), 200);
}
