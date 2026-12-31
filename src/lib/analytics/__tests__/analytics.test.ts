import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAnalyticsPage } from '../client';
import { getFirstTouchAttributes, parseFirstTouchFromUrl } from '../first-touch';
import { hasOptOutCookie, isClientOptedOut, readCookieValue } from '../opt-out';
import { cleanData, cleanUmamiBody, containsIpLiteral } from '../payload';
import { handleUmamiProxyRequest } from '../proxy-handler';
import {
  extractUmamiClientIp,
  FALLBACK_BROWSER_UA,
  resolveUmamiUserAgent,
  sendUmamiServerEvent,
} from '../umami-server';
import { cleanPath, cleanQuery, cleanReferrer } from '../url-clean';

describe('analytics privacy & Umami first-party relay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('strips raw IP and token query params while preserving UTM attribution', () => {
    expect(cleanQuery('?ip=73.158.20.5&utm_source=linuxdo&utm_medium=post&t=abc123&aoff=1')).toBe(
      '?mode=lookup&utm_source=linuxdo&utm_medium=post',
    );
    expect(cleanQuery('?ip=2606:4700::1')).toBe('?mode=lookup');
    expect(cleanQuery('?foo=bar&t=xyz')).toBe('');
    expect(cleanQuery('?m=abc12345&utm_source=qr')).toBe('?utm_source=qr');
    expect(cleanQuery('?m=abc12345')).toBe('');
    expect(cleanQuery('?ip=73.158.20.5&ref=ipqc-toolkit&agent=claude-code')).toBe(
      '?mode=lookup&utm_source=ipqc-toolkit&utm_medium=ai_tool&utm_campaign=claude-code',
    );
    expect(cleanQuery('?ref=ipqc-toolkit&agent=203.0.113.5')).toBe(
      '?utm_source=ipqc-toolkit&utm_medium=ai_tool&utm_campaign=unknown',
    );
    expect(cleanQuery('?ref=external-random')).toBe('');

    expect(cleanPath('/claude/')).toBe('/claude');
    expect(cleanPath('/api/ip/73.158.20.5')).toBe('/api/ip/[ip]');

    expect(cleanReferrer('https://linux.do/t/topic/12345', 'ipqc.cc')).toBe('https://linux.do/');
    expect(cleanReferrer('https://ipqc.cc/claude?ip=1.1.1.1', 'ipqc.cc')).toBe('');
    expect(cleanReferrer('javascript:alert(1)', 'ipqc.cc')).toBe('');
  });

  it('drops blocked keys and any IPv4/IPv6 literals from event data', () => {
    expect(containsIpLiteral('73.158.20.5')).toBe(true);
    expect(containsIpLiteral('2606:4700:4700::1111')).toBe(true);
    expect(containsIpLiteral('residential')).toBe(false);

    const cleaned = cleanData({
      ip: '73.158.20.5',
      ptr: 'c-73-158-20-5.hsd1.ca.comcast.net',
      asn: 7922,
      leaked_note: '203.0.113.10 is here',
      v6_note: '2001:4860:4860::8888',
      ip_type: 'residential',
      ip_type_reason: 'known_residential_whitelist',
      ptr_status: 'found',
      has_split_egress: false,
      unavailable_count: 1,
    });

    expect(cleaned).toEqual({
      ip_type: 'residential',
      ip_type_reason: 'known_residential_whitelist',
      ptr_status: 'found',
      has_split_egress: false,
      unavailable_count: 1,
    });

    const sanitizedBody = cleanUmamiBody(
      {
        type: 'event',
        website: 'attacker-site',
        url: '/?ip=73.158.20.5',
        name: 'scan_completed',
        data: { ip_type: 'business', target_ip: '129.250.35.250' },
      },
      'real-site-uuid',
    );

    expect(sanitizedBody).toEqual({
      type: 'event',
      payload: {
        website: 'real-site-uuid',
        url: '/',
        name: 'scan_completed',
        data: { ip_type: 'business' },
      },
    });
    expect(cleanUmamiBody({ type: 'identify' }, 'real-site-uuid')).toBeNull();
  });

  it('handles opt-out cookies, umami.disabled, and webdriver detection', () => {
    expect(readCookieValue('foo=1; aoff=1; bar=2', 'aoff')).toBe('1');
    expect(hasOptOutCookie('aoff=1')).toBe(true);
    expect(hasOptOutCookie('aoff=0')).toBe(false);
    expect(hasOptOutCookie(null)).toBe(false);
    // Node environment without window is always opted out on client check
    expect(isClientOptedOut()).toBe(true);
  });

  it('extracts write-once first touch safely without keeping IP or query secrets', () => {
    const touch = parseFirstTouchFromUrl({
      href: 'https://ipqc.cc/claude?ip=203.0.113.16&utm_source=x&utm_medium=social&utm_campaign=launch',
      referrer: 'https://t.co/xyz123',
      host: 'ipqc.cc',
      nowIso: '2026-12-09T12:00:00.000Z',
    });

    expect(touch).toEqual({
      referrer: 'https://t.co',
      utmSource: 'x',
      utmMedium: 'social',
      utmCampaign: 'launch',
      landingPath: '/claude',
      seenAt: '2026-12-09T12:00:00.000Z',
    });

    const toolkitTouch = parseFirstTouchFromUrl({
      href: 'https://ipqc.cc/?ip=203.0.113.16&ref=ipqc-toolkit&agent=codex',
      referrer: '',
      host: 'ipqc.cc',
      nowIso: '2026-12-10T01:00:00.000Z',
    });
    expect(toolkitTouch).toEqual({
      referrer: null,
      utmSource: 'ipqc-toolkit',
      utmMedium: 'ai_tool',
      utmCampaign: 'codex',
      landingPath: '/',
      seenAt: '2026-12-10T01:00:00.000Z',
    });

    const injectedTouch = parseFirstTouchFromUrl({
      href: 'https://ipqc.cc/?ref=ipqc-toolkit&agent=198.51.100.7&utm_term=2001:4860::1',
      referrer: '',
      host: 'ipqc.cc',
      nowIso: '2026-12-10T01:00:00.000Z',
    });
    expect(injectedTouch.utmSource).toBe('ipqc-toolkit');
    expect(injectedTouch.utmMedium).toBe('ai_tool');
    expect(injectedTouch.utmCampaign).toBe('unknown');

    // Node 无 window 时安全返回空属性
    expect(getFirstTouchAttributes()).toEqual({});
  });

  it('drops opt-out requests at /api/e, enforces size/schema, forwards x-pw-client-ip & cache, and sets zero cookies', async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ cache: 'signed-umami-cache-token' }), { status: 200 });
    });

    // 1. aoff=1 cookie -> 204 immediately without calling upstream
    const optOutRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: {
          cookie: 'aoff=1',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ type: 'event', url: '/' }),
      }),
      { base: 'https://stats.bozhouai.com', website: 'site-123' },
      fetchSpy as unknown as typeof fetch,
    );
    expect(optOutRes.status).toBe(204);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. oversized -> 413
    const bigRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'x'.repeat(5000),
      }),
      { base: 'https://stats.bozhouai.com', website: 'site-123' },
      fetchSpy as unknown as typeof fetch,
    );
    expect(bigRes.status).toBe(413);

    // 3. normal event -> forwards x-pw-client-ip, x-umami-cache, overwrites website, returns cache only, zero Set-Cookie
    const okRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.42',
          'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0',
        },
        body: JSON.stringify({
          type: 'event',
          website: 'spoofed',
          url: '/?mode=lookup&utm_source=nodeseek',
          hostname: 'ipqc.cc',
          name: 'share_export',
          data: { format: 'markdown_copy', mask_ip: true, target_ip: '203.0.113.42' },
          cache: 'prev-cache-token',
        }),
      }),
      { base: 'https://stats.bozhouai.com', website: 'site-123' },
      fetchSpy as unknown as typeof fetch,
    );

    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('set-cookie')).toBeNull();
    expect(await okRes.json()).toEqual({ ok: true, cache: 'signed-umami-cache-token' });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(targetUrl).toBe('https://stats.bozhouai.com/api/send');
    const hdrs = init.headers as Record<string, string>;
    expect(hdrs['x-pw-client-ip']).toBe('203.0.113.42');
    expect(hdrs['x-umami-cache']).toBe('prev-cache-token');
    const sent = JSON.parse(String(init.body));
    expect(sent.payload.website).toBe('site-123');
    expect(sent.payload.data).toEqual({ format: 'markdown_copy', mask_ip: true });
  });

  it('extracts client IP and sends server cli_text_hit with browser fallback UA when UA is curl', async () => {
    const h = new Headers({
      'x-forwarded-for': '198.51.100.7, 10.0.0.1',
      'user-agent': 'curl/8.7.1',
    });
    expect(extractUmamiClientIp(h)).toBe('198.51.100.7');

    const fetchSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    const sent = await sendUmamiServerEvent(
      {
        name: 'cli_text_hit',
        url: '/?mode=lookup',
        data: { format: 'text', is_lookup: true, has_token: false },
        clientIp: '198.51.100.7',
        userAgent: 'curl/8.7.1',
      },
      { base: 'https://stats.bozhouai.com', website: 'site-123' },
      fetchSpy as unknown as typeof fetch,
    );

    expect(sent).toBe(true);
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    const hdrs = init.headers as Record<string, string>;
    expect(hdrs['x-pw-client-ip']).toBe('198.51.100.7');
    expect(hdrs['user-agent']).toBe(FALLBACK_BROWSER_UA);
    expect(JSON.parse(String(init.body)).payload.data).toEqual({
      format: 'text',
      is_lookup: true,
      has_token: false,
    });

    // ipqc-toolkit/* 与其它非浏览器 UA 均回退为 FALLBACK_BROWSER_UA，且不传 clientIp 时不带 x-pw-client-ip
    expect(resolveUmamiUserAgent('ipqc-toolkit/0.1.0 (tool=residential; agent=claude-code)')).toBe(
      FALLBACK_BROWSER_UA,
    );
    expect(resolveUmamiUserAgent('Mozilla/5.0 (Macintosh) Safari/537.36')).toContain('Mozilla/5.0');

    const toolkitSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    const toolOk = await sendUmamiServerEvent(
      {
        name: 'tool_call',
        url: '/api/tools/v1/residential',
        data: {
          tool: 'residential',
          agent: 'claude-code',
          version: '0.1.0',
          tier: 'gates_1_4_pass',
        },
        userAgent: 'ipqc-toolkit/0.1.0 (tool=residential; agent=claude-code)',
      },
      { base: 'https://stats.bozhouai.com', website: 'site-123' },
      toolkitSpy as unknown as typeof fetch,
    );
    expect(toolOk).toBe(true);
    const [, toolInit] = toolkitSpy.mock.calls[0] as unknown as [string, RequestInit];
    const toolHdrs = toolInit.headers as Record<string, string>;
    expect(toolHdrs['user-agent']).toBe(FALLBACK_BROWSER_UA);
    expect(toolHdrs['x-pw-client-ip']).toBeUndefined();
  });

  it('resolves all tool and localized benchmark paths in resolveAnalyticsPage', () => {
    expect(resolveAnalyticsPage('/residential-ip-check')).toBe('residential_ip_check');
    expect(resolveAnalyticsPage('/native-ip-check')).toBe('native_ip_check');
    expect(resolveAnalyticsPage('/ip-blacklist-check')).toBe('ip_blacklist_check');
    expect(resolveAnalyticsPage('/vps-ip-check')).toBe('vps_ip_check');
    expect(resolveAnalyticsPage('/tiktok-ip-check')).toBe('tiktok_ip_check');
    expect(resolveAnalyticsPage('/tiktok-ip-check/')).toBe('tiktok_ip_check');
    expect(resolveAnalyticsPage('/muse')).toBe('muse');
    expect(resolveAnalyticsPage('/muse/')).toBe('muse');
    expect(resolveAnalyticsPage('/ip-outbound-test')).toBe('ip_outbound_test');
    expect(resolveAnalyticsPage('/webrtc-leak-test')).toBe('webrtc_leak_test');
    expect(resolveAnalyticsPage('/dns-leak-test')).toBe('dns_leak_test');
    expect(resolveAnalyticsPage('/ipv6-test')).toBe('ipv6_test');
    expect(resolveAnalyticsPage('/network-boost')).toBe('network_boost');
    expect(resolveAnalyticsPage('/network-boost/')).toBe('network_boost');
    expect(resolveAnalyticsPage('/en/residential-ip-check')).toBe('en_residential_ip_check');
    expect(resolveAnalyticsPage('/en/ip-blacklist-check')).toBe('en_ip_blacklist_check');
    expect(resolveAnalyticsPage('/en/ip-fraud-score')).toBe('en_ip_fraud_score');
    expect(resolveAnalyticsPage('/en/tiktok-ip-check')).toBe('en_tiktok_ip_check');
    expect(resolveAnalyticsPage('/en/tiktok-ip-check/')).toBe('en_tiktok_ip_check');
    expect(resolveAnalyticsPage('/en/ip-leak-test')).toBe('en_ip_leak_test');
    expect(resolveAnalyticsPage('/en/ipv6-test')).toBe('en_ipv6_test');
    expect(resolveAnalyticsPage('/en/benchmarks')).toBe('en_benchmarks');
    expect(resolveAnalyticsPage('/en/benchmarks/')).toBe('en_benchmarks');
    expect(resolveAnalyticsPage('/guides/google-unusual-traffic-check')).toBe('guide');
    expect(resolveAnalyticsPage('/guides/claude-kyc-verification')).toBe('guide');
    expect(resolveAnalyticsPage('/codex')).toBe('codex');
    expect(resolveAnalyticsPage('/codex/')).toBe('codex');
  });
});
