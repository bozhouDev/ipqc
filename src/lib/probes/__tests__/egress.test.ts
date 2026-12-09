import { describe, expect, it } from 'vitest';
import {
  evaluateEgressEndpoints,
  getObservedIpv6Detail,
  resolveFastPublicIpv4,
  runEgressProbe,
} from '../egress';

function makeResponse(
  body: string,
  options: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(body, {
    status: options.status ?? 200,
    headers: options.headers,
  });
}

describe('egress', () => {
  it('uses domain endpoints (never bare 1.1.1.1) and attributes domestic IPv6 to its real source (never api6.ipify.org)', async () => {
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.includes('ipv4.icanhazip.com')) {
        return makeResponse('203.0.113.16\n');
      }
      if (url.includes('ipv6.icanhazip.com') || url.includes('api6.ipify.org')) {
        throw new Error('ECONNRESET');
      }
      if (url.includes('claude.ai/cdn-cgi/trace')) {
        return makeResponse('ip=203.0.113.16\nloc=US\ncolo=LAX\nwarp=off\n');
      }
      if (url.includes('chatgpt.com/cdn-cgi/trace')) {
        return makeResponse('ip=203.0.113.16\nloc=US\ncolo=LAX\nwarp=off\n');
      }
      if (url.includes('www.cloudflare.com/cdn-cgi/trace')) {
        return makeResponse('ip=203.0.113.16\nloc=US\ncolo=LAX\nwarp=off\n');
      }
      if (url.includes('gitlab.com/cdn-cgi/trace')) {
        return makeResponse('ip=203.0.113.16\nloc=US\ncolo=LAX\nwarp=off\n');
      }
      if (url.includes('github.com/favicon.ico')) {
        return makeResponse('');
      }
      if (url.includes('myip.ipip.net/json')) {
        return makeResponse(
          JSON.stringify({
            ret: 'ok',
            data: { ip: '198.51.100.240', location: ['中国', '浙江', '杭州', '', '联通'] },
          }),
        );
      }
      if (url.includes('www.cloudflare-cn.com/cdn-cgi/trace')) {
        return makeResponse('ip=2408:8000:abc:d4f1:1111:2222:3333:4444\nloc=CN\ncolo=JXG\n');
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const bundle = await runEgressProbe({
      timeoutMs: 2000,
      fetchImpl: mockFetch,
    });

    expect(requestedUrls.some((u) => u.includes('1.1.1.1'))).toBe(false);
    expect(requestedUrls.some((u) => u.includes('itdog.cn') || u.includes('bilibili.com'))).toBe(
      false,
    );

    const data = bundle.probe.data!;
    expect(data.ipv4).toBe('203.0.113.16');
    expect(data.chinaIp).toBe('198.51.100.240');
    expect(bundle.domesticDirectIpv6).toBe('2408:8000:abc:d4f1:1111:2222:3333:4444');

    // 验证 IPv6 来源归属绝不张冠李戴为 api6.ipify.org
    const v6Detail = getObservedIpv6Detail(data, 'US');
    expect(v6Detail.source).toBe('www.cloudflare-cn.com/cdn-cgi/trace');
    expect(v6Detail.source).not.toContain('api6.ipify.org');
    expect(v6Detail.providerHint).toBe('中国联通');
    expect(v6Detail.hasCrossRegionConflict).toBe(true);
    expect(v6Detail.scope).toBe('domestic_only');

    // 国内端点不因 category=china 亮告警
    const chinaCfEp = data.endpoints.find((e) => e.id === 'china_cf');
    expect(chinaCfEp?.status).toBe('ok');
  });

  it('reports honest not-measured wording when neither international nor domestic IPv6 is observed', () => {
    const probe = evaluateEgressEndpoints([
      {
        id: 'ipv4',
        label: '国际 IPv4 出口',
        category: 'ipv4',
        ip: '203.0.113.16',
        reachable: true,
        status: 'ok',
        latencyMs: 200,
        source: 'ipv4.icanhazip.com',
      },
      {
        id: 'ipv6',
        label: '国际 IPv6 出口',
        category: 'ipv6',
        ip: null,
        reachable: false,
        status: 'unknown',
        latencyMs: 1200,
        source: 'ipv6.icanhazip.com / api6.ipify.org',
        note: '本次未测得国际 IPv6 出口',
      },
    ]);

    const v6Detail = getObservedIpv6Detail(probe.data, 'US');
    expect(v6Detail.scope).toBe('none');
    expect(v6Detail.statusLabel).toBe('本次未测得');
    expect(v6Detail.summary).toContain('未测得');
    expect(v6Detail.summary).not.toContain('不会发生 IPv6 侧漏');
  });

  it('falls back to NetEase / ByteDance CDN HEAD response headers when ipip.net fails', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('necaptcha.nosdn.127.net')) {
        return makeResponse('', { headers: { 'cdn-user-ip': '114.80.10.22' } });
      }
      if (url.includes('api4.ipify.org')) {
        return makeResponse(JSON.stringify({ ip: '203.0.113.42' }));
      }
      throw new Error('simulated failure');
    };

    const bundle = await runEgressProbe({
      timeoutMs: 1500,
      fetchImpl: mockFetch,
    });

    expect(bundle.probe.data?.ipv4).toBe('203.0.113.42');
    expect(bundle.probe.data?.chinaIp).toBe('114.80.10.22');
    const cnEndpoint = bundle.probe.data?.endpoints.find((e) => e.id === 'china');
    expect(cnEndpoint?.source).toContain('necaptcha.nosdn.127.net');
  });

  it('flags risk when Claude and ChatGPT see different exit IPs', () => {
    const result = evaluateEgressEndpoints([
      {
        id: 'claude',
        label: 'Claude',
        category: 'ai',
        ip: '203.0.113.16',
        country: 'US',
        reachable: true,
        status: 'ok',
        latencyMs: 300,
        source: 'claude.ai/cdn-cgi/trace',
      },
      {
        id: 'chatgpt',
        label: 'ChatGPT',
        category: 'ai',
        ip: '104.28.20.1',
        country: 'JP',
        reachable: true,
        status: 'ok',
        latencyMs: 280,
        source: 'chatgpt.com/cdn-cgi/trace',
      },
    ]);

    expect(result.status).toBe('risk');
    expect(result.data?.splitRoutingDetected).toBe(true);
    expect(result.conclusion).toContain('不同 AI 平台看到了不同的出口 IP');
  });

  it('resolveFastPublicIpv4 prefers international exit over faster CN ipip.net, and falls back when intl fails', async () => {
    // 场景 1：myip.ipip.net 立即返回国内 IP，ipv4.icanhazip.com 30ms 后返回国际代理 IP -> 必须取国际 IP！
    const splitProxyFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('myip.ipip.net/json')) {
        return makeResponse(
          JSON.stringify({ ret: 'ok', data: { ip: '198.51.100.240', location: ['中国', '浙江'] } }),
        );
      }
      if (url.includes('ipv4.icanhazip.com')) {
        await new Promise((r) => setTimeout(r, 25));
        return makeResponse('203.0.113.16\n');
      }
      throw new Error('simulated timeout');
    };

    const proxyRes = await resolveFastPublicIpv4({
      timeoutMs: 1000,
      intlGraceMs: 250,
      fetchImpl: splitProxyFetch,
    });
    expect(proxyRes?.ip).toBe('203.0.113.16');
    expect(proxyRes?.source).toBe('ipv4.icanhazip.com');

    // 场景 2：全部国际源失败 -> 立即回退 myip.ipip.net/json 国内直连公网 IP
    const cnOnlyFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('myip.ipip.net/json')) {
        return makeResponse(
          JSON.stringify({ ret: 'ok', data: { ip: '198.51.100.240', location: ['中国', '浙江'] } }),
        );
      }
      throw new Error('blocked');
    };
    const cnRes = await resolveFastPublicIpv4({
      timeoutMs: 1000,
      intlGraceMs: 250,
      fetchImpl: cnOnlyFetch,
    });
    expect(cnRes?.ip).toBe('198.51.100.240');
    expect(cnRes?.country).toBe('CN');
  });
});
