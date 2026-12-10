import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { parseIp, type ParsedIp } from '@/lib/datasets/ip-utils';
import type { WhoamiResponse } from '@/types/ipqc';

// ============================================================================
// 客户端真实 IP 提取（支持 Cloudflare / 反向代理 / 本地开发降级）
// ============================================================================

export interface ExtractedClientIp {
  parsed: ParsedIp;
  detectedVia: WhoamiResponse['detectedVia'];
  cfCountry: string | null;
  cfColo: string | null;
  localDevHint: string | null;
}

export function extractClientIp(headers: Headers): ExtractedClientIp {
  const cfCountryRaw = headers.get('cf-ipcountry')?.trim().toUpperCase() || null;
  const cfCountry =
    cfCountryRaw && cfCountryRaw !== 'XX' && cfCountryRaw !== 'T1'
      ? cfCountryRaw
      : null;
  const cfRay = headers.get('cf-ray')?.trim() || '';
  const cfColo = cfRay.includes('-') ? cfRay.split('-').pop() || null : null;

  const cfConnecting = headers.get('cf-connecting-ip')?.trim();
  if (cfConnecting) {
    const p = parseIp(cfConnecting);
    if (p) {
      return {
        parsed: p,
        detectedVia: 'cf-connecting-ip',
        cfCountry,
        cfColo,
        localDevHint: p.isPrivate
          ? '检测到内网/回环 IP（本地开发或局域网环境），可在上方搜索框输入任意公网 IP 体验完整检测。'
          : null,
      };
    }
  }

  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const candidates = xff
      .split(',')
      .map((s) => parseIp(s.trim()))
      .filter((p): p is ParsedIp => p !== null);
    // 优先选第一个公网 IP，否则回退第一个合法 IP
    const chosen = candidates.find((p) => !p.isPrivate) ?? candidates[0];
    if (chosen) {
      return {
        parsed: chosen,
        detectedVia: 'x-forwarded-for',
        cfCountry,
        cfColo,
        localDevHint: chosen.isPrivate
          ? '当前请求来自本地回环或内网地址；线上部署于反向代理/Cloudflare 后将自动识别公网出口。'
          : null,
      };
    }
  }

  const xRealIp = headers.get('x-real-ip')?.trim();
  if (xRealIp) {
    const p = parseIp(xRealIp);
    if (p) {
      return {
        parsed: p,
        detectedVia: 'x-real-ip',
        cfCountry,
        cfColo,
        localDevHint: p.isPrivate
          ? '当前请求来自本地回环或内网地址；部署后将自动识别真实公网 IP。'
          : null,
      };
    }
  }

  const fallback = parseIp('127.0.0.1')!;
  return {
    parsed: fallback,
    detectedVia: 'local-fallback',
    cfCountry,
    cfColo,
    localDevHint:
      '本地开发模式：服务端收到回环地址 127.0.0.1，浏览器探针会自动读取你的公网出口 IP，或直接查询指定 IP。',
  };
}

// ============================================================================
// 滑动窗口按 IP 限流（IPv6 按 /64 归一）
// ============================================================================

const rateBuckets = new Map<string, number[]>();
export const MAX_RATE_BUCKETS = 10_000;

export function getRateLimitIdentity(headers: Headers): string {
  const { parsed } = extractClientIp(headers);
  return parsed.version === 6 && parsed.cidr64 ? parsed.cidr64 : parsed.normalized;
}

/**
 * 只读限流预检：不新建也不修改任何桶键，供全局熔断前 O(1) 快速短路防内存放大。
 */
export function isRateLimitExceeded(
  bucketKey: string,
  limit: number,
  windowMs: number,
): boolean {
  const existing = rateBuckets.get(bucketKey);
  if (!existing || existing.length === 0) return false;
  const cutoff = Date.now() - windowMs;
  let activeCount = 0;
  for (let i = existing.length - 1; i >= 0; i -= 1) {
    if (existing[i] > cutoff) {
      activeCount += 1;
      if (activeCount >= limit) return true;
    } else {
      break;
    }
  }
  return false;
}

export function checkRateLimit(
  bucketKey: string,
  limit: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const list = (rateBuckets.get(bucketKey) ?? []).filter((ts) => ts > cutoff);
  if (list.length >= limit) {
    const oldest = list[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    // 刷新插入顺序使活跃键不被硬上限淘汰
    rateBuckets.delete(bucketKey);
    rateBuckets.set(bucketKey, list);
    return { allowed: false, remaining: 0, retryAfterSec };
  }
  list.push(now);
  rateBuckets.delete(bucketKey);
  rateBuckets.set(bucketKey, list);

  // 防止 map 无限增长：先清理过期键，若仍超出 MAX_RATE_BUCKETS 则按插入顺序淘汰最旧键
  if (rateBuckets.size > MAX_RATE_BUCKETS) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.length === 0 || v[v.length - 1] < cutoff) {
        rateBuckets.delete(k);
      }
    }
    if (rateBuckets.size > MAX_RATE_BUCKETS) {
      for (const k of rateBuckets.keys()) {
        if (rateBuckets.size <= MAX_RATE_BUCKETS) break;
        if (k === bucketKey) continue;
        rateBuckets.delete(k);
      }
    }
  }
  return {
    allowed: true,
    remaining: Math.max(0, limit - list.length),
    retryAfterSec: 0,
  };
}

/** 返回当前内存限流桶数量（供监控与单测核验） */
export function getRateLimitBucketCount(): number {
  return rateBuckets.size;
}

/** 仅用于单测隔离滑动窗口限流桶，生产代码不调用 */
export function clearRateLimitBuckets(prefix?: string): void {
  if (!prefix) {
    rateBuckets.clear();
    return;
  }
  for (const key of rateBuckets.keys()) {
    if (key.startsWith(prefix)) {
      rateBuckets.delete(key);
    }
  }
}

