import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Home from '@/app/page';
import Claude from '@/app/claude/page';
import Residential from '@/app/residential-ip-check/page';
import ChatGPT from '@/app/chatgpt/page';
import Gemini from '@/app/gemini/page';
import Blacklist from '@/app/ip-blacklist-check/page';
import NativeCheck from '@/app/native-ip-check/page';
import VpsCheck from '@/app/vps-ip-check/page';
import { IpsteadyPromo } from '@/components/ui/IpsteadyPromo';
import {
  assignEntry,
  isRuntimeConfigFailed,
  resetEntryTrialStateForTests,
  setActiveRuntimeConfig,
  trialFields,
} from '@/lib/analytics/entry-trial';
import {
  loadRuntimeExperiments,
  resetRuntimeExperimentsLoaderForTests,
  RUNTIME_CONFIG_TTL_MS,
  subscribeRuntimeExperimentsState,
} from '@/lib/analytics/runtime-experiments';
import * as useEntryTrialMod from '@/lib/analytics/use-entry-trial';
import {
  evaluatePromoPresentation,
  isAddressToolEligibleForPromo,
  isScanEligibleForPromo,
} from '@/lib/experiments/promo-gate';
import { buildDefaultRuntimeConfig } from '@/lib/experiments/schema';
import {
  appendSafePromoUtm,
  isIpsteadyIssueScenario,
  resolveIpsteadyDestination,
  resolveIpsteadyScenario,
  resolveIpsteadyScenarioCopy,
} from '@/lib/promo/ipsteady-scenarios';
import type {
  AiEnvironmentAssessment,
  IpReport,
  ResidentialEvaluationResult,
} from '@/types/ipqc';

vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({}),
}));

function makeReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '198.51.100.10',
    ipVersion: 4,
    isPrivate: false,
    queriedAt: '2026-12-20T16:00:00.000Z',
    ipType: 'residential',
    ipTypeConfidence: 'high',
    ipTypeLabel: '住宅 IP',
    geo: {
      primary: {
        countryCode: 'US',
        countryName: '美国',
        region: 'CA',
        city: 'Los Angeles',
      },
      sources: [],
      consistent: true,
      discrepancies: [],
    },
    asn: { asn: 7922, org: 'Comcast', type: 'isp' },
    dnsbl: { checked: 0, listed: 0, listings: [], status: 'clean' },
    flags: {
      isProxy: false,
      isVpn: false,
      isTor: false,
      isDatacenter: false,
      isAbuser: false,
      isBogon: false,
      isMobile: false,
      isSatellite: false,
    },
    score: {
      value: 76,
      grade: 'B',
      label: '良好',
      tone: 'tier4',
      summary: 'ok',
      breakdown: [],
    },
    dataFreshness: {
      degraded: false,
      sources: [],
    },
    ...overrides,
  } as IpReport;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetEntryTrialStateForTests();
  resetRuntimeExperimentsLoaderForTests();
});

