import { getDatasetStore } from '@/lib/datasets/store';
import { parseIp } from '@/lib/datasets/ip-utils';
import { checkRateLimit, getRateLimitIdentity, jsonNoStore } from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Only two fixed upstream paths. Never forward cookies, IP headers or arbitrary request bodies.
export async function POST(request: Request) {
  const base = process.env.DNS_OBSERVER_URL;
  const secret = process.env.DNS_OBSERVER_KEY;
  const unavailable = () => jsonNoStore({ unavailable: true }, { status: 503 });
  if (!base || !secret || secret.length < 32 || !/^https:\/\/[a-z0-9.-]+$/.test(base))
    return unavailable();
  const token = request.headers.get('x-probe-token');
  const action = request.headers.get('x-ipqc-dns');
  if (
    request.headers.get('sec-fetch-site') &&
    request.headers.get('sec-fetch-site') !== 'same-origin'
  ) {
    return jsonNoStore({ error: 'origin' }, { status: 403 });
  }
  if (
    action === 'start'
      ? token !== null
      : action !== 'result' || !token || !/^[a-f0-9]{48}$/.test(token)
  ) {
    return jsonNoStore({ error: 'invalid' }, { status: 400 });
  }
  const id = getRateLimitIdentity(request.headers);
  if (
    !checkRateLimit('dns:' + action + ':' + id, 45, 60000).allowed ||
    !checkRateLimit('dns:' + action, 1200, 60000).allowed
  ) {
    return jsonNoStore({ error: 'busy' }, { status: 429, headers: { 'Retry-After': '60' } });
  }
  try {
    const res = await fetch(base + '/' + action, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + secret, ...(token ? { 'x-probe-token': token } : {}) },
      signal: AbortSignal.any([
        request.signal,
        AbortSignal.timeout(action === 'start' ? 1700 : 3200),
      ]),
    });
    if (!res.ok) return unavailable();
    const data = await res.json();
    if (action === 'start') {
      if (
        typeof data?.token !== 'string' ||
        !/^[0-9a-f]{48}$/.test(data.token) ||
        typeof data.label !== 'string' ||
        !/^[0-9a-f]{32}$/.test(data.label)
      )
        return unavailable();
      return jsonNoStore({ token: data.token, label: data.label });
    }
    if (!Array.isArray(data?.ips) || data.ips.length > 24) return unavailable();
    const resolvers = [];
    for (const raw of data.ips) {
      if (typeof raw !== 'string' || raw.length > 45) continue;
      const ip = parseIp(raw);
      if (!ip || ip.isPrivate || ip.isBogon) continue;
      // Offline lookup only. Resolver IPs never enter the IP report cache.
      const row = getDatasetStore().lookup(ip);
      resolvers.push({
        ip: ip.normalized,
        isp: row.asn.org,
        country: row.geo.countryCode ?? row.secondaryGeoCountry,
        source: 'IPQC DNS',
      });
    }
    return jsonNoStore({ resolvers });
  } catch {
    return unavailable();
  }
}
