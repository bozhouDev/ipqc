/**
 * Umami 服务端配置读取与事件发送（/api/e 与 /api/cli-text 共用）。
 *
 * 优先级：
 * 1. 运行时变量 UMAMI_URL / UMAMI_WEBSITE_ID
 * 2. 构建期固化变量 UMAMI_BUILD_URL / UMAMI_BUILD_WEBSITE_ID（next.config.ts 从 NEXT_PUBLIC_UMAMI_* 注入）
 * 3. NEXT_PUBLIC_UMAMI_URL / NEXT_PUBLIC_UMAMI_WEBSITE_ID
 */

import { cleanData, containsIpLiteral, type UmamiScalar } from './payload';

const SERVER_SEND_TIMEOUT_MS = 1500;

export const FALLBACK_BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NON_BROWSER_UA_RE =
  /^(?:curl|wget|httpie|xh|ipqc-toolkit|node|undici|python|go-http-client|axios|java|ruby|php|perl|okhttp|powershell|libwww-perl|fetch)\b|(?:bot|crawler|spider|headless)/i;

/**
 * Umami 会过滤 curl/*、ipqc-toolkit/* 等非浏览器 UA；仅发常规浏览器 UA 以便统计 CLI 与工具访问趋势。
 */
export function resolveUmamiUserAgent(userAgent?: string | null): string {
  const trimmed = userAgent?.trim();
  if (!trimmed) return FALLBACK_BROWSER_UA;
  if (NON_BROWSER_UA_RE.test(trimmed) || !/^Mozilla\//i.test(trimmed)) {
    return FALLBACK_BROWSER_UA;
  }
  return trimmed;
}

export interface UmamiServerConfig {
  base: string;
  website: string;
}

export function getUmamiServerConfig(): UmamiServerConfig | null {
  const base = (
    process.env.UMAMI_URL ??
    process.env.UMAMI_BUILD_URL ??
    process.env.NEXT_PUBLIC_UMAMI_URL ??
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const website = (
    process.env.UMAMI_WEBSITE_ID ??
    process.env.UMAMI_BUILD_WEBSITE_ID ??
    process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID ??
    ''
  ).trim();

  if (!base || !website) return null;
  return { base, website };
}

export function getServerEventConfig(): UmamiServerConfig | null {
  if (process.env.NODE_ENV !== 'production') return null;
  return getUmamiServerConfig();
}

export function extractUmamiClientIp(headers: Headers): string {
  const cfIp = headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;

  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }

  return headers.get('x-real-ip')?.trim() ?? '';
}

export interface ServerUmamiEventInput {
  name: string;
  data?: Record<string, UmamiScalar | null | undefined>;
  clientIp?: string | null;
  userAgent?: string | null;
  url?: string;
}

export async function sendUmamiServerEvent(
  input: ServerUmamiEventInput,
  config: UmamiServerConfig | null = getServerEventConfig(),
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  if (!config) return false;
  try {
    let hostname = 'ipqc.cc';
    try {
      const parsedHost = new URL(process.env.NEXT_PUBLIC_BASE_URL || 'https://ipqc.cc').hostname;
      if (parsedHost) hostname = parsedHost;
    } catch {
      // ignore
    }

    const filteredEntries = Object.entries(input.data ?? {}).filter(
      ([, v]) => v !== null && v !== undefined,
    );
    const cleanedData = cleanData(Object.fromEntries(filteredEntries));

    const safeUrl =
      input.url && !containsIpLiteral(input.url) ? input.url.slice(0, 500) : '/';

    const payload: Record<string, unknown> = {
      website: config.website,
      hostname,
      url: safeUrl,
      name: input.name.slice(0, 50),
    };
    if (cleanedData) payload.data = cleanedData;

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': resolveUmamiUserAgent(input.userAgent),
    };
    if (input.clientIp) {
      headers['x-pw-client-ip'] = input.clientIp;
    }

    const res = await fetcher(`${config.base}/api/send`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'event', payload }),
      signal: AbortSignal.timeout(SERVER_SEND_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
