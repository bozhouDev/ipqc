import { extractUmamiClientIp, sendUmamiServerEvent } from '@/lib/analytics/umami-server';
import { buildCliSessionSyncPayload } from '@/lib/analytics/workbench-events';
import { parseIp, resolveCliEgressRelation } from '@/lib/datasets/ip-utils';
import {
  parseSafeEnvNames,
  parseSafeTraceSnippet,
  parseTriBool,
  readLimitedRequestBody,
  sanitizeColo,
  sanitizeCountryCode,
  sanitizePublicIp,
} from '@/lib/server/cli-session-helpers';
import { queryIpReport } from '@/lib/server/ip-service';
import {
  checkRateLimit,
  extractClientIp,
  getRateLimitIdentity,
  jsonNoStore,
  textNoStore,
} from '@/lib/server/security';
import { getStorage } from '@/lib/server/storage';
import type { CliDeepReport, MobileSyncReport } from '@/types/ipqc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TOKEN_RE = /^[a-z0-9]{6,16}$/;
const MAX_BODY_BYTES = 2048;

function parseReportBody(
  raw: string,
  contentType: string,
): Record<string, unknown> | null {
  try {
    if (!raw.trim()) return {};
    if (contentType.includes('application/json')) {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    }
    const params = new URLSearchParams(raw);
    const out: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  } catch {
    return null;
  }
}

