import {
  extractUmamiClientIp,
  sendUmamiServerEvent,
} from '@/lib/analytics/umami-server';
import { parseIp, resolveCliEgressRelation } from '@/lib/datasets/ip-utils';
import type { CliEgressRelation } from '@/types/ipqc';
import { checkHeavyHttpAccess } from '@/lib/server/heavy-guard';
import {
  formatCliMarkdownCardEn,
  formatCliReportEn,
} from '@/lib/en/cli-report-en';
import {
  formatCliMarkdownCard,
  formatCliReport,
  queryIpReport,
} from '@/lib/server/ip-service';
import {
  extractClientIp,
  resolveSiteOrigin,
  textNoStore,
} from '@/lib/server/security';
import { getStorage } from '@/lib/server/storage';

/**
 * Shared GET handler for `/api/cli-text` and `/api/cli-text/en`.
 * Resolves language from explicit route binding (`forcedLang`), `?lang=`, or `/en` pathname
 * so Next.js standalone `beforeFiles` rewrites preserve English output even when `request.url`
 * keeps the original `/en` path without `?lang=en`.
 */
export async function handleCliTextRequest(
  request: Request,
  forcedLang?: 'en' | 'zh',
): Promise<Response> {
  const url = new URL(request.url);
  const ipParam = url.searchParams.get('ip')?.trim();
  const token = url.searchParams.get('t')?.trim().toLowerCase();
  const format = url.searchParams.get('format')?.trim().toLowerCase();
  const rawLang = url.searchParams.get('lang')?.trim().toLowerCase();
  const lang: 'en' | 'zh' =
    forcedLang ??
    (rawLang === 'en'
      ? 'en'
      : rawLang === 'zh'
        ? 'zh'
        : url.pathname === '/en' || url.pathname.startsWith('/en/')
          ? 'en'
          : 'zh');

  const guard = checkHeavyHttpAccess(request.headers);
  if (!guard.allowed) {
    const errMsg =
      lang === 'en'
        ? guard.scope === 'caller'
          ? 'Too many requests. Please try again later.'
          : guard.scope === 'refresh'
            ? 'Refresh rate limit exceeded. Please try again later.'
            : 'Server heavy-query load is currently high. Please try again later.'
        : guard.error;
    return textNoStore(`${errMsg}\n`, {
      status: 429,
      headers: { 'Retry-After': String(guard.retryAfterSec) },
    });
  }

  const extracted = extractClientIp(request.headers);
  const targetParsed = ipParam ? parseIp(ipParam) : extracted.parsed;

  if (!targetParsed) {
    return textNoStore(
      lang === 'en'
        ? 'Invalid IP address parameter. Provide a valid public IPv4 or IPv6 address.\n'
        : '无效的 IP 地址参数，请传入合法的公网 IPv4 或 IPv6 地址\n',
      { status: 400 },
    );
  }

  const callClass = ipParam ? 'ip_lookup' : 'self_check';
  const report = await queryIpReport(targetParsed, {
    includeFeedbackToken: false,
    onlineTimeoutMs: 1200,
    callClass,
    signal: request.signal,
  });

  if (!report) {
    return textNoStore(
      lang === 'en'
        ? 'Unable to generate IP purity report. Please try again later.\n'
        : '无法生成 IP 质检报告，请稍后重试。\n',
      { status: 500 },
    );
  }

  const siteOrigin = resolveSiteOrigin(request);

  // 若携带 ?t=xxxx 且有效，回写终端真实出口 IP 至联动会话
  let cliSessionLinked: {
    token: string;
    browserIp: string | null;
    same: boolean | null;
    egressRelation?: CliEgressRelation;
  } | null = null;

  if (token && /^[a-z0-9]{6,16}$/.test(token)) {
    const storage = getStorage();
    const session = await storage.getCliSession(token);
    if (session && Date.now() <= session.expiresAt) {
      const cliParsed = extracted.parsed;
      const cliIp = cliParsed.normalized;
      const cliReport =
        cliIp === report.ip
          ? report
          : (await queryIpReport(cliParsed, {
              offlineOnly: true,
            })) ?? report;

      const cliAsnNumber = !cliParsed.isPrivate
        ? (cliReport.asn.asn ?? null)
        : null;
      const cliCountryCode = !cliParsed.isPrivate
        ? (cliReport.geo.primary.countryCode ?? extracted.cfCountry ?? null)
        : null;

      // 若创建会话时尚未写入 browserAsn / browserCountryCode，在此用离线表安全补齐
      if (session.browserIp && session.browserAsn == null) {
        const parsedBrowser = parseIp(session.browserIp);
        if (parsedBrowser && !parsedBrowser.isPrivate) {
          const browserOffline = await queryIpReport(parsedBrowser, {
            offlineOnly: true,
          });
          if (browserOffline) {
            session.browserAsn = browserOffline.asn.asn ?? null;
            session.browserCountryCode =
              session.browserCountryCode ??
              browserOffline.geo.primary.countryCode ??
              null;
          }
        }
      }

      const terminalPatch = {
        browserAsn: session.browserAsn ?? null,
        browserCountryCode: session.browserCountryCode ?? null,
        cliIp,
        cliCountry:
          cliReport.geo.primary.countryName ??
          cliReport.geo.primary.countryCode ??
          extracted.cfCountry ??
          null,
        cliAsn: cliReport.asn.asn
          ? `AS${cliReport.asn.asn}${cliReport.asn.org ? ` ${cliReport.asn.org}` : ''}`
          : null,
        cliAsnNumber,
        cliCountryCode,
        cliScore: cliReport.score.value,
        cliIpType: cliReport.ipTypeLabel,
        cliUserAgent: request.headers.get('user-agent')?.slice(0, 120) ?? null,
        cliHitAt: new Date().toISOString(),
      };
      await storage.patchCliSessionTerminal(token, terminalPatch);

      const egressRelation = resolveCliEgressRelation({
        browserIp: session.browserIp,
        cliIp,
        browserAsn: session.browserAsn,
        cliAsn: cliAsnNumber,
        browserCountryCode: session.browserCountryCode,
        cliCountryCode,
      });

      cliSessionLinked = {
        token: session.token,
        browserIp: session.browserIp,
        same:
          egressRelation === 'exact'
            ? true
            : egressRelation === 'unknown'
              ? null
              : false,
        egressRelation,
      };
    }
  }

  const isMarkdown = format === 'md' || format === 'markdown';

  void sendUmamiServerEvent({
    name: 'cli_text_hit',
    url:
      lang === 'en'
        ? ipParam
          ? '/en?mode=lookup'
          : token
            ? '/en/claude'
            : '/en'
        : ipParam
          ? '/?mode=lookup'
          : token
            ? '/cli'
            : '/',
    data: {
      lang,
      format: isMarkdown ? 'md' : 'text',
      is_lookup: Boolean(ipParam),
      has_token: Boolean(token),
      linked: Boolean(cliSessionLinked),
    },
    clientIp: extractUmamiClientIp(request.headers),
    userAgent: request.headers.get('user-agent'),
  });

  if (isMarkdown) {
    return textNoStore(
      lang === 'en'
        ? formatCliMarkdownCardEn(report, siteOrigin)
        : formatCliMarkdownCard(report, siteOrigin),
      {
        headers: { Vary: 'User-Agent' },
      },
    );
  }

  return textNoStore(
    lang === 'en'
      ? formatCliReportEn(report, {
          siteOrigin,
          isExplicitLookup: Boolean(ipParam),
          cliSessionLinked,
        })
      : formatCliReport(report, {
          siteOrigin,
          isExplicitLookup: Boolean(ipParam),
          cliSessionLinked,
        }),
    { headers: { Vary: 'User-Agent' } },
  );
}
