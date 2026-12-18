/**
 * 首页「网络连通性」核心探测与管理逻辑单元测试
 */
import { describe, expect, it, vi } from 'vitest';
import {
  appendConnectivitySample,
  classifySampleTier,
  computeConnectivityJitterMs,
  computeSparkBarPercent,
  computeSteadyLatencyMs,
  CONNECTIVITY_PACKS,
  DEFAULT_CONNECTIVITY_SITES,
  loadConnectivityPrefs,
  loadConnectivitySites,
  MAX_CONNECTIVITY_SITES,
  MAX_HISTORY_SAMPLES,
  mergeConnectivitySites,
  parseCustomConnectivityInput,
  probeConnectivitySite,
  probeConnectivitySiteBurst,
  saveConnectivityPrefs,
  saveConnectivitySites,
  seedConnectivityFromEgress,
  SLOW_LATENCY_THRESHOLD_MS,
  summarizeConnectivity,
  type ConnectivitySiteConfig,
  type StorageLike,
} from '../connectivity';
import type { EgressReport } from '@/types/ipqc';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('connectivity defaults & packs', () => {
  it('默认 7 站包含 AI + 通用高频混合，全部配置均无违禁词「能用」', () => {
    expect(DEFAULT_CONNECTIVITY_SITES.map((s) => s.id)).toEqual([
      'google',
      'youtube',
      'github',
      'cloudflare',
      'claude',
      'chatgpt',
      'wechat',
    ]);
    expect(CONNECTIVITY_PACKS.length).toBeGreaterThanOrEqual(6);
    const serialized = JSON.stringify({ DEFAULT_CONNECTIVITY_SITES, CONNECTIVITY_PACKS });
    expect(serialized).not.toMatch(/能用/);
  });
});

describe('parseCustomConnectivityInput（安全校验与规范化）', () => {
  it('规范化公网域名，命中内置站时复用已核验探针，自定义路径保持原路径', () => {
    const builtinHit = parseCustomConnectivityInput('', 'github.com');
    expect(builtinHit.ok).toBe(true);
    if (builtinHit.ok) {
      expect(builtinHit.site.id).toBe('github');
      expect(builtinHit.site.method).toBe('cors');
    }

    const customDomain = parseCustomConnectivityInput('示例站', 'example.org');
    expect(customDomain.ok).toBe(true);
    if (customDomain.ok) {
      expect(customDomain.site.id).toBe('custom:example.org');
      expect(customDomain.site.name).toBe('示例站');
      expect(customDomain.site.probeUrl).toBe('https://example.org/favicon.ico');
      expect(customDomain.site.method).toBe('no-cors');
    }

    const customTrace = parseCustomConnectivityInput('', 'https://dash.example.com/cdn-cgi/trace');
    expect(customTrace.ok).toBe(true);
    if (customTrace.ok) {
      expect(customTrace.site.method).toBe('cf-trace');
      expect(customTrace.site.probeUrl).toBe('https://dash.example.com/cdn-cgi/trace');
    }
  });

  it('严格拦截私网、回环、本地域名、危险协议与凭据', () => {
    for (const bad of [
      '',
      'localhost',
      'http://127.0.0.1:8080',
      'http://192.168.1.1',
      'http://10.0.0.5',
      'http://router.local',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://user:pass@example.com',
    ]) {
      const res = parseCustomConnectivityInput('', bad);
      expect(res.ok, `should reject ${bad}`).toBe(false);
    }
  });
});

describe('storage & merging', () => {
  it('本地存储可持久化站点与偏好，并自动去重与遵守上限', () => {
    const storage = createMemoryStorage();
    expect(loadConnectivitySites(storage)).toHaveLength(7);

    const custom = parseCustomConnectivityInput('Example', 'example.org');
    expect(custom.ok).toBe(true);
    if (!custom.ok) return;

    const merged = mergeConnectivitySites(DEFAULT_CONNECTIVITY_SITES, [
      DEFAULT_CONNECTIVITY_SITES[0],
      custom.site,
    ]);
    expect(merged.addedCount).toBe(1);
    expect(merged.sites).toHaveLength(8);
    expect(saveConnectivitySites(merged.sites, storage)).toBe(true);
    expect(loadConnectivitySites(storage).map((s) => s.id)).toContain('custom:example.org');

    // 超出上限截断
    const overflow: ConnectivitySiteConfig[] = Array.from({ length: 45 }, (_, i) => ({
      id: `custom:site-${i}.example.com`,
      name: `Site ${i}`,
      host: `site-${i}.example.com`,
      probeUrl: `https://site-${i}.example.com/favicon.ico`,
      method: 'no-cors',
      category: 'custom',
    }));
    const cappedRes = mergeConnectivitySites(DEFAULT_CONNECTIVITY_SITES, overflow);
    expect(cappedRes.sites).toHaveLength(MAX_CONNECTIVITY_SITES);
    expect(cappedRes.capped).toBe(true);

    // 偏好读写
    expect(loadConnectivityPrefs(storage).skipFirstHandshake).toBe(false);
    saveConnectivityPrefs({ skipFirstHandshake: true }, storage);
    expect(loadConnectivityPrefs(storage).skipFirstHandshake).toBe(true);
  });
});

