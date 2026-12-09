/**
 * Umami /api/e 上报载荷清洗（纯函数，服务端与单元测试共用）。
 *
 * 硬护栏：
 * - 只允许 `type: 'event'`，丢弃多余或嵌套字段，website 始终由服务端覆盖；
 * - 拒绝明显敏感键名（ip / ptr / hostname / asn / user_agent / email / token 等）；
 * - 拒绝包含 IPv4 或 IPv6 字面量的字符串值，防止意外把用户出口 IP 送入统计库。
 */

export const MAX_BODY_BYTES = 4096;

const STRING_FIELDS = [
  'url',
  'referrer',
  'title',
  'hostname',
  'language',
  'screen',
  'name',
] as const;

const BLOCKED_DATA_KEYS = new Set([
  'ip',
  'client_ip',
  'target_ip',
  'browser_ip',
  'cli_ip',
  'ptr',
  'hostname',
  'asn',
  'org',
  'useragent',
  'user_agent',
  'ua',
  'email',
  'token',
  'cookie',
]);

const IPV4_LITERAL_RE = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/;
const IPV6_LITERAL_RE =
  /(?:^|[\s[\]/])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:$|[\s[\]/])/i;

export type UmamiScalar = string | number | boolean;

export interface UmamiSendBody {
  type: 'event';
  payload: Record<string, unknown>;
}

export function containsIpLiteral(value: string): boolean {
  if (IPV4_LITERAL_RE.test(value)) return true;
  if (value.includes(':') && IPV6_LITERAL_RE.test(value) && /[0-9a-f]:/i.test(value)) {
    return true;
  }
  return false;
}

export function cleanData(value: unknown): Record<string, UmamiScalar> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, UmamiScalar> = {};
  let count = 0;

  for (const [rawKey, v] of Object.entries(value)) {
    if (count >= 12) break;
    const key = rawKey.trim().slice(0, 50);
    if (!key || BLOCKED_DATA_KEYS.has(key.toLowerCase())) continue;

    if (typeof v === 'string') {
      const trimmed = v.slice(0, 200);
      if (containsIpLiteral(trimmed)) continue;
      out[key] = trimmed;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) continue;
      out[key] = v;
    } else if (typeof v === 'boolean') {
      out[key] = v;
    } else {
      continue;
    }
    count += 1;
  }

  return Object.keys(out).length > 0 ? out : null;
}

export function cleanUmamiBody(
  input: unknown,
  website: string,
): UmamiSendBody | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;

  const type = raw.type === undefined ? 'event' : raw.type;
  if (type !== 'event') return null;

  const payload: Record<string, unknown> = { website };
  for (const key of STRING_FIELDS) {
    const val = raw[key];
    if (typeof val !== 'string') continue;
    const sliced = val.slice(0, 500);
    if ((key === 'url' || key === 'referrer' || key === 'title') && containsIpLiteral(sliced)) {
      payload[key] = '/';
      continue;
    }
    payload[key] = sliced;
  }

  const data = cleanData(raw.data);
  if (data) payload.data = data;

  return { type: 'event', payload };
}
