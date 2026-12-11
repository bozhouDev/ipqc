import { extractClientIp, jsonNoStore, textNoStore } from '@/lib/server/security';
import type { WhoamiResponse } from '@/types/ipqc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const extracted = extractClientIp(request.headers);
  const url = new URL(request.url);
  if (url.searchParams.get('f') === 'ip') {
    return textNoStore(`${extracted.parsed.normalized}\n`);
  }

  const payload: WhoamiResponse = {
    ip: extracted.parsed.normalized,
    version: extracted.parsed.version,
    isPrivate: extracted.parsed.isPrivate,
    detectedVia: extracted.detectedVia,
    cfCountry: extracted.cfCountry,
    cfColo: extracted.cfColo,
    userAgent: request.headers.get('user-agent'),
    acceptLanguage: request.headers.get('accept-language'),
    timestamp: new Date().toISOString(),
    localDevHint: extracted.localDevHint,
  };

  return jsonNoStore(payload);
}