// ============================================================================
// 会话级反馈防投毒签名令牌（仅接受当前会话测过的 IP）
// ============================================================================

const BOOT_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const FEEDBACK_TOKEN_TTL_SEC = 30 * 60; // 30 分钟内有效

function getSigningSecret(): string {
  return process.env.IPQC_SESSION_SECRET || BOOT_FALLBACK_SECRET;
}

export function signFeedbackToken(normalizedIp: string): string {
  const exp = Math.floor(Date.now() / 1000) + FEEDBACK_TOKEN_TTL_SEC;
  const payload = `${normalizedIp}|${exp}`;
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('hex')
    .slice(0, 24);
  return `${exp}.${sig}`;
}

export function verifyFeedbackToken(
  normalizedIp: string,
  token: string
): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const exp = Number(parts[0]);
  const sig = parts[1];
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const payload = `${normalizedIp}|${exp}`;
  const expected = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('hex')
    .slice(0, 24);
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

// ============================================================================
// 统一 no-store 响应构建器（严防 Cloudflare / CDN 串号）
// ============================================================================

export function jsonNoStore<T>(data: T, init?: ResponseInit): NextResponse<T> {
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  headers.set('Pragma', 'no-cache');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  return NextResponse.json(data, {
    ...init,
    headers,
  });
}

export function textNoStore(text: string, init?: ResponseInit): NextResponse {
  const headers = new Headers(init?.headers);
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  headers.set('Pragma', 'no-cache');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  return new NextResponse(text, {
    ...init,
    headers,
  });
}

export function resolveSiteOrigin(request: Request): string {
  const host =
    request.headers.get('x-forwarded-host') ||
    request.headers.get('host');
  const proto =
    request.headers.get('x-forwarded-proto') ||
    (host?.includes('localhost') || host?.startsWith('127.') ? 'http' : 'https');
  if (host) {
    return `${proto}://${host}`;
  }
  return (process.env.NEXT_PUBLIC_BASE_URL || 'https://ipqc.cc').replace(/\/$/, '');
}

// ============================================================================
// 纯公网域名校验（供 /api/resolve-target 使用，支持 IDNA，拒绝 IP/内网后缀/URI 片段）
// ============================================================================

const RESERVED_LOCAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.lan',
  '.home.arpa',
  '.localdomain',
  '.arpa',
] as const;

const ASCII_DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export type PublicHostnameValidation =
  | { valid: true; asciiHost: string }
  | { valid: false; error: string };

/**
 * 严格校验目标字符串为纯公网域名（支持 IDNA 国际化域名，自动转换为 Punycode ASCII）：
 * - 拒绝任何包含 `://`、`@`、`/`、`\`、`:`、`?`、`#`、`%`、`[`、`]`、`*` 或空白字符的输入；
 * - 拒绝纯 IPv4 / IPv6（含十六进制/十进制整数 IP 等变体）；
 * - 拒绝单标签短名与 `localhost` / `.local` / `.internal` / `.lan` / `.home.arpa` 等保留后缀。
 */
export function validatePublicHostname(rawHost: string | null | undefined): PublicHostnameValidation {
  if (typeof rawHost !== 'string') {
    return { valid: false, error: '缺少 host 参数' };
  }
  const trimmed = rawHost.trim();
  if (!trimmed || trimmed.length > 253) {
    return { valid: false, error: '请输入合法的公网域名（1–253 字符）' };
  }
  if (/[\u0000-\u001f\u007f\s/:@\\?#%[\]*]/.test(trimmed) || trimmed.includes('://')) {
    return { valid: false, error: '仅支持纯域名，不得包含协议、端口、路径、空格或账号凭据' };
  }
  if (trimmed.startsWith('.') || trimmed.includes('..')) {
    return { valid: false, error: '域名格式无效（包含空标签）' };
  }

  const candidate = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
  if (!candidate) {
    return { valid: false, error: '域名不能为空' };
  }
  if (parseIp(candidate)) {
    return { valid: false, error: '目标已是 IP 地址，请直接查询 IP 无需域名解析' };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(`http://${candidate}`);
  } catch {
    return { valid: false, error: '域名格式无效或 IDNA 编码不合法' };
  }

  if (parsedUrl.port || parsedUrl.username || parsedUrl.password || parsedUrl.pathname !== '/') {
    return { valid: false, error: '仅支持纯域名，不得包含端口或路径' };
  }

  const asciiHost = parsedUrl.hostname.toLowerCase().replace(/\.+$/, '');
  if (!asciiHost || asciiHost.length > 253) {
    return { valid: false, error: '域名长度超过限制' };
  }
  if (parseIp(asciiHost)) {
    return { valid: false, error: '目标为 IP 地址或数字 IP 变体，请直接查询 IP' };
  }

  if (
    asciiHost === 'localhost' ||
    RESERVED_LOCAL_SUFFIXES.some((suffix) => asciiHost.endsWith(suffix))
  ) {
    return { valid: false, error: '不允许解析本机或内网保留域名（localhost / .local / .internal / .lan / .home.arpa）' };
  }

  const labels = asciiHost.split('.');
  if (labels.length < 2) {
    return { valid: false, error: '请输入包含顶级域名的完整公网域名' };
  }
  for (const label of labels) {
    if (!ASCII_DNS_LABEL_RE.test(label)) {
      return { valid: false, error: '域名标签包含非法字符或格式不符合 DNS 规范' };
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1])) {
    return { valid: false, error: '顶级域名不能为纯数字' };
  }

  return { valid: true, asciiHost };
}