describe('稳稳 IP 推广入口（P0-04 完检门控 + P0-05 防首帧闪现与 fail-closed + 渠道链接）', () => {
  it.each([
    ['首页', Home],
    ['住宅 IP', Residential],
    ['Claude', Claude],
    ['ChatGPT', ChatGPT],
    ['Gemini', Gemini],
    ['黑名单', Blacklist],
    ['原生 IP', NativeCheck],
    ['VPS IP', VpsCheck],
  ] as const)('%s 首屏 SSR / 刷新未完检阶段严禁提前渲染稳稳 IP 推广', async (_, page) => {
    const html = renderToStaticMarkup(
      await page({ searchParams: Promise.resolve({ ip: '8.8.8.8' }) }),
    );
    expect(html).not.toContain('ipsteady.com');
    expect(html).not.toContain('稳稳 IP');
  });

  it('P0-05：在客户端运行时实验配置尚未返回前（SSR 或首帧），即使 ready=true 也严禁先闪出默认推广', () => {
    // 未 stub useExperiment 时，SSR/首帧 Hook 返回 ready=false，组件必须返回空字符串
    const preConfigHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'home',
        ready: true,
        scanRoundKey: '2026-12-20T16:00:00Z',
        score: 65,
        placement: 'after_todos',
      }),
    );
    expect(preConfigHtml).toBe('');
  });

  it('P0-05：配置拉取失败（exp.failed=true）时推广必须 fail-closed 隐藏，防止关闭指令失效', () => {
    const cfg = buildDefaultRuntimeConfig();
    setActiveRuntimeConfig(cfg);
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: true,
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: cfg.experiments.ipsteady_promo.control,
    });

    const failedHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'residential_ip_check',
        ready: true,
        scanRoundKey: '0|2026-12-20T16:00:00Z',
        score: 55,
        placement: 'after_result',
      }),
    );
    expect(failedHtml).toBe('');
  });

  it('P0-05 / P0-06：仅当 ready + exp.ready + !exp.failed + enabled + visible + 命中阈值时渲染精确渠道链接', () => {
    const cfg = buildDefaultRuntimeConfig();
    cfg.experiments.ipsteady_promo.enabled = true;
    cfg.experiments.ipsteady_promo.triggerMode = 'all';
    cfg.experiments.ipsteady_promo.control = {
      ...cfg.experiments.ipsteady_promo.control,
      visible: true,
      style: 'card',
      onlyWhenScoreBelow: 80,
      cta: '换独享静态家宽',
    };
    setActiveRuntimeConfig(cfg);
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: cfg.experiments.ipsteady_promo.control,
    });

    // 高分（>=80）不展示
    expect(
      renderToStaticMarkup(
        createElement(IpsteadyPromo, { page: 'home', ready: true, score: 92 }),
      ),
    ).toBe('');

    // 空分（null）不展示（P0-04）
    expect(
      renderToStaticMarkup(
        createElement(IpsteadyPromo, { page: 'home', ready: true, score: null }),
      ),
    ).toBe('');

    // 低分（<80）正常展示卡片与合规属性
    const lowScoreHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'home',
        ready: true,
        scanRoundKey: 'r1',
        score: 68,
        placement: 'after_todos',
      }),
    );
    const lowScoreUrl = new URL(
      lowScoreHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'),
    );
    expect(lowScoreUrl.origin + lowScoreUrl.pathname).toBe('https://ipsteady.com/static-residential');
    expect(lowScoreUrl.searchParams.get('c')).toBe('ipqc');
    expect(lowScoreUrl.searchParams.get('utm_source')).toBe('ipqc');
    expect(lowScoreUrl.searchParams.get('utm_medium')).toBe('referral');
    expect(lowScoreUrl.searchParams.get('utm_campaign')).toBe('promo_r003');
    expect(lowScoreUrl.searchParams.get('utm_content')).toBe('card_v3');
    expect(lowScoreHtml).toContain('rel="sponsored noopener noreferrer"');
    expect(lowScoreHtml).toContain('data-nosnippet');
    expect(lowScoreHtml).toContain('src="/ipsteady/home.webp"');
    expect(lowScoreHtml).toContain('src="/ipsteady/mark.svg"');
    expect(lowScoreHtml).toContain('换独享静态家宽');
    expect(lowScoreHtml).not.toMatch(/站长自营|泊舟的另一个产品/);

    // 紧凑条样式（/claude）不含大图
    const compactCfg = structuredClone(cfg);
    compactCfg.experiments.ipsteady_promo.control.style = 'compact';
    setActiveRuntimeConfig(compactCfg);
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: compactCfg.experiments.ipsteady_promo.control,
    });
    const compactHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'claude',
        ready: true,
        compact: true,
        score: 72,
        placement: 'after_availability',
      }),
    );
    const compactUrl = new URL(
      compactHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'),
    );
    expect(compactUrl.origin + compactUrl.pathname).toBe('https://ipsteady.com/static-residential');
    expect(compactUrl.searchParams.get('c')).toBe('ipqc');
    expect(compactUrl.searchParams.get('utm_content')).toBe('compact_v3');
    expect(compactHtml).not.toContain('src="/ipsteady/home.webp"');
    expect(compactHtml).toContain('src="/ipsteady/mark.svg"');

    // enabled=false 全局熔断（即使 mode=off 且 control.visible=true 也必须彻底隐藏，回应 P0-06）
    cfg.experiments.ipsteady_promo.enabled = false;
    setActiveRuntimeConfig(structuredClone(cfg));
    expect(
      renderToStaticMarkup(
        createElement(IpsteadyPromo, { page: 'home', ready: true, score: 50 }),
      ),
    ).toBe('');

    // 防御字符串 "false" 绕过（回应 P1-02）
    expect(
      evaluatePromoPresentation({
        ready: true,
        score: 50,
        compact: false,
        expReady: true,
        expFailed: false,
        specEnabled: true,
        params: { visible: 'false' as unknown as boolean, onlyWhenScoreBelow: 0 },
      }).shouldRender,
    ).toBe(false);
  });

  it('P0-04：穷举覆盖缓存恢复、指定 IP/域名、重测中、离线报错兜底、降级报告、私网与空分，全部严格阻断推广', () => {
    const clean = {
      mounted: true,
      restoredFromCache: false,
      isLookup: false,
      initialLookupIp: null,
      pendingLookupIp: null,
      resolvingDomain: false,
      phase: 'complete',
      isScanning: false,
      hasRealIpReport: true,
      report: makeReport(),
      error: null,
      reportFailure: null,
    };
    expect(isScanEligibleForPromo(clean)).toBe(true);
    // 10 分钟缓存恢复 -> 严禁首帧展示
    expect(isScanEligibleForPromo({ ...clean, restoredFromCache: true })).toBe(false);
    // 指定 IP 查询默认严禁展示（AI 专页）；首页传 allowLookup=true 时在完检后放行，但域名解析/待跳转仍严禁展示
    expect(isScanEligibleForPromo({ ...clean, isLookup: true })).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, initialLookupIp: '8.8.8.8' })).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, isLookup: true, allowLookup: true })).toBe(true);
    expect(isScanEligibleForPromo({ ...clean, initialLookupIp: '8.8.8.8', allowLookup: true })).toBe(true);
    expect(isScanEligibleForPromo({ ...clean, pendingLookupIp: '8.8.8.8', allowLookup: true })).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, resolvingDomain: true, allowLookup: true })).toBe(false);
    // 重测中 / 非 complete 阶段 -> 严禁展示
    expect(isScanEligibleForPromo({ ...clean, phase: 'probing' })).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, isScanning: true })).toBe(false);
    // 离线兜底报错 / 降级部分结果 / 私网 / score=null -> 严禁展示
    expect(isScanEligibleForPromo({ ...clean, error: 'offline fallback' })).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, reportFailure: 'rate_limited' })).toBe(false);
    expect(
      isScanEligibleForPromo({
        ...clean,
        report: makeReport({
          dataFreshness: { degraded: true, sources: [] } as unknown as IpReport['dataFreshness'],
        }),
      }),
    ).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, report: makeReport({ isPrivate: true }) })).toBe(false);
    expect(
      isScanEligibleForPromo({
        ...clean,
        report: makeReport({
          score: { value: null, grade: 'D', label: '未知', tone: 'tier0', summary: '', breakdown: [] } as unknown as IpReport['score'],
        }),
      }),
    ).toBe(false);

    // AddressTool（4 个中文工具页）放行自检与指定 IP 验货，严禁英文页、非地址工具、RDAP 补查中、跨轮次旧结果、降级与空分
    const cleanAddr = {
      mounted: true,
      toolId: 'residential-ip-check',
      target: null,
      round: 1,
      resultForTarget: null,
      resultForRound: 1,
      busy: false,
      error: '',
      report: makeReport(),
      checkingRdap: false,
    };
    expect(isAddressToolEligibleForPromo(cleanAddr)).toBe(true);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, toolId: 'ip-blacklist-check' })).toBe(true);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, toolId: 'native-ip-check' })).toBe(true);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, toolId: 'vps-ip-check' })).toBe(true);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, toolId: 'en/residential-ip-check' })).toBe(false);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, toolId: 'dns-leak-test' })).toBe(false);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, target: '8.8.8.8', resultForTarget: '8.8.8.8' })).toBe(true);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, target: '8.8.8.8', resultForTarget: null })).toBe(false);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, checkingRdap: true })).toBe(false);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, resultForRound: 0 })).toBe(false);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, busy: true })).toBe(false);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, error: 'timeout' })).toBe(false);
    expect(
      isAddressToolEligibleForPromo({
        ...cleanAddr,
        report: makeReport({
          dataFreshness: { degraded: true, sources: [] } as unknown as IpReport['dataFreshness'],
        }),
      }),
    ).toBe(false);
  });

  it('P0-06 / P0-R2-02：60s TTL 到期主动复检，且复检返回 503 时立刻广播 failed、隐藏推广并停发 trialFields', async () => {
    vi.useFakeTimers();
    try {
      const cfg = buildDefaultRuntimeConfig();
      cfg.version = 5;
      cfg.experiments.home_mobile.mode = 'ab';
      cfg.experiments.home_mobile.runId = 'r002';
      cfg.experiments.ipsteady_promo.enabled = true;

      const storeMap = new Map<string, string>();
      const memStorage = {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => storeMap.set(k, v),
        removeItem: (k: string) => storeMap.delete(k),
        clear: () => storeMap.clear(),
        key: () => null,
        length: 0,
      };

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify(cfg), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(new Response('corrupt', { status: 503 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ...cfg, version: 6, experiments: { ...cfg.experiments, ipsteady_promo: { ...cfg.experiments.ipsteady_promo, enabled: false } } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );

      vi.stubGlobal('window', {
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        location: { search: '', hostname: 'ipqc.cc' },
        localStorage: memStorage,
      });
      vi.stubGlobal('document', {
        cookie: '',
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('navigator', { webdriver: false });
      vi.stubGlobal('fetch', fetchMock);

      const states: string[] = [];
      const unsub = subscribeRuntimeExperimentsState((snap) => {
        states.push(snap.status);
      });

      // 1) 首次成功加载，分配实验臂
      const r1 = await loadRuntimeExperiments({ force: true });
      expect(r1.ok).toBe(true);
      vi.spyOn(Math, 'random').mockReturnValueOnce(0.8);
      assignEntry('home_mobile', memStorage);
      expect(trialFields('promo_click')).toEqual({
        experiment: 'home_mobile_ab_r002',
        arm: 'variant',
      });

      // 2) 前台停留超过 60s TTL -> 定时器主动触发复检；服务端返回 503 -> 立即广播 failed、清除 trialFields、推广 fail-closed
      await vi.advanceTimersByTimeAsync(RUNTIME_CONFIG_TTL_MS + 100);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(states).toEqual(['ready', 'failed']);
      expect(isRuntimeConfigFailed()).toBe(true);
      expect(trialFields('promo_click')).toBeNull();
      expect(
        evaluatePromoPresentation({
          ready: true,
          score: 50,
          compact: false,
          expReady: true,
          expFailed: isRuntimeConfigFailed(),
          specEnabled: true,
          params: cfg.experiments.ipsteady_promo.control,
        }).shouldRender,
      ).toBe(false);

      // 3) 5s 冷却后自动重试成功并收到 enabled=false 的熔断配置
      await vi.advanceTimersByTimeAsync(5_100);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(states).toEqual(['ready', 'failed', 'ready']);
      expect(isRuntimeConfigFailed()).toBe(false);
      unsub();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Section 6 真实状态机全链路：不 mock Hook 逻辑，完整驱动 eligible false->true（异步延迟无闪现）-> 渲染 -> 重测隐藏 -> 503 复检立即撤销', async () => {
    vi.useFakeTimers();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
    try {
      const cfg = buildDefaultRuntimeConfig();
      cfg.version = 10;
      cfg.experiments.ipsteady_promo.enabled = true;
      cfg.experiments.ipsteady_promo.mode = 'ab';
      cfg.experiments.ipsteady_promo.runId = 'r001';
      cfg.experiments.ipsteady_promo.variant.cta = '变体专属文案';

      let resolveFirstFetch!: (res: Response) => void;
      const storeMap = new Map<string, string>();
      const memStorage = {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => storeMap.set(k, v),
        removeItem: (k: string) => storeMap.delete(k),
        clear: () => storeMap.clear(),
        key: () => null,
        length: 0,
      };
      const fetchMock = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveFirstFetch = resolve;
            }),
        )
        .mockResolvedValueOnce(new Response('{}', { status: 200 })) // /api/e experiment_enter
        .mockResolvedValueOnce(new Response('corrupt', { status: 503 })); // 60s TTL 复检失败

      vi.stubGlobal('window', {
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        location: { search: '', hostname: 'ipqc.cc', pathname: '/' },
        screen: { width: 1440, height: 900 },
        localStorage: memStorage,
        sessionStorage: memStorage,
        addEventListener: vi.fn(),
      });
      vi.stubGlobal('document', {
        cookie: '',
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
      vi.stubGlobal('fetch', fetchMock);
      vi.spyOn(Math, 'random').mockReturnValue(0.8);

      // 使用真实的 createExperimentController（即 useExperiment 内部完整执行链）
      const controller = useEntryTrialMod.createExperimentController('ipsteady_promo', false);
      expect(controller.getDecision().ready).toBe(false);

      // 1) 检测刚结束，eligible 翻为 true，但 /api/experiments 仍在途中 -> ready 仍必须为 false，绝不闪出默认控制组
      controller.setEligible(true);
      expect(controller.getDecision().ready).toBe(false);
      expect(
        evaluatePromoPresentation({
          ready: true,
          score: 65,
          compact: false,
          expReady: controller.getDecision().ready,
          expFailed: controller.getDecision().failed,
          specEnabled: true,
          params: controller.getDecision().params,
        }).shouldRender,
      ).toBe(false);

      // 2) 配置延迟返回 -> 完成真实分组并落入 variant，推广此时才允许展示且为变体文案
      resolveFirstFetch(
        new Response(JSON.stringify(cfg), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
      await vi.advanceTimersByTimeAsync(10);
      const afterLoad = controller.getDecision();
      expect(afterLoad.ready).toBe(true);
      expect(afterLoad.failed).toBe(false);
      expect(afterLoad.isVariant).toBe(true);
      expect(afterLoad.params.cta).toBe('变体专属文案');

      // 3) 用户触发重测 -> eligible 翻为 false -> 立即回到 ready=false 并隐藏推广
      controller.setEligible(false);
      expect(controller.getDecision().ready).toBe(false);

      // 4) 新一轮检测完成 -> eligible 再次为 true，60s 后 TTL 自动复检遇 503 -> 立即变为 failed=true 隐藏推广
      controller.setEligible(true);
      await vi.advanceTimersByTimeAsync(10);
      expect(controller.getDecision().ready).toBe(true);
      expect(controller.getDecision().failed).toBe(false);

      await vi.advanceTimersByTimeAsync(RUNTIME_CONFIG_TTL_MS + 50);
      expect(controller.getDecision().failed).toBe(true);
      expect(controller.getDecision().enrolled).toBe(false);
      controller.dispose();
    } finally {
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });

  it('P0-R2-02 精确时序回归：503 失败后，先前被 Web Locks 延迟的异步分组回调恢复时绝不能覆盖 failed 状态或重新显示推广', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
    try {
      const cfg = buildDefaultRuntimeConfig();
      cfg.version = 20;
      cfg.experiments.ipsteady_promo.enabled = true;
      cfg.experiments.ipsteady_promo.mode = 'ab';
      cfg.experiments.ipsteady_promo.runId = 'r005';
      cfg.experiments.ipsteady_promo.trafficPercent = 100;

      const storeMap = new Map<string, string>();
      const memStorage = {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => storeMap.set(k, v),
        removeItem: (k: string) => storeMap.delete(k),
        clear: () => storeMap.clear(),
        key: () => null,
        length: 0,
      };
      const setItemSpy = vi.spyOn(memStorage, 'setItem');

      let releaseWebLock!: () => void;
      const webLockEntered = new Promise<void>((resolveEnter) => {
        vi.stubGlobal('navigator', {
          webdriver: false,
          language: 'zh-CN',
          locks: {
            request: (_name: string, cb: () => unknown) =>
              new Promise((resolve) => {
                resolveEnter();
                releaseWebLock = () => resolve(cb());
              }),
          },
        });
      });

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify(cfg), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(new Response('corrupt', { status: 503 }));

      vi.stubGlobal('window', {
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        location: { search: '', hostname: 'ipqc.cc', pathname: '/' },
        screen: { width: 1440, height: 900 },
        localStorage: memStorage,
        sessionStorage: memStorage,
        addEventListener: vi.fn(),
      });
      vi.stubGlobal('document', {
        cookie: '',
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('fetch', fetchMock);
      vi.spyOn(Math, 'random').mockReturnValue(0.8);

      // 1) 初次配置 200 成功，分组任务进入 Web Lock 并被暂停
      const controller = useEntryTrialMod.createExperimentController('ipsteady_promo', true);
      await webLockEntered;
      expect(controller.getDecision().ready).toBe(false);

      // 2) 在 Web Lock 释放前，强制复检返回 503 -> Loader 进入 failed，controller 立刻进入 failed=true
      const res503 = await loadRuntimeExperiments({ force: true });
      expect(res503.ok).toBe(false);
      expect(isRuntimeConfigFailed()).toBe(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(controller.getDecision().failed).toBe(true);

      // 3) 此时先前等待的 Web Lock 回调恢复执行 -> 必须被 evalSeq + isRuntimeConfigFailed() 拦截
      releaseWebLock();
      await new Promise((r) => setTimeout(r, 20));

      const afterStaleLock = controller.getDecision();
      expect(isRuntimeConfigFailed()).toBe(true);
      expect(afterStaleLock.failed).toBe(true);
      expect(afterStaleLock.enrolled).toBe(false);
      expect(
        evaluatePromoPresentation({
          ready: true,
          score: 50,
          compact: false,
          expReady: afterStaleLock.ready,
          expFailed: afterStaleLock.failed || isRuntimeConfigFailed(),
          specEnabled: true,
          params: afterStaleLock.params,
        }).shouldRender,
      ).toBe(false);
      expect(setItemSpy).not.toHaveBeenCalled();
      controller.dispose();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('通用场景引擎覆盖 8 大页面情景，彻底取代旧通用文案，并支持 priceAnchor 与 scenarioOverrides 热配联动', () => {
    const dcReport = makeReport({
      ipType: 'datacenter',
      flags: {
        ...makeReport().flags,
        isDatacenter: true,
      },
      score: { ...makeReport().score, value: 78 },
    });
    const subleasedReport = makeReport({
      subleaseInfo: {
        status: 'subleased_hosting',
        label: '运营商外租机房',
        asnOrg: 'ISP',
        registrantOrg: 'Host',
        evidence: 'rdap',
      },
      score: { ...makeReport().score, value: 66 },
    });
    const blacklistedReport = makeReport({
      flags: { ...makeReport().flags, blacklistHitCount: 1 },
      dnsblResults: [
        { zoneId: 'zen', name: 'Spamhaus', category: 'attack', status: 'listed' },
      ],
      score: { ...makeReport().score, value: 58 },
    });
    const lowScoreNoBlacklistReport = makeReport({
      flags: { ...makeReport().flags, blacklistHitCount: 0 },
      score: { ...makeReport().score, value: 69 },
    });
    const highScoreAbuserOnlyReport = makeReport({
      flags: { ...makeReport().flags, blacklistHitCount: 0 },
      externalConsensus: {
        ...makeReport().externalConsensus!,
        abuserVotes: 1,
      },
      score: { ...makeReport().score, value: 94 },
    });
    const pblOnlyReport = makeReport({
      dnsblResults: [
        { zoneId: 'pbl', name: 'Spamhaus PBL', category: 'policy_info', status: 'listed' },
      ],
      score: { ...makeReport().score, value: 92 },
    });
    const broadcastReport = makeReport({
      nativeCheck: {
        status: 'broadcast',
        registeredCountry: 'NL',
        locatedCountry: 'US',
        source: 'rdap',
      } as IpReport['nativeCheck'],
      score: { ...makeReport().score, value: 84 },
    });
    const broadcastLowScoreReport = makeReport({
      nativeCheck: {
        status: 'broadcast',
        registeredCountry: 'NL',
        locatedCountry: 'US',
        source: 'rdap',
      } as IpReport['nativeCheck'],
      score: { ...makeReport().score, value: 74 },
    });
    const geoCountrySplitReport = makeReport({
      geo: { ...makeReport().geo, discrepancyLevel: 'country', hasDiscrepancy: true },
      score: { ...makeReport().score, value: 86 },
    });
    const cleanResReport = makeReport({
      ipType: 'residential',
      score: { ...makeReport().score, value: 94 },
    });
    const highRiskAi = {
      platform: 'claude',
      score: 62,
      tier: 'elevated',
      factors: [
        {
          id: 'dc',
          category: 'ip',
          label: '机房段',
          impact: -20,
          severity: 'high',
          detail: 'datacenter',
        },
      ],
    } as unknown as AiEnvironmentAssessment;
    const naturalAi = {
      platform: 'claude',
      score: 96,
      tier: 'minimal',
      factors: [],
    } as unknown as AiEnvironmentAssessment;
    const resFail = { verdict: '不是住宅' } as unknown as ResidentialEvaluationResult;
    const resUnknown = { verdict: '无法确认' } as unknown as ResidentialEvaluationResult;
    const resPass = { verdict: '真住宅' } as unknown as ResidentialEvaluationResult;

    // 1) AI 专页按平台动态切换文案与专属 /use-cases/ai?c=ipqc 落地页，高分自然切到价格页
    expect(resolveIpsteadyScenario({ page: 'claude', report: dcReport, aiAssessment: highRiskAi })).toBe('ai_risk');
    const chatgptAiCopy = resolveIpsteadyScenarioCopy({ page: 'chatgpt', report: dcReport });
    expect(chatgptAiCopy.headline).toContain('主力 ChatGPT 账号');
    expect(chatgptAiCopy.href).toBe('https://ipsteady.com/use-cases/ai?c=ipqc');
    expect(resolveIpsteadyScenarioCopy({ page: 'gemini', report: dcReport }).headline).toContain('主力 Gemini 账号');
    expect(resolveIpsteadyScenario({ page: 'claude', report: cleanResReport, aiAssessment: naturalAi })).toBe('clean_price');

    // 2) 住宅核验页：不是住宅 / 无法确认 -> /quality?c=ipqc#delivery-checks；真住宅 -> /pricing?c=ipqc
    const resFailCopy = resolveIpsteadyScenarioCopy({
      page: 'residential_ip_check',
      report: dcReport,
      residentialResult: resFail,
    });
    expect(resFailCopy.headline).toContain('测出机房或外租段');
    expect(resFailCopy.href).toBe('https://ipsteady.com/quality?c=ipqc#delivery-checks');
    expect(resolveIpsteadyDestination(resFailCopy.href)).toBe('quality_delivery_checks');
    expect(resolveIpsteadyScenarioCopy({ page: 'residential_ip_check', report: cleanResReport, residentialResult: resUnknown }).headline).toContain('住宅属性还无法确认');
    const resPassCopy = resolveIpsteadyScenarioCopy({
      page: 'residential_ip_check',
      report: cleanResReport,
      residentialResult: resPass,
    });
    expect(resPassCopy.scenarioId).toBe('res_pass_price');
    expect(resPassCopy.href).toBe('https://ipsteady.com/pricing?c=ipqc');

    // 3) 黑名单 -> 仅正式 blacklistHitCount>0 命中 blacklist_hit 落 /quality?c=ipqc#risk，低分 0 黑名单落 general_risk -> /static-residential?c=ipqc，高分单票滥用不穿帮
    const blacklistCopy = resolveIpsteadyScenarioCopy({ page: 'ip_blacklist_check', report: blacklistedReport });
    expect(blacklistCopy.href).toBe('https://ipsteady.com/quality?c=ipqc#risk');
    expect(resolveIpsteadyDestination(blacklistCopy.href)).toBe('quality_risk');
    expect(resolveIpsteadyScenario({ page: 'home', report: blacklistedReport })).toBe('blacklist_hit');
    const generalRiskCopy = resolveIpsteadyScenarioCopy({ page: 'home', report: lowScoreNoBlacklistReport });
    expect(generalRiskCopy.scenarioId).toBe('general_risk');
    expect(generalRiskCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    expect(resolveIpsteadyDestination(generalRiskCopy.href)).toBe('static_residential');
    expect(resolveIpsteadyScenario({ page: 'home', report: highScoreAbuserOnlyReport })).toBe('clean_price');
    expect(resolveIpsteadyScenario({ page: 'home', report: pblOnlyReport })).toBe('clean_price');

    // 4) 广播 / 跨库定位分歧 -> /pricing?c=ipqc；首页高分纯广播不打扰，低分广播或国家分歧触发；重测优先于广播
    expect(resolveIpsteadyScenarioCopy({ page: 'native_ip_check', report: broadcastReport }).href).toBe(
      'https://ipsteady.com/pricing?c=ipqc',
    );
    expect(resolveIpsteadyScenario({ page: 'home', report: broadcastReport })).toBe('clean_price');
    expect(resolveIpsteadyScenario({ page: 'home', report: broadcastLowScoreReport })).toBe('broadcast_geo');
    expect(resolveIpsteadyScenario({ page: 'home', report: geoCountrySplitReport })).toBe('broadcast_geo');
    expect(
      resolveIpsteadyScenario({
        page: 'home',
        report: geoCountrySplitReport,
        hasManualRetest: true,
      }),
    ).toBe('retest_hopping');

    // 5) 反复换网重测 & 机房 VPS -> /static-residential?c=ipqc#fixed-exit，且带首单95折钩子并保留锚点
    const retestCopy = resolveIpsteadyScenarioCopy({ page: 'home', report: cleanResReport, hasRetestOrExitChange: true });
    expect(retestCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc#fixed-exit');
    expect(resolveIpsteadyDestination(retestCopy.href)).toBe('static_residential_fixed_exit');
    expect(retestCopy.compactBody).toContain('首单95折');
    const homeVpsCopy = resolveIpsteadyScenarioCopy({ page: 'home', report: dcReport });
    expect(homeVpsCopy.scenarioId).toBe('vps_clean');
    expect(homeVpsCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc#fixed-exit');
    expect(homeVpsCopy.headline).toContain('独享出口');
    expect(homeVpsCopy.compactBody).not.toContain('SOCKS5');
    const vpsPageCopy = resolveIpsteadyScenarioCopy({ page: 'vps_ip_check', report: dcReport });
    expect(vpsPageCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc#fixed-exit');
    expect(vpsPageCopy.compactBody).toContain('SOCKS5');
    expect(resolveIpsteadyScenario({ page: 'home', report: subleasedReport })).toBe('res_fail');

    // 5a) appendSafePromoUtm 追加通用 UTM 参数后仍完整保留锚点（hash 位于查询参数之后）
    const anchoredUtmUrl = new URL(
      appendSafePromoUtm('https://ipsteady.com/quality?c=ipqc#delivery-checks', {
        runId: 'r003',
        style: 'card',
        arm: 'variant',
      }),
    );
    expect(anchoredUtmUrl.origin + anchoredUtmUrl.pathname).toBe('https://ipsteady.com/quality');
    expect(anchoredUtmUrl.searchParams.get('c')).toBe('ipqc');
    expect(anchoredUtmUrl.searchParams.get('utm_campaign')).toBe('promo_r003');
    expect(anchoredUtmUrl.searchParams.get('utm_content')).toBe('card_v3_b');
    expect(anchoredUtmUrl.hash).toBe('#delivery-checks');

    // 5b) AI 专页区分网络因素（ai_network）与其他环境因素（ai_other）
    const nonNetworkAi = {
      platform: 'claude',
      score: 70,
      tier: 'moderate',
      factors: [{ id: 'tz', category: 'browser', label: '时区差异', impact: -15, severity: 'medium', detail: 'tz' }],
    } as unknown as AiEnvironmentAssessment;
    const aiOtherCopy = resolveIpsteadyScenarioCopy({
      page: 'claude',
      report: cleanResReport,
      aiAssessment: nonNetworkAi,
    });
    expect(aiOtherCopy.scenarioId).toBe('ai_risk');
    expect(aiOtherCopy.headline).not.toContain('共享/机房出口');

    // 6) 组件渲染：肉眼可见「推广」标、data-replay-block、priceAnchor 热联动、scenarioOverrides.href 落地页热切与旧通用 JSON 自动忽略
    const cfg = buildDefaultRuntimeConfig();
    cfg.experiments.ipsteady_promo.control = {
      ...cfg.experiments.ipsteady_promo.control,
      visible: true,
      style: 'card',
      // 模拟线上遗留旧通用文案但未显式设 static：必须自动走新场景文案
      headline: '独享静态住宅 IP，按月租用',
      cta: '了解稳稳 IP',
      priceAnchor: '首月 $1.99 起',
      scenarioOverrides: {
        vps_clean: {
          href: 'https://ipsteady.com/pricing?c=ipqc',
          cta: '一键叠加家宽落地',
        },
      },
    };
    setActiveRuntimeConfig(cfg);
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: cfg.experiments.ipsteady_promo.control,
    });

    const vpsHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'vps_ip_check',
        ready: true,
        scanRoundKey: 'vps-1',
        report: dcReport,
        score: dcReport.score.value,
      }),
    );
    expect(vpsHtml).toContain('data-promo-scenario="vps_clean"');
    const vpsUrl = new URL(vpsHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
    expect(vpsUrl.origin + vpsUrl.pathname).toBe('https://ipsteady.com/pricing');
    expect(vpsUrl.searchParams.get('c')).toBe('ipqc');
    expect(vpsUrl.searchParams.get('utm_campaign')).toBe('promo_r003');
    expect(vpsUrl.searchParams.get('utm_content')).toBe('card_v3');
    // 隐私红线：外链绝不泄露 scenario 或 trigger
    expect(vpsUrl.toString()).not.toContain('vps_clean');
    expect(vpsUrl.toString()).not.toContain('datacenter');
    expect(vpsHtml).toContain('data-replay-block');
    expect(vpsHtml).toContain('>推广<');
    expect(vpsHtml).toContain('SOCKS5');
    expect(vpsHtml).toContain('首月 $1.99 起');
    expect(vpsHtml).toContain('一键叠加家宽落地');
    expect(vpsHtml).not.toContain('独享静态住宅 IP，按月租用');
  });

  it('方案 A 防反感对照实验：94 分纯净用户绝不入组也不展示；问题场景 50% 无广告对照 vs 50% 主卡下 1 行轻量紧凑条', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
    try {
      const cfg = buildDefaultRuntimeConfig();
      expect(cfg.experiments.ipsteady_promo.mode).toBe('ab');
      expect(cfg.experiments.ipsteady_promo.runId).toBe('r003');
      expect(cfg.experiments.ipsteady_promo.triggerMode).toBe('issue_only');
      expect(cfg.experiments.ipsteady_promo.control.visible).toBe(true);
      expect(cfg.experiments.ipsteady_promo.control.style).toBe('compact');
      expect(cfg.experiments.ipsteady_promo.variant.visible).toBe(true);
      expect(cfg.experiments.ipsteady_promo.variant.style).toBe('card');
      expect(cfg.experiments.ipsteady_promo.variant.placement).toBe('after_card');

      // 1) 94 分干净住宅/骨干出口 -> 命中 clean_price，非问题场景
      expect(isIpsteadyIssueScenario('clean_price', 94)).toBe(false);
      expect(isIpsteadyIssueScenario('res_pass_price', 92)).toBe(false);
      // 任何问题场景或 <80 分 -> 命中问题门槛
      expect(isIpsteadyIssueScenario('vps_clean', 85)).toBe(true);
      expect(isIpsteadyIssueScenario('ai_risk', 82)).toBe(true);
      expect(isIpsteadyIssueScenario('clean_price', 75)).toBe(true);

      const storeMap = new Map<string, string>();
      const memStorage = {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => storeMap.set(k, v),
        removeItem: (k: string) => storeMap.delete(k),
        clear: () => storeMap.clear(),
        key: () => null,
        length: 0,
      };
      const setItemSpy = vi.spyOn(memStorage, 'setItem');
      const fetchMock = vi.fn((url: string) => {
        if (url === '/api/experiments') {
          return Promise.resolve(
            new Response(JSON.stringify(cfg), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c1' }), { status: 200 }));
      });
      vi.stubGlobal('window', {
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        location: { search: '', hostname: 'ipqc.cc', pathname: '/' },
        screen: { width: 1440, height: 900 },
        localStorage: memStorage,
        sessionStorage: memStorage,
        addEventListener: vi.fn(),
      });
      vi.stubGlobal('document', {
        cookie: '',
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
      vi.stubGlobal('fetch', fetchMock);

      // 2) 94 分纯净用户：不入组、不写 localStorage、不发 experiment_enter、不渲染广告
      const cleanCtrl = useEntryTrialMod.createExperimentController('ipsteady_promo', true, {
        isIssueScenario: false,
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(cleanCtrl.getDecision().enrolled).toBe(false);
      expect(cleanCtrl.getDecision().arm).toBe('off');
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls.filter(([u]) => u === '/api/e')).toHaveLength(0);
      cleanCtrl.dispose();

      // 3) 问题场景用户进入实验组（variant）-> 落入 ipsteady_promo_ab_r003，渲染主卡下图文卡片样式（含大图与 card_v3 UTM）
      vi.spyOn(Math, 'random').mockReturnValue(0.8);
      const issueCtrl = useEntryTrialMod.createExperimentController('ipsteady_promo', true, {
        isIssueScenario: true,
      });
      await new Promise((r) => setTimeout(r, 20));
      const issueDec = issueCtrl.getDecision();
      expect(issueDec.enrolled).toBe(true);
      expect(issueDec.arm).toBe('variant');
      expect(issueDec.experimentKey).toBe('ipsteady_promo_ab_r003');
      expect(issueDec.params.placement).toBe('after_card');
      expect(issueDec.params.style).toBe('card');

      const dcReport = makeReport({
        ipType: 'datacenter',
        flags: { ...makeReport().flags, isDatacenter: true },
        score: { ...makeReport().score, value: 78 },
      });
      const cardHtml = renderToStaticMarkup(
        createElement(IpsteadyPromo, {
          page: 'home',
          compact: true,
          ready: true,
          scanRoundKey: 'home-dc-1',
          report: dcReport,
          score: dcReport.score.value,
          placement: 'after_card',
          decisionOverride: issueDec,
        }),
      );
      expect(cardHtml).toContain('data-promo-placement="after_card"');
      expect(cardHtml).toContain('data-promo-scenario="vps_clean"');
      const cardUrl = new URL(cardHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
      expect(cardUrl.origin + cardUrl.pathname).toBe('https://ipsteady.com/static-residential');
      expect(cardUrl.hash).toBe('#fixed-exit');
      expect(cardUrl.searchParams.get('c')).toBe('ipqc');
      expect(cardUrl.searchParams.get('utm_campaign')).toBe('promo_r003');
      expect(cardUrl.searchParams.get('utm_content')).toBe('card_v3_b');
      expect(cardHtml).toContain('src="/ipsteady/home.webp"');
      expect(cardHtml).toContain('src="/ipsteady/mark.svg"');
      expect(cardHtml).toContain('首单95折');

      // 4) 同样的机房报告在对照组（control）-> 渲染单行紧凑条（无大图，compact_v3 UTM）
      const controlHtml = renderToStaticMarkup(
        createElement(IpsteadyPromo, {
          page: 'home',
          compact: true,
          ready: true,
          scanRoundKey: 'home-dc-2',
          report: dcReport,
          score: dcReport.score.value,
          placement: 'after_card',
          decisionOverride: {
            ready: true,
            failed: false,
            enrolled: true,
            isVariant: false,
            arm: 'control',
            experimentKey: 'ipsteady_promo_ab_r003',
            params: cfg.experiments.ipsteady_promo.control,
          },
        }),
      );
      const ctrlUrl = new URL(controlHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
      expect(ctrlUrl.origin + ctrlUrl.pathname).toBe('https://ipsteady.com/static-residential');
      expect(ctrlUrl.hash).toBe('#fixed-exit');
      expect(ctrlUrl.searchParams.get('utm_content')).toBe('compact_v3_a');
      expect(controlHtml).not.toContain('src="/ipsteady/home.webp"');
      expect(controlHtml).toContain('src="/ipsteady/mark.svg"');
      issueCtrl.dispose();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