describe('probeConnectivitySite & egress reuse', () => {
  it('cf-trace 成功解析出口 IP、地区和边缘节点', async () => {
    const mockFetch = vi.fn(async () =>
      new Response('fl=123\nip=203.0.113.16\nloc=US\ncolo=SJC\n', { status: 200 }),
    ) as unknown as typeof fetch;

    const cfSite = DEFAULT_CONNECTIVITY_SITES.find((s) => s.id === 'cloudflare')!;
    const res = await probeConnectivitySite(cfSite, { fetchImpl: mockFetch });
    expect(res.sample.ok).toBe(true);
    expect(res.sample.exitIp).toBe('203.0.113.16');
    expect(res.sample.exitCountry).toBe('US');
    expect(res.sample.exitColo).toBe('SJC');
    expect(res.errorNote).toBeNull();
  });

  it('skipFirstHandshake 开启时预热一次再测正式 RTT', async () => {
    const mockFetch = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    const google = DEFAULT_CONNECTIVITY_SITES.find((s) => s.id === 'google')!;
    const res = await probeConnectivitySite(google, {
      fetchImpl: mockFetch,
      skipFirstHandshake: true,
    });
    expect(res.sample.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('seedConnectivityFromEgress 正确复用首屏 egress 端点，历史上限保持 10 格', () => {
    const egress: EgressReport = {
      ipv4: '203.0.113.16',
      ipv6: null,
      hasIpv6: false,
      chinaIp: '198.51.100.240',
      splitRoutingDetected: true,
      uniqueIps: ['203.0.113.16', '198.51.100.240'],
      summary: '',
      endpoints: [
        {
          id: 'cloudflare',
          label: 'Cloudflare',
          category: 'global',
          ip: '203.0.113.16',
          country: 'US',
          colo: 'LAX',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 142,
          source: 'www.cloudflare.com/cdn-cgi/trace',
        },
        {
          id: 'github',
          label: 'GitHub',
          category: 'global',
          ip: null,
          reachable: true,
          echoesIp: false,
          status: 'ok',
          latencyMs: 188,
          source: 'github.githubassets.com',
        },
      ],
    };

    const seeded = seedConnectivityFromEgress(DEFAULT_CONNECTIVITY_SITES, egress, 1000);
    expect(seeded.cloudflare?.status).toBe('ok');
    expect(seeded.cloudflare?.latencyMs).toBe(142);
    expect(seeded.cloudflare?.exitColo).toBe('LAX');
    expect(seeded.github?.latencyMs).toBe(188);
    expect(seeded.google).toBeUndefined();

    // 连续追加 15 次样本，仅保留最近 MAX_HISTORY_SAMPLES 条
    let state = seeded.cloudflare;
    for (let i = 0; i < 15; i += 1) {
      state = appendConnectivitySample(state, { ok: true, latencyMs: 100 + i * 10, at: 2000 + i });
    }
    expect(state.history).toHaveLength(MAX_HISTORY_SAMPLES);
    expect(classifySampleTier({ ok: true, latencyMs: 120, at: 1 })).toBe('fast');
    expect(classifySampleTier({ ok: true, latencyMs: 520, at: 1 })).toBe('good');
    expect(classifySampleTier({ ok: true, latencyMs: 1350, at: 1 })).toBe('slow');
    expect(classifySampleTier({ ok: false, latencyMs: null, at: 1 })).toBe('bad');
    expect(computeSparkBarPercent({ ok: true, latencyMs: 120, at: 1 })).toBeGreaterThan(20);

    const summary = summarizeConnectivity(DEFAULT_CONNECTIVITY_SITES, {
      cloudflare: seeded.cloudflare!,
      github: seeded.github!,
    });
    expect(summary).toEqual({
      total: 7,
      tested: 2,
      reachable: 2,
      failed: 0,
      medianMs: 165,
    });
  });

  it('连续轻测自动补满样本、首包失败立即早停，并统一稳态延迟与色阶阈值', async () => {
    // 1. 统一色阶阈值：卡片状态与柱子颜色对齐 SLOW_LATENCY_THRESHOLD_MS
    expect(classifySampleTier({ ok: true, latencyMs: SLOW_LATENCY_THRESHOLD_MS - 1, at: 1 })).toBe('good');
    expect(classifySampleTier({ ok: true, latencyMs: SLOW_LATENCY_THRESHOLD_MS, at: 1 })).toBe('slow');
    const borderState = appendConnectivitySample(undefined, {
      ok: true,
      latencyMs: SLOW_LATENCY_THRESHOLD_MS,
      at: 1,
    });
    expect(borderState.status).toBe('slow');

    // 2. 稳态中位数与抖动：剔除第 1 次冷握手尖峰
    const samples = [
      { ok: true, latencyMs: 850, at: 1 },
      { ok: true, latencyMs: 150, at: 2 },
      { ok: true, latencyMs: 160, at: 3 },
      { ok: true, latencyMs: 170, at: 4 },
    ];
    expect(computeSteadyLatencyMs(samples)).toBe(160);
    expect(computeConnectivityJitterMs(samples)).toBe(7);

    // 3. 连续轻测正常补满 5 格
    const google = DEFAULT_CONNECTIVITY_SITES.find((s) => s.id === 'google')!;
    const okFetch = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    const indices: number[] = [];
    await probeConnectivitySiteBurst(google, {
      samplesPerSite: 5,
      interSampleDelayMs: 0,
      fetchImpl: okFetch,
      onSample(_res, meta) {
        indices.push(meta.index);
      },
    });
    expect(indices).toEqual([1, 2, 3, 4, 5]);
    expect(okFetch).toHaveBeenCalledTimes(5);

    // 4. 首次探测即不可达时提前终止，不浪费后续 9 次请求
    const failFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    let failCount = 0;
    await probeConnectivitySiteBurst(google, {
      samplesPerSite: 10,
      interSampleDelayMs: 0,
      fetchImpl: failFetch,
      onSample(_res, meta) {
        failCount += 1;
        expect(meta.finished).toBe(true);
      },
    });
    expect(failCount).toBe(1);
    expect(failFetch).toHaveBeenCalledTimes(1);
  });
});
