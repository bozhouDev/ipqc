import crypto from 'node:crypto';
import { z } from 'zod';
import { parseIp } from '@/lib/datasets/ip-utils';
import { readLimitedRequestBody, toPublicCliSession } from '@/lib/server/cli-session-helpers';
import { queryIpReport } from '@/lib/server/ip-service';
import {
  checkRateLimit,
  extractClientIp,
  getRateLimitIdentity,
  jsonNoStore,
  resolveSiteOrigin,
} from '@/lib/server/security';
import { getStorage, type StoredCliSession } from '@/lib/server/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SESSION_TTL_MS = 2 * 60 * 1000; // 2 分钟有效
const TOKEN_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function generateShortToken(len = 8): string {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  }
  return out;
}

const createBodySchema = z
  .object({
    browserIp: z.string().max(64).optional().nullable(),
    browserCountry: z.string().max(32).optional().nullable(),
  })
  .optional();

export async function POST(request: Request) {
  const callerKey = getRateLimitIdentity(request.headers);
  const limit = checkRateLimit(`api:cli-session:create:${callerKey}`, 20, 60_000);
  if (!limit.allowed) {
    return jsonNoStore(
      { error: '创建联动令牌过于频繁，请稍后再试' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } }
    );
  }

  const bodyRead = await readLimitedRequestBody(request, 1024);
  if (!bodyRead.ok) {
    return jsonNoStore({ error: bodyRead.error }, { status: bodyRead.status });
  }

  let parsedBody: z.infer<typeof createBodySchema>;
  try {
    parsedBody = bodyRead.text ? createBodySchema.parse(JSON.parse(bodyRead.text)) : undefined;
  } catch {
    return jsonNoStore({ error: '请求体 JSON 格式无效' }, { status: 400 });
  }

  const extracted = extractClientIp(request.headers);
  const browserIpParsed = parsedBody?.browserIp
    ? parseIp(parsedBody.browserIp)
    : null;
  const finalBrowserParsed =
    (browserIpParsed && !browserIpParsed.isPrivate ? browserIpParsed : null) ??
    (!extracted.parsed.isPrivate ? extracted.parsed : null);
  const finalBrowserIp = finalBrowserParsed?.normalized ?? null;
  const offlineBrowserReport = finalBrowserParsed
    ? await queryIpReport(finalBrowserParsed, { offlineOnly: true })
    : null;
  const browserCountryCode =
    offlineBrowserReport?.geo.primary.countryCode ??
    (!extracted.parsed.isPrivate ? (extracted.cfCountry ?? null) : null);

  const now = Date.now();
  const session: StoredCliSession = {
    token: generateShortToken(8),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + SESSION_TTL_MS,
    browserIp: finalBrowserIp,
    browserCountry:
      parsedBody?.browserCountry ??
      offlineBrowserReport?.geo.primary.countryName ??
      browserCountryCode ??
      null,
    browserAsn: offlineBrowserReport?.asn.asn ?? null,
    browserCountryCode,
    cliIp: null,
    cliCountry: null,
    cliAsn: null,
    cliAsnNumber: null,
    cliCountryCode: null,
    cliScore: null,
    cliIpType: null,
    cliUserAgent: null,
    cliHitAt: null,
    cliDeep: null,
    mobileSync: null,
  };

  await getStorage().saveCliSession(session);
  const siteOrigin = resolveSiteOrigin(request);
  return jsonNoStore(toPublicCliSession(session, siteOrigin), { status: 201 });
}

export async function GET(request: Request) {
  const callerKey = getRateLimitIdentity(request.headers);
  const pollLimit = checkRateLimit(`api:cli-session:poll:${callerKey}`, 90, 60_000);
  if (!pollLimit.allowed) {
    return jsonNoStore(
      { error: '会话查询过于频繁，请稍后再试' },
      { status: 429, headers: { 'Retry-After': String(pollLimit.retryAfterSec) } },
    );
  }

  const url = new URL(request.url);
  const token = url.searchParams.get('t')?.trim().toLowerCase();
  if (!token || !/^[a-z0-9]{6,16}$/.test(token)) {
    const missLimit = checkRateLimit(`api:cli-session:miss:${callerKey}`, 20, 60_000);
    if (!missLimit.allowed) {
      return jsonNoStore(
        { error: '无效查询过于频繁，请稍后再试' },
        { status: 429, headers: { 'Retry-After': String(missLimit.retryAfterSec) } },
      );
    }
    return jsonNoStore({ error: '缺少或无效的会话令牌参数 t' }, { status: 400 });
  }

  const session = await getStorage().getCliSession(token);
  if (!session) {
    const missLimit = checkRateLimit(`api:cli-session:miss:${callerKey}`, 20, 60_000);
    if (!missLimit.allowed) {
      return jsonNoStore(
        { error: '无效查询过于频繁，请稍后再试' },
        { status: 429, headers: { 'Retry-After': String(missLimit.retryAfterSec) } },
      );
    }
    return jsonNoStore({ error: '会话令牌不存在或已过期' }, { status: 404 });
  }

  const siteOrigin = resolveSiteOrigin(request);
  return jsonNoStore(toPublicCliSession(session, siteOrigin));
}
