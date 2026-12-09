/**
 * Umami 上报前的路径 / 查询串 / 来源清洗（纯函数，浏览器和服务器共用，可单元测试）。
 *
 * 隐私原则：
 * - 剥离 `?ip=` 原文（统一折算为 `?mode=lookup`）与一次性 `?t=`、`?aoff=` 参数；
 * - 查询串仅保留营销/渠道归因参数（utm_* 与广告点击 ID）；
 * - 来源仅保留外站 origin（同站跳转不重复记来源）。
 */

const KEPT_QUERY_RE =
  /^(?:utm_(?:source|medium|campaign|term|content)|gclid|fbclid|msclkid|ttclid|twclid|li_fat_id)$/;

const PATH_IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function cleanPath(pathname: string): string {
  const normalized = pathname.trim() || '/';
  const cleanSegs = normalized
    .split('/')
    .map((seg) => (PATH_IPV4_RE.test(seg) ? '[ip]' : seg));
  const joined = cleanSegs.join('/') || '/';
  if (joined.length > 1 && joined.endsWith('/')) {
    return joined.slice(0, -1);
  }
  return joined.startsWith('/') ? joined : `/${joined}`;
}

export function cleanQuery(search: string): string {
  if (!search) return '';
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const kept = new URLSearchParams();

  if (params.has('ip') && params.get('ip')?.trim()) {
    kept.set('mode', 'lookup');
  }

  for (const [key, value] of params) {
    if (!KEPT_QUERY_RE.test(key)) continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    kept.set(key, trimmed.slice(0, key.startsWith('utm_') ? 100 : 255));
  }

  const serialized = kept.toString();
  return serialized ? `?${serialized}` : '';
}

export function cleanReferrer(referrer: string, currentHost: string): string {
  if (!referrer) return '';
  try {
    const parsed = new URL(referrer);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.host === currentHost ? '' : `${parsed.origin}/`;
  } catch {
    return '';
  }
}
