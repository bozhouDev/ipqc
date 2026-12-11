import { parseIp, resolveCliEgressRelation } from '@/lib/datasets/ip-utils';
import { ANTHROPIC_DIRECT_CHECK_CMD } from '@/lib/server/ip-service';
import type { StoredCliSession } from '@/lib/server/storage';
import type { CliSession } from '@/types/ipqc';

/** 只允许白名单里的代理/接口环境变量名，绝不接受任何值或未知变量 */
const ALLOWED_ENV_NAME_RE = /^(?:https?_proxy|all_proxy|no_proxy|anthropic_base_url)$/i;
const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
const COLO_RE = /^[A-Z]{3,4}$/;

/**
 * 按真实字节流上限读取请求体：超限时立刻取消流并返回 413，防止大包打爆服务端内存。
 */
export async function readLimitedRequestBody(
  request: Request,
  maxBytes: number,
): Promise<
  | { ok: true; text: string }
  | { ok: false; status: 400 | 413; error: string }
> {
  const clRaw = request.headers.get('content-length');
  if (clRaw) {
    const cl = Number(clRaw);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return { ok: false, status: 413, error: '请求体超出大小限制' };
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
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        return { ok: false, status: 413, error: '请求体超出大小限制' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: '请求体读取失败' };
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

export function toPublicCliSession(s: StoredCliSession, siteOrigin: string): CliSession {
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
    cliDeep: s.cliDeep ?? null,
    mobileSync: s.mobileSync ?? null,
  };
}

/**
 * 解析 Cloudflare trace 摘录（支持 `ip=1.2.3.4&loc=US&colo=SJC` 或按换行拼接），
 * 仅保留通过严格校验的 IP / 国家码 / 节点码。
 */
export function parseSafeTraceSnippet(raw: string | null | undefined): {
  ip: string | null;
  loc: string | null;
  colo: string | null;
} {
  if (!raw || typeof raw !== 'string') return { ip: null, loc: null, colo: null };
  const trimmed = raw.trim().slice(0, 240);
  if (!trimmed) return { ip: null, loc: null, colo: null };

  let ip: string | null = null;
  let loc: string | null = null;
  let colo: string | null = null;

  for (const part of trimmed.split(/[&\r\n]+/)) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (key === 'ip') {
      const parsed = parseIp(val);
      if (parsed && !parsed.isPrivate) ip = parsed.normalized;
    } else if (key === 'loc') {
      const upper = val.toUpperCase();
      if (COUNTRY_CODE_RE.test(upper)) loc = upper;
    } else if (key === 'colo') {
      const upper = val.toUpperCase();
      if (COLO_RE.test(upper)) colo = upper;
    }
  }
  return { ip, loc, colo };
}

/**
 * 解析并过滤代理环境变量名列表：严格白名单 + 禁止含 `=` / 空白 / 路径，确保绝不保存任何变量值。
 */
export function parseSafeEnvNames(raw: string | string[] | null | undefined): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.slice(0, 200).split(/[,;\s]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || clean.includes('=') || !ALLOWED_ENV_NAME_RE.test(clean)) continue;
    const canon = clean.toUpperCase();
    if (!seen.has(canon)) {
      seen.add(canon);
      out.push(clean);
    }
  }
  return out;
}

export function parseTriBool(raw: unknown): boolean | null {
  if (raw === true || raw === '1' || raw === 1 || raw === 'true') return true;
  if (raw === false || raw === '0' || raw === 0 || raw === 'false') return false;
  return null;
}

export function sanitizePublicIp(raw: unknown, requireVersion?: 4 | 6): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().split(/\s+/)[0] ?? '';
  if (!clean || clean.toLowerCase() === 'none') return null;
  const parsed = parseIp(clean);
  if (!parsed || parsed.isPrivate) return null;
  if (requireVersion && parsed.version !== requireVersion) return null;
  return parsed.normalized;
}

export function sanitizeCountryCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return COUNTRY_CODE_RE.test(upper) ? upper : null;
}

export function sanitizeColo(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  return COLO_RE.test(upper) ? upper : null;
}
