import crypto from 'node:crypto';
import { z } from 'zod';
import { parseIp, resolveCliEgressRelation } from '@/lib/datasets/ip-utils';
import { ANTHROPIC_DIRECT_CHECK_CMD, queryIpReport } from '@/lib/server/ip-service';
import {
  checkRateLimit,
  extractClientIp,
  getRateLimitIdentity,
  jsonNoStore,
  resolveSiteOrigin,
} from '@/lib/server/security';
import { getStorage, type StoredCliSession } from '@/lib/server/storage';
import type { CliSession } from '@/types/ipqc';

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

function toPublicSession(s: StoredCliSession, siteOrigin: string): CliSession {
  const expired = Date.now() > s.expiresAt;
  const status: CliSession['status'] = s.cliIp
    ? 'matched'
    : expired
      ? 'expired'
      : 'waiting';
  const egressRelation = resolveCliEgressRelation({
    browserIp: s.browserIp,
    cliIp: s.cliIp,
    browserAsn: s.browserAsn,
    cliAsn: s.cliAsnNumber,
    browserCountryCode: s.browserCountryCode,
    cliCountryCode: s.cliCountryCode,
  });
  const isSameEgress =
    egressRelation === 'exact'
      ? true
      : egressRelation === 'unknown'
        ? null
        : false;

  return {
    token: s.token,
    createdAt: s.createdAt,
    expiresAt: new Date(s.expiresAt).toISOString(),
    status,
    browserIp: s.browserIp,
    browserCountry: s.browserCountry,
    browserAsn: s.browserAsn ?? null,
    browserCountryCode: s.browserCountryCode ?? null,
    cliIp: s.cliIp,
    cliCountry: s.cliCountry,
    cliAsn: s.cliAsn,
    cliAsnNumber: s.cliAsnNumber ?? null,
    cliCountryCode: s.cliCountryCode ?? null,
    cliScore: s.cliScore,
    cliIpType: s.cliIpType,
    cliUserAgent: s.cliUserAgent,
    cliHitAt: s.cliHitAt,
    isSameEgress,
    egressRelation,
    command: `curl -s "${siteOrigin}/cli?t=${s.token}"`,
    anthropicCommand: ANTHROPIC_DIRECT_CHECK_CMD,
  };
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

  let parsedBody: z.infer<typeof createBodySchema>;
  try {
    const text = await request.text();
    parsedBody = text ? createBodySchema.parse(JSON.parse(text)) : undefined;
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
  };

  await getStorage().saveCliSession(session);
  const siteOrigin = resolveSiteOrigin(request);
  return jsonNoStore(toPublicSession(session, siteOrigin), { status: 201 });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get('t')?.trim().toLowerCase();
  if (!token || !/^[a-z0-9]{6,16}$/.test(token)) {
    return jsonNoStore({ error: '缺少或无效的会话令牌参数 t' }, { status: 400 });
  }

  const session = await getStorage().getCliSession(token);
  if (!session) {
    return jsonNoStore({ error: '会话令牌不存在或已过期' }, { status: 404 });
  }

  const siteOrigin = resolveSiteOrigin(request);
  return jsonNoStore(toPublicSession(session, siteOrigin));
}
