import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  EgressComparisonPanel,
  formatEgressHeaderStats,
} from '@/components/inspector/DetailsSection';
import {
  AI_EGRESS_PROBES,
  HOME_EGRESS_PROBES,
  HOME_MAJOR_CONNECTIVITY_PROBES,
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
        return makeResponse('ip=2408:8000:abc:d4f0::1\nloc=CN\ncolo=JXG\n');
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
    expect(bundle.domesticDirectIpv6).toBe('2408:8000:abc:d4f0::1');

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

  it('expands runEgressProbe to 18 verified CORS endpoints, extracts trace & JSON IPs, and excludes non-CORS/broken targets', async () => {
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
      if (url.includes('www.cloudflare-cn.com/cdn-cgi/trace')) {
        return makeResponse('ip=198.51.100.240\nloc=CN\ncolo=JXG\n');
      }
      if (url.includes('myip.ipip.net/json')) {
        return makeResponse(
          JSON.stringify({
            ret: 'ok',
            data: { ip: '198.51.100.240', location: ['中国', '浙江', '杭州', '', '联通'] },
          }),
        );
      }
      if (url.includes('github.com/favicon.ico')) {
        return makeResponse('');
      }
      if (url.includes('api64.ipify.org')) {
        return makeResponse(JSON.stringify({ ip: '203.0.113.16' }), {
          headers: { 'access-control-allow-origin': '*' },
        });
      }
      if (url.includes('get.geojs.io/v1/ip.json')) {
        return makeResponse(JSON.stringify({ ip: '203.0.113.16' }), {
          headers: { 'access-control-allow-origin': '*' },
        });
      }
      if (url.includes('/cdn-cgi/trace')) {
        return makeResponse('ip=203.0.113.16\nloc=US\ncolo=LAX\nwarp=off\n', {
          headers: { 'access-control-allow-origin': '*' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const bundle = await runEgressProbe({
      timeoutMs: 2000,
      fetchImpl: mockFetch,
    });

    const forbiddenTargets = ['discord', 'pypi', 'seeip', 'huggingface', 'cursor', 'vercel'];
    for (const target of forbiddenTargets) {
      expect(requestedUrls.some((u) => u.includes(target))).toBe(false);
    }

    const data = bundle.probe.data!;
    expect(data.endpoints).toHaveLength(18);
    expect(data.reachableCount).toBe(17);
    expect(data.connectivityOnlyCount).toBe(1);
    expect(data.comparableIpv4Count).toBe(16);
    expect(data.comparableIpv6Count).toBe(0);

    const githubEp = data.endpoints.find((e) => e.id === 'github');
    expect(githubEp?.reachable).toBe(true);
    expect(githubEp?.echoesIp).toBe(false);
    expect(githubEp?.ip).toBeNull();

    for (const id of [
      'anthropic',
      'claude_com',
      'openai',
      'perplexity',
      'npm',
      'x',
      'stackoverflow',
      'notion',
      'ipify_dual',
      'geojs',
    ]) {
      const ep = data.endpoints.find((e) => e.id === id);
      expect(ep, `missing endpoint ${id}`).toBeDefined();
      expect(ep?.reachable).toBe(true);
      expect(ep?.echoesIp).toBe(true);
      expect(ep?.ip).toBe('203.0.113.16');
    }
  });

  it('excludes connectivity-only (echoesIp: false) endpoints from comparable IP denominator while counting them in reachableCount', () => {
    const result = evaluateEgressEndpoints([
      {
        id: 'claude',
        label: 'Claude',
        category: 'ai',
        ip: '203.0.113.16',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 120,
        source: 'claude.ai/cdn-cgi/trace',
      },
      {
        id: 'chatgpt',
        label: 'ChatGPT',
        category: 'ai',
        ip: '203.0.113.16',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 130,
        source: 'chatgpt.com/cdn-cgi/trace',
      },
      {
        id: 'github',
        label: 'GitHub（连通性）',
        category: 'global',
        ip: null,
        reachable: true,
        echoesIp: false,
        status: 'ok',
        latencyMs: 140,
        source: 'github.com/favicon.ico (no-cors)',
      },
      {
        id: 'opaque_extra',
        label: 'Opaque',
        category: 'global',
        ip: '198.51.100.99',
        reachable: true,
        echoesIp: false,
        status: 'ok',
        latencyMs: 150,
        source: 'opaque',
      },
    ]);

    const data = result.data!;
    expect(data.reachableCount).toBe(4);
    expect(data.connectivityOnlyCount).toBe(2);
    expect(data.comparableIpv4Count).toBe(2);
    expect(data.comparableIpv6Count).toBe(0);
    expect(data.splitRoutingDetected).toBe(false);
    expect(data.uniqueIps).toEqual(['203.0.113.16']);

    const onlyConnectivity = evaluateEgressEndpoints([
      {
        id: 'github',
        label: 'GitHub（连通性）',
        category: 'global',
        ip: null,
        reachable: true,
        echoesIp: false,
        status: 'ok',
        latencyMs: 100,
        source: 'github.com/favicon.ico (no-cors)',
      },
    ]);
    expect(onlyConnectivity.data?.reachableCount).toBe(1);
    expect(onlyConnectivity.data?.connectivityOnlyCount).toBe(1);
    expect(onlyConnectivity.data?.comparableIpv4Count).toBe(0);
    expect(onlyConnectivity.data?.comparableIpv6Count).toBe(0);
    expect(onlyConnectivity.conclusion).toContain('仅测连通');
    expect(onlyConnectivity.conclusion).not.toContain('看到同一出口');
  });

  it('splits comparableIpv4Count vs comparableIpv6Count and compares only same-family IPs for egress consistency', () => {
    // Dual-stack: 1 unique IPv4 + 1 unique IPv6 across AI/global probes must NOT trigger cross-family split routing
    const dualStackConsistent = evaluateEgressEndpoints([
      {
        id: 'ipv4',
        label: '国际 IPv4 出口',
        category: 'ipv4',
        ip: '203.0.113.16',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 100,
        source: 'ipv4.icanhazip.com',
      },
      {
        id: 'claude',
        label: 'Claude',
        category: 'ai',
        ip: '203.0.113.16',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 110,
        source: 'claude.ai/cdn-cgi/trace',
      },
      {
        id: 'ipv6',
        label: '国际 IPv6 出口',
        category: 'ipv6',
        ip: '2606:4700:4700::1111',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 120,
        source: 'ipv6.icanhazip.com',
      },
      {
        id: 'openai',
        label: 'OpenAI 官网',
        category: 'ai',
        ip: '2606:4700:4700::1111',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 130,
        source: 'openai.com/cdn-cgi/trace',
      },
      {
        id: 'github',
        label: 'GitHub（连通性）',
        category: 'global',
        ip: null,
        reachable: true,
        echoesIp: false,
        status: 'ok',
        latencyMs: 140,
        source: 'github.com/favicon.ico (no-cors)',
      },
    ]);

    expect(dualStackConsistent.status).toBe('ok');
    expect(dualStackConsistent.data?.reachableCount).toBe(5);
    expect(dualStackConsistent.data?.connectivityOnlyCount).toBe(1);
    expect(dualStackConsistent.data?.comparableIpv4Count).toBe(2);
    expect(dualStackConsistent.data?.comparableIpv6Count).toBe(2);
    expect(dualStackConsistent.data?.splitRoutingDetected).toBe(false);

    // Same-family IPv6 split must still be detected
    const v6Split = evaluateEgressEndpoints([
      {
        id: 'ipv6',
        label: '国际 IPv6 出口',
        category: 'ipv6',
        ip: '2606:4700:4700::1111',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 100,
        source: 'ipv6.icanhazip.com',
      },
      {
        id: 'ipify_dual',
        label: 'ipify 双栈',
        category: 'global',
        ip: '2001:4860:4860::8888',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 110,
        source: 'api64.ipify.org',
      },
    ]);
    expect(v6Split.data?.comparableIpv4Count).toBe(0);
    expect(v6Split.data?.comparableIpv6Count).toBe(2);
    expect(v6Split.data?.splitRoutingDetected).toBe(true);
  });

  it('renders split reachable vs comparable same-family IP stats and 仅测连通 badge in DetailsSection egress panel', () => {
    const summary = formatEgressHeaderStats({
      reachableCount: 17,
      comparableIpv4Count: 16,
      comparableIpv6Count: 0,
      connectivityOnlyCount: 1,
      primaryVersion: 4,
    });
    expect(summary).toContain('可达 17 站');
    expect(summary).toContain('可比对同族 IP 16 站');
    expect(summary).toContain('仅测连通 1 站');

    const evaluated = evaluateEgressEndpoints([
      {
        id: 'claude',
        label: 'Claude',
        category: 'ai',
        ip: '203.0.113.16',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 120,
        source: 'claude.ai/cdn-cgi/trace',
      },
      {
        id: 'github',
        label: 'GitHub（连通性）',
        category: 'global',
        ip: null,
        reachable: true,
        echoesIp: false,
        status: 'ok',
        latencyMs: 140,
        source: 'github.com/favicon.ico (no-cors)',
        note: '仅测网络连通（不回显出口 IP）',
      },
    ]);

    const html = renderToStaticMarkup(
      React.createElement(EgressComparisonPanel, {
        egress: evaluated.data,
        reportIp: '203.0.113.16',
        reportVersion: 4,
        maskIp: false,
        filter: 'all',
        mounted: true,
      }),
    );

    expect(html).toContain('可达 2 站 · 可比对同族 IP 1 站 · 仅测连通 1 站');
    expect(html).toContain('仅测连通');
    expect(html).toContain('可连通');
    expect(html).toContain('203.0.113.16');
  });

  it('enforces 22 verified non-AI trace URLs + 11 static probes on home profile with progressive callbacks', async () => {
    const aiDomains = [
      'claude.ai',
      'claude.com',
      'anthropic.com',
      'chatgpt.com',
      'openai.com',
      'perplexity.ai',
      'gemini.google.com',
      'generativelanguage.googleapis.com',
    ];
    expect(HOME_EGRESS_PROBES).toHaveLength(22);
    expect(new Set(HOME_EGRESS_PROBES.map((p) => p.url)).size).toBe(22);
    for (const p of HOME_EGRESS_PROBES) {
      expect(p.category).toBe('global');
      expect(aiDomains.some((d) => p.url.includes(d))).toBe(false);
    }
    expect(HOME_EGRESS_PROBES.some((p) => p.url === 'https://www.shein.com/cdn-cgi/trace')).toBe(
      true,
    );
    expect(HOME_EGRESS_PROBES.some((p) => p.url === 'https://gitbook.com/cdn-cgi/trace')).toBe(true);
    expect(AI_EGRESS_PROBES.some((p) => p.category === 'ai')).toBe(true);

    expect(HOME_MAJOR_CONNECTIVITY_PROBES).toHaveLength(11);
    const forbiddenUrls = [
      'https://shein.com/cdn-cgi/trace',
      'https://discord.com/favicon.ico',
      'https://discord.com/cdn-cgi/trace',
      'https://ir.ebaystatic.com/favicon.ico',
      'https://www.instagram.com/favicon.ico',
      'https://www.facebook.com/robots.txt',
      'https://www.facebook.com/favicon.ico',
      'https://www.paypal.com/favicon.ico',
      'https://www.paypalobjects.com/favicon.ico',
    ];
    for (const bad of forbiddenUrls) {
      expect(HOME_EGRESS_PROBES.some((p) => p.url === bad)).toBe(false);
      expect(HOME_MAJOR_CONNECTIVITY_PROBES.some((p) => p.url === bad)).toBe(false);
    }

    const requestedUrls: string[] = [];
    const progressSnapshots: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes('ipv4.icanhazip.com')) return makeResponse('203.0.113.16\n');
      if (url.includes('ipv6.icanhazip.com') || url.includes('api6.ipify.org')) {
        throw new Error('no ipv6');
      }
      if (url.includes('api64.ipify.org') || url.includes('get.geojs.io')) {
        return makeResponse(JSON.stringify({ ip: '203.0.113.16', country: 'US' }));
      }
      if (url.includes('/cdn-cgi/trace')) {
        return makeResponse('ip=203.0.113.16\nloc=US\ncolo=LAX\nwarp=off\n');
      }
      if (url.includes('myip.ipip.net/json')) {
        return makeResponse(
          JSON.stringify({ ret: 'ok', data: { ip: '198.51.100.240', location: ['中国', '浙江'] } }),
        );
      }
      if (url.includes('discord.com') || url.includes('discordapp.com')) {
        return makeResponse('', { status: 403 });
      }
      return makeResponse('');
    };

    const bundle = await runEgressProbe({
      egressProfile: 'home',
      concurrency: 6,
      timeoutMs: 1500,
      fetchImpl: mockFetch,
      onProgress: (partial) => {
        progressSnapshots.push(partial.status);
      },
    });

    expect(progressSnapshots.length).toBeGreaterThan(0);
    expect(progressSnapshots.every((s) => s === 'running')).toBe(true);
    expect(bundle.traces.claude).toBeNull();
    expect(bundle.traces.chatgpt).toBeNull();
    expect(bundle.traces.cloudflare?.ip).toBe('203.0.113.16');
    expect(bundle.traces.chinaCf).toBeDefined();
    for (const url of requestedUrls) {
      expect(aiDomains.some((d) => url.includes(d))).toBe(false);
    }
    expect(bundle.probe.data?.summary).not.toContain('AI 站');
    expect(bundle.probe.suggestion ?? '').not.toContain('AI 站');

    const discordEp = bundle.probe.data?.endpoints.find((e) => e.id === 'discord');
    expect(discordEp?.reachable).toBe(false);
    expect(discordEp?.echoesIp).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(EgressComparisonPanel, {
        egress: bundle.probe.data,
        reportIp: '203.0.113.16',
        reportVersion: 4,
        maskIp: false,
        filter: 'all',
        mounted: true,
      }),
    );
    expect(html).toContain('社媒与内容');
    expect(html).toContain('跨境电商');
    expect(html).toContain('开发与云服务');
    expect(html).toContain('资源请求完成');
    expect(html).not.toContain('可用');
    expect(html).not.toContain('能用');
  });
});