function wantsPlainText(request: Request): boolean {
  const accept = (request.headers.get('accept') || '').toLowerCase();
  if (accept.includes('application/json')) return false;
  const ua = (request.headers.get('user-agent') || '').toLowerCase();
  return /^(?:curl|wget|httpie|xh|mozilla\/5\.0.*powershell|powershell)/i.test(ua);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const callerKey = getRateLimitIdentity(request.headers);
  const limit = checkRateLimit(`api:cli-session:report:${callerKey}`, 30, 60_000);
  if (!limit.allowed) {
    return jsonNoStore(
      { error: '回传频率过高，请稍后再试' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } },
    );
  }

  const { token: rawToken } = await context.params;
  const token = rawToken?.trim().toLowerCase();
  if (!token || !TOKEN_RE.test(token)) {
    return jsonNoStore({ error: '无效的会话令牌' }, { status: 400 });
  }

  const bodyRead = await readLimitedRequestBody(request, MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    return jsonNoStore({ error: bodyRead.error }, { status: bodyRead.status });
  }

  const storage = getStorage();
  const existing = await storage.getCliSession(token);
  if (!existing) {
    return jsonNoStore({ error: '会话令牌不存在或已过期，请回网页刷新令牌' }, { status: 404 });
  }

  const ct = (request.headers.get('content-type') || '').toLowerCase();
  const body = parseReportBody(bodyRead.text, ct);
  if (!body) {
    return jsonNoStore({ error: '回传载荷格式无效' }, { status: 400 });
  }

  const extracted = extractClientIp(request.headers);
  const channel = typeof body.channel === 'string' ? body.channel.trim().toLowerCase() : 'cli';
  const nowIso = new Date().toISOString();

  // ---- 分支 A：手机端扫码同步回传（原子写入 mobileSync，响应仅返回手机自身回执，绝不泄露桌面会话数据） ----
  if (channel === 'mobile') {
    const bodyMobileIp = sanitizePublicIp(body.mobileIp);
    const resolvedMobileIp = !extracted.parsed.isPrivate
      ? extracted.parsed.normalized
      : bodyMobileIp;

    const mobileParsed = resolvedMobileIp ? parseIp(resolvedMobileIp) : null;
    const mobileReport =
      mobileParsed && !mobileParsed.isPrivate
        ? await queryIpReport(mobileParsed, { offlineOnly: true })
        : null;

    const claudeIp = sanitizePublicIp(body.claudeIp);
    const claudeCountry = sanitizeCountryCode(body.claudeCountry);
    const claudeColo = sanitizeColo(body.claudeColo);

    const mobileSync: MobileSyncReport = {
      mobileIp: resolvedMobileIp,
      mobileCountry:
        mobileReport?.geo.primary.countryName ??
        mobileReport?.geo.primary.countryCode ??
        (!extracted.parsed.isPrivate ? (extracted.cfCountry ?? null) : null),
      mobileCountryCode:
        mobileReport?.geo.primary.countryCode ??
        (!extracted.parsed.isPrivate ? (extracted.cfCountry ?? null) : null),
      mobileIpType: mobileReport?.ipTypeLabel ?? null,
      mobileAsn: mobileReport?.asn.asn
        ? `AS${mobileReport.asn.asn}${mobileReport.asn.org ? ` ${mobileReport.asn.org}` : ''}`
        : null,
      mobileClaudeIp: claudeIp,
      mobileClaudeCountry: claudeCountry,
      mobileClaudeColo: claudeColo,
      mobileHitAt: nowIso,
    };

    const updated = await storage.patchCliSessionMobile(token, mobileSync);
    if (!updated) {
      return jsonNoStore({ error: '会话令牌已过期，请回电脑端刷新二维码重试' }, { status: 410 });
    }
    const mobileEgressRelation = resolveCliEgressRelation({
      browserIp: updated.browserIp,
      cliIp: claudeIp ?? resolvedMobileIp,
      browserAsn: updated.browserAsn,
      cliAsn: mobileReport?.asn.asn ?? null,
      browserCountryCode: updated.browserCountryCode,
      cliCountryCode: mobileSync.mobileClaudeCountry ?? mobileSync.mobileCountryCode,
    });
    void sendUmamiServerEvent({
      name: 'cli_session_sync',
      url: '/api/cli-session',
      data: buildCliSessionSyncPayload({
        channel: 'mobile',
        egressRelation: mobileEgressRelation,
      }),
      clientIp: extractUmamiClientIp(request.headers),
      userAgent: request.headers.get('user-agent'),
    });
    return jsonNoStore({
      ok: true,
      mobileSync,
    });
  }

  // ---- 分支 B：终端只读深度核对回传（原子合并终端字段，绝不覆盖 mobileSync） ----
  const trace = parseSafeTraceSnippet(typeof body.a === 'string' ? body.a : null);
  const anthropicIp = trace.ip ?? sanitizePublicIp(body.anthropicIp);
  const anthropicLoc = trace.loc ?? sanitizeCountryCode(body.anthropicLoc);
  const anthropicColo = trace.colo ?? sanitizeColo(body.anthropicColo);
  const noproxyIp = sanitizePublicIp(body.b ?? body.noproxyIp);
  const cliIpv6 = sanitizePublicIp(body.c ?? body.cliIpv6, 6);
  const proxyEnvNames = parseSafeEnvNames(
    typeof body.d === 'string' || Array.isArray(body.d)
      ? (body.d as string | string[])
      : typeof body.proxyEnvNames === 'string' || Array.isArray(body.proxyEnvNames)
        ? (body.proxyEnvNames as string | string[])
        : null,
  );
  const noProxyHasLocalhost = parseTriBool(body.e1 ?? body.noProxyHasLocalhost);
  const baseUrlIsOfficial = parseTriBool(body.e2 ?? body.baseUrlIsOfficial);

  let noproxyCountryCode: string | null = null;
  let noproxyCountryName: string | null = null;
  if (noproxyIp) {
    const npParsed = parseIp(noproxyIp);
    if (npParsed && !npParsed.isPrivate) {
      const npRep = await queryIpReport(npParsed, { offlineOnly: true });
      noproxyCountryCode = npRep?.geo.primary.countryCode ?? null;
      noproxyCountryName = npRep?.geo.primary.countryName ?? npRep?.geo.primary.countryCode ?? null;
    }
  }

  const cliDeep: CliDeepReport = {
    anthropicIp,
    anthropicLoc,
    anthropicColo,
    noproxyIp,
    noproxyCountryCode,
    noproxyCountryName,
    cliIpv6,
    proxyEnvNames,
    noProxyHasLocalhost,
    baseUrlIsOfficial,
    reportedAt: nowIso,
  };

  // 终端打本站看到的出口 IP（本机开发回环且存在公网 anthropicIp 时，用后者兜底便于联调）
  const effectiveCliIp = !extracted.parsed.isPrivate
    ? extracted.parsed.normalized
    : (anthropicIp ?? extracted.parsed.normalized);
  const effectiveParsed = parseIp(effectiveCliIp);
  const cliReport =
    effectiveParsed && !effectiveParsed.isPrivate
      ? await queryIpReport(effectiveParsed, { offlineOnly: true })
      : null;

  const updated = await storage.patchCliSessionTerminal(token, {
    cliIp: effectiveCliIp,
    cliCountry:
      cliReport?.geo.primary.countryName ??
      cliReport?.geo.primary.countryCode ??
      (!extracted.parsed.isPrivate ? (extracted.cfCountry ?? null) : anthropicLoc),
    cliCountryCode:
      cliReport?.geo.primary.countryCode ??
      (!extracted.parsed.isPrivate ? (extracted.cfCountry ?? null) : anthropicLoc),
    cliAsn: cliReport?.asn.asn
      ? `AS${cliReport.asn.asn}${cliReport.asn.org ? ` ${cliReport.asn.org}` : ''}`
      : null,
    cliAsnNumber: cliReport?.asn.asn ?? null,
    cliScore: cliReport?.score.value ?? null,
    cliIpType: cliReport?.ipTypeLabel ?? null,
    cliUserAgent: request.headers.get('user-agent')?.slice(0, 120) ?? null,
    cliHitAt: nowIso,
    cliDeep,
  });

  if (!updated) {
    return jsonNoStore({ error: '会话令牌已过期，请回网页刷新令牌' }, { status: 410 });
  }

  const cliEgressRelation = resolveCliEgressRelation({
    browserIp: updated.browserIp,
    cliIp: updated.cliIp,
    browserAsn: updated.browserAsn,
    cliAsn: updated.cliAsnNumber,
    browserCountryCode: updated.browserCountryCode,
    cliCountryCode: updated.cliCountryCode,
  });
  void sendUmamiServerEvent({
    name: 'cli_session_sync',
    url: '/api/cli-session',
    data: buildCliSessionSyncPayload({
      channel: 'cli_deep',
      egressRelation: cliEgressRelation,
    }),
    clientIp: extractUmamiClientIp(request.headers),
    userAgent: request.headers.get('user-agent'),
  });

  if (wantsPlainText(request)) {
    const summary = [
      'IPQC 终端只读核对已回传到网页。',
      anthropicIp
        ? `api.anthropic.com 出口: ${anthropicIp}${anthropicLoc ? ` (${anthropicLoc}${anthropicColo ? ` / ${anthropicColo}` : ''})` : ''}`
        : null,
      `变量名: ${proxyEnvNames.length > 0 ? proxyEnvNames.join(', ') : '未设置代理环境变量'}`,
    ]
      .filter(Boolean)
      .join(' | ');
    return textNoStore(`${summary}\n`);
  }

  return jsonNoStore({
    ok: true,
    cliDeep,
  });
}
