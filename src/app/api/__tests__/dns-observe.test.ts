import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRateLimitBuckets } from '@/lib/server/security';
import { POST } from '../dns-observe/route';

const token = 'a'.repeat(48),
  label = 'b'.repeat(32);
const call = (action: string, headers: Record<string, string> = {}) =>
  POST(
    new Request('https://ipqc.cc/api/dns-observe', {
      method: 'POST',
      headers: { 'x-ipqc-dns': action, ...headers },
    }),
  );
describe('DNS observation relay', () => {
  beforeEach(() => {
    clearRateLimitBuckets('dns:');
    vi.stubEnv('DNS_OBSERVER_URL', 'https://observer.example.org');
    vi.stubEnv('DNS_OBSERVER_KEY', 'z'.repeat(64));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    clearRateLimitBuckets('dns:');
  });
  it('does not forward client credentials, cookies or addresses and forbids caching', async () => {
    const fn = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ token, label, ignored: 'value' }),
    );
    vi.stubGlobal('fetch', fn);
    const r = await call('start', {
      cookie: 'abc=123',
      'cf-connecting-ip': '8.8.8.8',
      authorization: 'do-not-forward',
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(r.headers.get('x-robots-tag')).toContain('noindex');
    expect(await r.json()).toEqual({ token, label });
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe('https://observer.example.org/start');
    expect(init.headers).toEqual({ authorization: 'Bearer ' + 'z'.repeat(64) });
    expect(init.redirect).toBe('error');
  });
  it('rejects cross-site calls, malformed tickets and unconfigured requests before contacting the node', async () => {
    const fn = vi.fn();
    vi.stubGlobal('fetch', fn);
    expect((await call('start', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await call('result', { 'x-probe-token': 'invalid' })).status).toBe(400);
    expect((await call('other')).status).toBe(400);
    vi.stubEnv('DNS_OBSERVER_KEY', '');
    expect((await call('start')).status).toBe(503);
    expect(fn).not.toHaveBeenCalled();
  });
  it('never relays private or malformed addresses', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ ips: ['127.0.0.1', '10.0.0.1', '::1', 'junk', '8.8.8.8'] }),
    );
    const r = await call('result', { 'x-probe-token': token });
    expect((await r.json()).resolvers).toEqual([
      expect.objectContaining({ ip: '8.8.8.8', source: 'IPQC DNS' }),
    ]);
  });
  it('bounds repeated calls', async () => {
    const fn = vi.fn(async () => Response.json({ token, label }));
    vi.stubGlobal('fetch', fn);
    for (let i = 0; i < 45; i++) expect((await call('start')).status).toBe(200);
    expect((await call('start')).status).toBe(429);
    expect(fn).toHaveBeenCalledTimes(45);
  });
});
