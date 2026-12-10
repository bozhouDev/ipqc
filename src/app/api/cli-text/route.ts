import {
  extractUmamiClientIp,
  sendUmamiServerEvent,
} from '@/lib/analytics/umami-server';
import { parseIp } from '@/lib/datasets/ip-utils';
import { checkHeavyHttpAccess } from '@/lib/server/heavy-guard';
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

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const ipParam = url.searchParams.get('ip')?.trim();
  const token = url.searchParams.get('t')?.trim().toLowerCase();
  const format = url.searchParams.get('format')?.trim().toLowerCase();

  const guard = checkHeavyHttpAccess(request.headers);
  if (!guard.allowed) {
    return textNoStore(`${guard.error}\n`, {
      status: 429,
      headers: { 'Retry-After': String(guard.retryAfterSec) },
    });
  }

  const extracted = extractClientIp(request.headers);
  const targetParsed = ipParam ? parseIp(ipParam) : extracted.parsed;

  if (!targetParsed) {
    return textNoStore('无效的 IP 地址参数，请传入合法的公网 IPv4 或 IPv6 地址\n', { status: 400 });
  }

  const report = await queryIpReport(targetParsed, {
    includeFeedbackToken: false,
    onlineTimeoutMs: 1200,
    signal: request.signal,
  });

  if (!report) {
    return textNoStore('无法生成 IP 质检报告，请稍后重试。\n', { status: 500 });
  }

  const siteOrigin = resolveSiteOrigin(request);

  // 若携带 ?t=xxxx 且有效，回写终端真实出口 IP 至联动会话
  let cliSessionLinked: {
    token: string;
    browserIp: string | null;
    same: boolean | null;
  } | null = null;

  if (token && /^[a-z0-9]{6,16}$/.test(token)) {
    const storage = getStorage();
    const session = await storage.getCliSession(token);
    if (session && Date.now() <= session.expiresAt) {
      const cliIp = extracted.parsed.normalized;
      const cliReport =
        cliIp === report.ip
          ? report
          : (await queryIpReport(extracted.parsed, {
              offlineOnly: true,
            })) ?? report;

      session.cliIp = cliIp;
      session.cliCountry =
        cliReport.geo.primary.countryName ??
        cliReport.geo.primary.countryCode ??
        extracted.cfCountry ??
        null;
      session.cliAsn = cliReport.asn.asn
        ? `AS${cliReport.asn.asn}${cliReport.asn.org ? ` ${cliReport.asn.org}` : ''}`
        : null;
      session.cliScore = cliReport.score.value;
      session.cliIpType = cliReport.ipTypeLabel;
      session.cliUserAgent = request.headers.get('user-agent')?.slice(0, 120) ?? null;
      session.cliHitAt = new Date().toISOString();
      await storage.saveCliSession(session);

      cliSessionLinked = {
        token: session.token,
        browserIp: session.browserIp,
        same: session.browserIp ? session.browserIp === cliIp : null,
      };
    }
  }

  const isMarkdown = format === 'md' || format === 'markdown';

  void sendUmamiServerEvent({
    name: 'cli_text_hit',
    url: ipParam ? '/?mode=lookup' : token ? '/cli' : '/',
    data: {
      format: isMarkdown ? 'md' : 'text',
      is_lookup: Boolean(ipParam),
      has_token: Boolean(token),
      linked: Boolean(cliSessionLinked),
    },
    clientIp: extractUmamiClientIp(request.headers),
    userAgent: request.headers.get('user-agent'),
  });

  if (isMarkdown) {
    return textNoStore(formatCliMarkdownCard(report, siteOrigin), {
      headers: { Vary: 'User-Agent' },
    });
  }

  return textNoStore(
    formatCliReport(report, {
      siteOrigin,
      isExplicitLookup: Boolean(ipParam),
      cliSessionLinked,
    }),
    { headers: { Vary: 'User-Agent' } }
  );
}
