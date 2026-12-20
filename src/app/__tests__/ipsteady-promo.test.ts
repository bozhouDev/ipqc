import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Home from '@/app/page';
import Claude from '@/app/claude/page';
import Residential from '@/app/residential-ip-check/page';
import ChatGPT from '@/app/chatgpt/page';
import Blacklist from '@/app/ip-blacklist-check/page';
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
import type { IpReport } from '@/types/ipqc';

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
    ['黑名单', Blacklist],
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
    cfg.experiments.ipsteady_promo.control = {
      ...cfg.experiments.ipsteady_promo.control,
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
    expect(lowScoreHtml).toContain('href="https://ipsteady.com/?c=ipqc"');
    expect(lowScoreHtml).toContain('rel="sponsored noopener noreferrer"');
    expect(lowScoreHtml).toContain('data-nosnippet');
    expect(lowScoreHtml).toContain('src="/ipsteady/home.webp"');
    expect(lowScoreHtml).toContain('src="/ipsteady/mark.svg"');
    expect(lowScoreHtml).toContain('换独享静态家宽');
    expect(lowScoreHtml).not.toMatch(/站长自营|泊舟的另一个产品/);

    // 紧凑条样式（/claude）不含大图
    const compactHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'claude',
        ready: true,
        compact: true,
        score: 72,
        placement: 'after_availability',
      }),
    );
    expect(compactHtml).toContain('href="https://ipsteady.com/?c=ipqc"');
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
    // 指定 IP 查询 / 待查 / 域名解析 -> 严禁展示
    expect(isScanEligibleForPromo({ ...clean, isLookup: true })).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, initialLookupIp: '8.8.8.8' })).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, pendingLookupIp: '8.8.8.8' })).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, resolvingDomain: true })).toBe(false);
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

    // AddressTool（住宅 IP 专项页）同样排除指定 IP、跨轮次旧结果、降级报告与空分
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
    };
    expect(isAddressToolEligibleForPromo(cleanAddr)).toBe(true);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, toolId: 'ip-blacklist-check' })).toBe(false);
    expect(isAddressToolEligibleForPromo({ ...cleanAddr, target: '8.8.8.8', resultForTarget: '8.8.8.8' })).toBe(false);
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
});
