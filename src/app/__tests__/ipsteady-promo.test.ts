import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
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
import TikTokCheck from '@/app/tiktok-ip-check/page';
import MuseCheck from '@/app/muse/page';
import VpsCheck from '@/app/vps-ip-check/page';
import {
  buildPromoClickEventData,
  createPromoViewTracker,
  createResponsiveViewportTracker,
  IpsteadyPromo,
  resetIpsteadyPromoViewDedupForTests,
} from '@/components/ui/IpsteadyPromo';
import {
  assignEntry,
  isRuntimeConfigFailed,
  resetEntryTrialStateForTests,
  setActiveRuntimeConfig,
  trialFields,
} from '@/lib/analytics/entry-trial';
import { cleanData, cleanUmamiBody } from '@/lib/analytics/payload';
import {
  loadRuntimeExperiments,
  resetRuntimeExperimentsLoaderForTests,
  RUNTIME_CONFIG_TTL_MS,
  subscribeRuntimeExperimentsState,
} from '@/lib/analytics/runtime-experiments';
import { isPromoAbTargetInScope } from '@/lib/analytics/promo-ab-cohort';
import * as useEntryTrialMod from '@/lib/analytics/use-entry-trial';
import {
  evaluatePromoPresentation,
  isAddressToolEligibleForPromo,
  isScanEligibleForPromo,
} from '@/lib/experiments/promo-gate';
import {
  buildC1ActivationConfig,
  buildDefaultRuntimeConfig,
  buildR004ActivationConfig,
  buildV4PriceBaselineConfig,
  V4_PRICE_BASELINE_PROMO_PARAMS,
} from '@/lib/experiments/schema';
import {
  appendSafePromoUtm,
  applyBigSwingPromoVariant,
  applyOfferNonAiVariant,
  C1_AI_RISK_VARIANT_COMPACT_CTA,
  C1_AI_RISK_VARIANT_CTA,
  hasVerifiedOverseasEgress,
  isIpsteadyIssueScenario,
  networkToolIdToPromoPage,
  resolveIpsteadyDestination,
  resolveIpsteadyPromoDecision,
  resolveIpsteadyScenario,
  resolveIpsteadyScenarioCopy,
  resolveMuseRedNoseCopy,
  resolveTargetRegionGroup,
  resolveTiktokRedNoseCopy,
  toolIdToPromoPage,
} from '@/lib/promo/ipsteady-scenarios';
import type {
  MuseAssessment,
  MuseCode,
} from '@/lib/muse/rules';
import type {
  Assessment as TikTokAssessment,
  Code as TikTokCode,
} from '@/lib/tiktok/rules';
import type {
  AiEnvironmentAssessment,
  EgressReport,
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
  resetIpsteadyPromoViewDedupForTests();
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
    ['TikTok IP', TikTokCheck],
    ['Muse', MuseCheck],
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
      presentationMode: 'hidden',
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

  it('P0-05 / P0-06：仅当 ready + 完整有效 report + exp.ready + !exp.failed + enabled + visible + 命中阈值时渲染精确渠道链接', () => {
    const cfg = buildDefaultRuntimeConfig();
    cfg.experiments.ipsteady_promo.enabled = true;
    cfg.experiments.ipsteady_promo.runId = 'r004';
    cfg.experiments.ipsteady_promo.triggerMode = 'all';
    cfg.experiments.ipsteady_promo.control = {
      ...cfg.experiments.ipsteady_promo.control,
      visible: true,
      style: 'card',
      onlyWhenScoreBelow: 80,
      cta: '换独享静态住宅 IP',
    };
    setActiveRuntimeConfig(cfg);
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      presentationMode: 'baseline',
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: cfg.experiments.ipsteady_promo.control,
    });

    const highReport = makeReport({ score: { ...makeReport().score, value: 92 } });
    const lowReport68 = makeReport({ score: { ...makeReport().score, value: 68 } });
    const lowReport72 = makeReport({ score: { ...makeReport().score, value: 72 } });

    // 缺少完整 report（仅裸低分）按 excluded_or_unknown 阻断（回应 Codex R2 §3.2）
    expect(
      renderToStaticMarkup(
        createElement(IpsteadyPromo, { page: 'home', ready: true, score: 55 }),
      ),
    ).toBe('');

    // 高分（>=80）不展示
    expect(
      renderToStaticMarkup(
        createElement(IpsteadyPromo, { page: 'home', ready: true, score: 92, report: highReport }),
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
        report: lowReport68,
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
    expect(lowScoreUrl.searchParams.get('utm_campaign')).toBe('promo_r004');
    expect(lowScoreUrl.searchParams.get('utm_content')).toBe('card_v4');
    expect(lowScoreHtml).toContain('rel="sponsored noopener noreferrer"');
    expect(lowScoreHtml).toContain('data-nosnippet');
    expect(lowScoreHtml).toContain('src="/ipsteady/home.webp"');
    expect(lowScoreHtml).toContain('src="/ipsteady/mark.svg"');
    expect(lowScoreHtml).toContain('>ipsteady<');
    expect(lowScoreHtml).not.toContain('稳稳 IP');
    expect(lowScoreHtml).toContain('换独享静态住宅 IP');
    expect(lowScoreHtml).not.toMatch(/站长自营|泊舟的另一个产品/);

    // 紧凑条样式（/claude）不含大图
    const compactCfg = structuredClone(cfg);
    compactCfg.experiments.ipsteady_promo.control.style = 'compact';
    setActiveRuntimeConfig(compactCfg);
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      presentationMode: 'baseline',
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
        report: lowReport72,
        placement: 'after_availability',
      }),
    );
    const compactUrl = new URL(
      compactHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'),
    );
    expect(compactUrl.origin + compactUrl.pathname).toBe('https://ipsteady.com/use-cases/ai');
    expect(compactUrl.searchParams.get('c')).toBe('ipqc');
    expect(compactUrl.searchParams.get('utm_content')).toBe('compact_v4');
    expect(compactHtml).not.toContain('src="/ipsteady/home.webp"');
    expect(compactHtml).toContain('src="/ipsteady/mark.svg"');

    // enabled=false 全局熔断（即使 mode=off 且 control.visible=true 也必须彻底隐藏，回应 P0-06）
    cfg.experiments.ipsteady_promo.enabled = false;
    setActiveRuntimeConfig(structuredClone(cfg));
    expect(
      renderToStaticMarkup(
        createElement(IpsteadyPromo, { page: 'home', ready: true, score: 50, report: lowReport68 }),
      ),
    ).toBe('');

    // 防御字符串 "false" 绕过与 all_clean_ab 非法组合（回应 P1-02 / Codex R2 §3.2）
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
    expect(
      evaluatePromoPresentation({
        ready: true,
        score: 95,
        compact: false,
        expReady: true,
        expFailed: false,
        specEnabled: true,
        triggerMode: 'all_clean_ab',
        eligibilityGroup: 'clean_eligible',
        params: { visible: true, onlyWhenScoreBelow: 0 },
      }).shouldRender,
    ).toBe(false);
    expect(
      evaluatePromoPresentation({
        ready: true,
        score: 95,
        compact: false,
        expReady: true,
        expFailed: false,
        specEnabled: true,
        presentationMode: 'baseline',
        triggerMode: 'all_clean_ab',
        eligibilityGroup: 'clean_eligible',
        params: { visible: true, onlyWhenScoreBelow: 0 },
      }).shouldRender,
    ).toBe(false);
    expect(
      evaluatePromoPresentation({
        ready: true,
        score: 60,
        compact: false,
        expReady: true,
        expFailed: false,
        specEnabled: true,
        presentationMode: 'experiment',
        triggerMode: 'all_clean_ab',
        eligibilityGroup: 'issue',
        params: { visible: true, onlyWhenScoreBelow: 0 },
      }).shouldRender,
    ).toBe(false);
  });

  it('P0-04：放开 10 分钟缓存恢复有效结果，同时严格阻断指定 IP/域名、重测中、离线报错兜底、降级报告、私网与空分', () => {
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
    // 10 分钟有效缓存恢复 -> 放开展示（补回切页/回访展示量），但仍严格校验非降级/非私网/无报错/完检状态
    expect(isScanEligibleForPromo({ ...clean, restoredFromCache: true })).toBe(true);
    expect(isScanEligibleForPromo({ ...clean, restoredFromCache: true, error: 'offline fallback' })).toBe(false);
    expect(
      isScanEligibleForPromo({
        ...clean,
        restoredFromCache: true,
        report: makeReport({
          dataFreshness: { degraded: true, sources: [] } as unknown as IpReport['dataFreshness'],
        }),
      }),
    ).toBe(false);
    expect(
      isScanEligibleForPromo({
        ...clean,
        restoredFromCache: true,
        report: makeReport({ isPrivate: true }),
      }),
    ).toBe(false);
    expect(isScanEligibleForPromo({ ...clean, restoredFromCache: true, phase: 'probing' })).toBe(false);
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
      cfg.experiments.ipsteady_promo.triggerMode = 'issue_only';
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
        .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, cache: 'c1' }), { status: 200 })) // /api/e experiment_enter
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

      // 使用真实的 createExperimentController（即 useExperiment 内部完整执行链），显式传入资格（缺资格按 excluded_or_unknown 阻断）
      const controller = useEntryTrialMod.createExperimentController('ipsteady_promo', false, {
        eligibilityGroup: 'issue',
      });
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
      cfg.experiments.ipsteady_promo.triggerMode = 'issue_only';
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
      const controller = useEntryTrialMod.createExperimentController('ipsteady_promo', true, {
        eligibilityGroup: 'issue',
      });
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
    expect(chatgptAiCopy.headline).toContain('ChatGPT');
    expect(chatgptAiCopy.href).toBe('https://ipsteady.com/use-cases/ai?c=ipqc');
    expect(resolveIpsteadyScenarioCopy({ page: 'gemini', report: dcReport }).headline).toContain('Gemini');
    expect(resolveIpsteadyScenario({ page: 'claude', report: cleanResReport, aiAssessment: naturalAi })).toBe('clean_price');

    // 2) 住宅核验页：不是住宅 / 无法确认 -> /static-residential?c=ipqc；四关真住宅且 >=80 -> /pricing?c=ipqc
    const resFailCopy = resolveIpsteadyScenarioCopy({
      page: 'residential_ip_check',
      report: dcReport,
      residentialResult: resFail,
    });
    expect(resFailCopy.headline).toContain('测出机房或外租段');
    expect(resFailCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    expect(resolveIpsteadyDestination(resFailCopy.href)).toBe('static_residential');
    expect(resolveIpsteadyScenarioCopy({ page: 'residential_ip_check', report: cleanResReport, residentialResult: resUnknown }).headline).toContain('住宅属性尚无法确认');
    const resPassCopy = resolveIpsteadyScenarioCopy({
      page: 'residential_ip_check',
      report: cleanResReport,
      residentialResult: resPass,
    });
    expect(resPassCopy.scenarioId).toBe('res_pass_price');
    expect(resPassCopy.href).toBe('https://ipsteady.com/pricing?c=ipqc');

    // 3) 黑名单 -> 仅正式 blacklistHitCount>0 命中 blacklist_hit，低分 0 黑名单落 general_risk，高分单票滥用不穿帮
    const blacklistCopy = resolveIpsteadyScenarioCopy({ page: 'ip_blacklist_check', report: blacklistedReport });
    expect(blacklistCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    expect(resolveIpsteadyDestination(blacklistCopy.href)).toBe('static_residential');
    expect(resolveIpsteadyScenario({ page: 'home', report: blacklistedReport })).toBe('blacklist_hit');
    const generalRiskCopy = resolveIpsteadyScenarioCopy({ page: 'home', report: lowScoreNoBlacklistReport });
    expect(generalRiskCopy.scenarioId).toBe('general_risk');
    expect(generalRiskCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    expect(generalRiskCopy.headline).toContain('纯净度偏低');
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

    // 5) 反复换网重测 & 机房 VPS -> /static-residential?c=ipqc，且带合规新客首单95折钩子
    const retestCopy = resolveIpsteadyScenarioCopy({ page: 'home', report: cleanResReport, hasRetestOrExitChange: true });
    expect(retestCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    expect(resolveIpsteadyDestination(retestCopy.href)).toBe('static_residential');
    expect(retestCopy.compactBody).toContain('95折');
    const homeVpsCopy = resolveIpsteadyScenarioCopy({ page: 'home', report: dcReport });
    expect(homeVpsCopy.scenarioId).toBe('vps_clean');
    expect(homeVpsCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    expect(homeVpsCopy.headline).toContain('固定独享静态住宅出口');
    expect(homeVpsCopy.compactBody).not.toContain('SOCKS5');
    const vpsPageCopy = resolveIpsteadyScenarioCopy({ page: 'vps_ip_check', report: dcReport });
    expect(vpsPageCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    expect(vpsPageCopy.compactBody).toContain('SOCKS5');
    expect(resolveIpsteadyScenario({ page: 'home', report: subleasedReport })).toBe('res_fail');

    // 5a) appendSafePromoUtm 追加通用 UTM 参数后仍完整保留锚点（hash 位于查询参数之后）
    const anchoredUtmUrl = new URL(
      appendSafePromoUtm('https://ipsteady.com/quality?c=ipqc#delivery-checks', {
        runId: 'r004',
        style: 'card',
        arm: 'variant',
      }),
    );
    expect(anchoredUtmUrl.origin + anchoredUtmUrl.pathname).toBe('https://ipsteady.com/quality');
    expect(anchoredUtmUrl.searchParams.get('c')).toBe('ipqc');
    expect(anchoredUtmUrl.searchParams.get('utm_campaign')).toBe('promo_r004');
    expect(anchoredUtmUrl.searchParams.get('utm_content')).toBe('card_v4_b');
    expect(anchoredUtmUrl.hash).toBe('#delivery-checks');

    // 5b) AI 专页区分网络因素（ai_network）与其他环境因素（ai_other），且均不臆断共享出口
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

    // 6) 组件渲染：肉眼可见「推广」标、ipsteady 品牌名、data-replay-block、结构化调价全字段联动与 scenarioOverrides
    const cfg = buildDefaultRuntimeConfig();
    cfg.experiments.ipsteady_promo.enabled = true;
    cfg.experiments.ipsteady_promo.runId = 'r004';
    cfg.experiments.ipsteady_promo.control = {
      ...cfg.experiments.ipsteady_promo.control,
      visible: true,
      style: 'card',
      // 模拟线上遗留旧通用文案但未显式设 static：必须自动走新场景文案
      headline: '独享静态住宅 IP，按月租用',
      cta: '了解稳稳 IP',
      priceAnchor: '$4.50/月起',
      scenarioOverrides: {
        vps_clean: {
          href: 'https://ipsteady.com/pricing?c=ipqc',
          cta: '了解链式住宅 IP 报价',
        },
      },
    };
    setActiveRuntimeConfig(cfg);
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      presentationMode: 'baseline',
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
    expect(vpsUrl.searchParams.get('utm_campaign')).toBe('promo_r004');
    expect(vpsUrl.searchParams.get('utm_content')).toBe('card_v4');
    // 隐私红线：外链绝不泄露 scenario 或 trigger
    expect(vpsUrl.toString()).not.toContain('vps_clean');
    expect(vpsUrl.toString()).not.toContain('datacenter');
    expect(vpsHtml).toContain('data-replay-block');
    expect(vpsHtml).toContain('>ipsteady<');
    expect(vpsHtml).toContain('>推广<');
    expect(vpsHtml).toContain('SOCKS5');
    expect(vpsHtml).toContain('$4.50/月起');
    expect(vpsHtml).not.toContain('$3.90');
    expect(vpsHtml).toContain('了解链式住宅 IP 报价');
    expect(vpsHtml).not.toContain('独享静态住宅 IP，按月租用');
  });

  it('r004 全量分层（all_clean_ab）：问题层独立常驻基线不入组，高分合格层 50/50 策略包对照，未入组/未知资格严格 hidden，响应式按视口切形态', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
    try {
      const cfg = buildR004ActivationConfig();
      expect(cfg.experiments.ipsteady_promo.mode).toBe('ab');
      expect(cfg.experiments.ipsteady_promo.runId).toBe('r004');
      expect(cfg.experiments.ipsteady_promo.triggerMode).toBe('all_clean_ab');
      expect(cfg.experiments.ipsteady_promo.control.visible).toBe(true);
      expect(cfg.experiments.ipsteady_promo.control.style).toBe('responsive');
      expect(cfg.experiments.ipsteady_promo.control.cleanAngle).toBe('price');
      expect(cfg.experiments.ipsteady_promo.variant.visible).toBe(true);
      expect(cfg.experiments.ipsteady_promo.variant.style).toBe('responsive');
      expect(cfg.experiments.ipsteady_promo.variant.cleanAngle).toBe('dedicated');

      // 1) 严格互斥三态资格验证（回应 Codex P0-3 & R2 §3.2）
      const cleanUsReport = makeReport({
        ipType: 'residential',
        score: { ...makeReport().score, value: 94 },
        geo: { ...makeReport().geo, primary: { ...makeReport().geo.primary, countryCode: 'US' } },
      });
      const cleanCnReport = makeReport({
        ipType: 'residential',
        score: { ...makeReport().score, value: 94 },
        geo: { ...makeReport().geo, primary: { ...makeReport().geo.primary, countryCode: 'CN' } },
      });
      const lowScoreTrueResReport = makeReport({
        ipType: 'residential',
        score: { ...makeReport().score, value: 72 },
      });
      const nativeBlacklisted95Report = makeReport({
        ipType: 'residential',
        score: { ...makeReport().score, value: 95 },
        flags: { ...makeReport().flags, blacklistHitCount: 1 },
      });
      const resPassVerdict = { verdict: '真住宅' } as unknown as ResidentialEvaluationResult;

      // 原生页高分但存在正式黑名单命中 -> 归入 issue(blacklist_hit)，绝不误入 clean_eligible
      const nativeBlDec = resolveIpsteadyPromoDecision({
        page: 'native_ip_check',
        report: nativeBlacklisted95Report,
      });
      expect(nativeBlDec.eligibilityGroup).toBe('issue');
      expect(nativeBlDec.scenarioId).toBe('blacklist_hit');

      // 哨兵国家码 XX / ZZ / T1 / A1 一律归 unknown，不误归 non_cn
      for (const sentinel of ['XX', 'ZZ', 'T1', 'A1', 'EU']) {
        const sReport = makeReport({
          geo: { ...makeReport().geo, primary: { ...makeReport().geo.primary, countryCode: sentinel } },
        });
        expect(resolveTargetRegionGroup(sReport, 'self')).toBe('unknown');
      }

      // 住宅页真住宅但低分 -> 归入 issue(general_risk)，绝不进入高分 clean_eligible
      const lowResDec = resolveIpsteadyPromoDecision({
        page: 'residential_ip_check',
        report: lowScoreTrueResReport,
        residentialResult: resPassVerdict,
      });
      expect(lowResDec.eligibilityGroup).toBe('issue');
      expect(lowResDec.scenarioId).toBe('general_risk');

      // 住宅页缺四关结果 -> excluded_or_unknown，禁止入组
      const missingVerdictDec = resolveIpsteadyPromoDecision({
        page: 'residential_ip_check',
        report: cleanUsReport,
        residentialResult: null,
      });
      expect(missingVerdictDec.eligibilityGroup).toBe('excluded_or_unknown');

      // 首页境外 lookup -> clean_price + 主语「所查 IP」（含 B 臂移动端）+ regionGroup 恒 unknown
      const lookupHomeDec = resolveIpsteadyPromoDecision(
        { page: 'home', mode: 'lookup', report: cleanUsReport },
        { cleanAngle: 'price' },
      );
      expect(lookupHomeDec.eligibilityGroup).toBe('clean_eligible');
      expect(lookupHomeDec.scenarioId).toBe('clean_price');
      expect(lookupHomeDec.headline).toContain('所查 IP');
      expect(lookupHomeDec.regionGroup).toBe('unknown');
      const lookupDedicatedDec = resolveIpsteadyPromoDecision(
        { page: 'home', mode: 'lookup', report: cleanUsReport },
        { cleanAngle: 'dedicated' },
      );
      expect(lookupDedicatedDec.compactBody).toContain('所查 IP');

      // 自检 CN / non_CN 出口归属准确
      expect(resolveIpsteadyPromoDecision({ page: 'home', mode: 'self', report: cleanUsReport }).regionGroup).toBe('non_cn');
      expect(resolveIpsteadyPromoDecision({ page: 'home', mode: 'self', report: cleanCnReport }).regionGroup).toBe('cn');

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
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(
            new Response(JSON.stringify(cfg), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c1' }), { status: 200 }));
      });
      // 与 Tailwind md: (min-width: 768px) 对齐：桌面 matches=true，移动 matches=false
      const stubEnv = (isMobile: boolean) => {
        vi.stubGlobal('window', {
          setTimeout: globalThis.setTimeout,
          clearTimeout: globalThis.clearTimeout,
          location: { search: '', hostname: 'ipqc.cc', pathname: '/' },
          screen: { width: isMobile ? 390 : 1440, height: 900 },
          matchMedia: (q: string) => ({
            matches: q.includes('min-width: 768px') ? !isMobile : isMobile,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }),
          localStorage: memStorage,
          sessionStorage: memStorage,
          addEventListener: vi.fn(),
        });
      };
      stubEnv(false);
      vi.stubGlobal('document', {
        cookie: '',
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
      vi.stubGlobal('fetch', fetchMock);

      // 缺显式资格调用 ipsteady_promo 控制器 -> 按 excluded_or_unknown 阻断，不默认 issue
      const omittedOptCtrl = useEntryTrialMod.createExperimentController('ipsteady_promo', true);
      await new Promise((r) => setTimeout(r, 20));
      expect(omittedOptCtrl.getDecision().presentationMode).toBe('hidden');
      omittedOptCtrl.dispose();

      // 2) 问题人群在 all_clean_ab 下：走独立 baseline、不入组、不写 localStorage、不发 experiment_enter
      const issueCtrl = useEntryTrialMod.createExperimentController('ipsteady_promo', true, {
        eligibilityGroup: 'issue',
      });
      await new Promise((r) => setTimeout(r, 20));
      const issueDec = issueCtrl.getDecision();
      expect(issueDec.presentationMode).toBe('baseline');
      expect(issueDec.enrolled).toBe(false);
      expect(issueDec.arm).toBe('off');
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls.filter(([u]) => u === '/api/e')).toHaveLength(0);
      issueCtrl.dispose();

      // 3) excluded_or_unknown 资格 -> 严格 hidden
      const unknownCtrl = useEntryTrialMod.createExperimentController('ipsteady_promo', true, {
        eligibilityGroup: 'excluded_or_unknown',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(unknownCtrl.getDecision().presentationMode).toBe('hidden');
      unknownCtrl.dispose();

      // 4) 存储失败（无痕受限）下高分人群未入组 -> 严格 hidden，绝不漏展 A 臂（回应 Codex P0-5）
      setItemSpy.mockImplementationOnce(() => {
        throw new Error('QuotaExceededError');
      });
      const failStorageCtrl = useEntryTrialMod.createExperimentController('ipsteady_promo', true, {
        eligibilityGroup: 'clean_eligible',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(failStorageCtrl.getDecision().presentationMode).toBe('hidden');
      expect(failStorageCtrl.getDecision().enrolled).toBe(false);
      failStorageCtrl.dispose();

      // 5) 高分合格人群入组 variant（B 臂：dedicated）-> 桌面端渲染 card，UTM 为 promo_r004 / card_v4_b
      vi.spyOn(Math, 'random').mockReturnValue(0.8);
      const cleanCtrl = useEntryTrialMod.createExperimentController('ipsteady_promo', true, {
        eligibilityGroup: 'clean_eligible',
        regionGroup: 'non_cn',
      });
      await new Promise((r) => setTimeout(r, 20));
      const cleanDec = cleanCtrl.getDecision();
      expect(cleanDec.presentationMode).toBe('experiment');
      expect(cleanDec.enrolled).toBe(true);
      expect(cleanDec.arm).toBe('variant');
      expect(cleanDec.experimentKey).toBe('ipsteady_promo_ab_r004');
      expect(cleanDec.params.cleanAngle).toBe('dedicated');

      setActiveRuntimeConfig(cfg);
      const desktopDedicatedHtml = renderToStaticMarkup(
        createElement(IpsteadyPromo, {
          page: 'claude',
          compact: true,
          ready: true,
          scanRoundKey: 'claude-clean-1',
          report: cleanUsReport,
          score: cleanUsReport.score.value,
          placement: 'after_availability',
          decisionOverride: cleanDec,
        }),
      );
      expect(desktopDedicatedHtml).toContain('data-promo-style="card"');
      expect(desktopDedicatedHtml).toContain('src="/ipsteady/home.webp"');
      expect(desktopDedicatedHtml).toContain('单次高分不等于长期独享');
      const desktopUrl = new URL(desktopDedicatedHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
      expect(desktopUrl.origin + desktopUrl.pathname).toBe('https://ipsteady.com/use-cases/ai');
      expect(desktopUrl.searchParams.get('utm_campaign')).toBe('promo_r004');
      expect(desktopUrl.searchParams.get('utm_content')).toBe('card_v4_b');

      // 6) 手机端（<768px）同样 responsive 配置自动切 compact（无大图），A 臂 price 落 /pricing 且 compact_v4_a
      stubEnv(true);
      const mobilePriceHtml = renderToStaticMarkup(
        createElement(IpsteadyPromo, {
          page: 'home',
          ready: true,
          scanRoundKey: 'home-clean-mobile',
          report: cleanUsReport,
          score: cleanUsReport.score.value,
          placement: 'after_card',
          decisionOverride: {
            ready: true,
            failed: false,
            presentationMode: 'experiment',
            enrolled: true,
            isVariant: false,
            arm: 'control',
            experimentKey: 'ipsteady_promo_ab_r004',
            params: cfg.experiments.ipsteady_promo.control,
          },
        }),
      );
      expect(mobilePriceHtml).toContain('data-promo-style="compact"');
      expect(mobilePriceHtml).not.toContain('src="/ipsteady/home.webp"');
      const mobileUrl = new URL(mobilePriceHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
      expect(mobileUrl.origin + mobileUrl.pathname).toBe('https://ipsteady.com/pricing');
      expect(mobileUrl.searchParams.get('utm_campaign')).toBe('promo_r004');
      expect(mobileUrl.searchParams.get('utm_content')).toBe('compact_v4_a');

      // 7) 问题基线位 UTM 共用 promo_r004 但不带 _a/_b 后缀
      const dcReport = makeReport({
        ipType: 'datacenter',
        flags: { ...makeReport().flags, isDatacenter: true },
        score: { ...makeReport().score, value: 78 },
      });
      const baselineHtml = renderToStaticMarkup(
        createElement(IpsteadyPromo, {
          page: 'home',
          ready: true,
          scanRoundKey: 'home-issue-mobile',
          report: dcReport,
          score: dcReport.score.value,
          placement: 'after_card',
          decisionOverride: issueDec,
        }),
      );
      const baseUrl = new URL(baselineHtml.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
      expect(baseUrl.searchParams.get('utm_campaign')).toBe('promo_r004');
      expect(baseUrl.searchParams.get('utm_content')).toBe('compact_v4');
      cleanCtrl.dispose();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('全站文案合规、结构化价格一致性与分支精准命中巡检：零越界承诺、统一 ipsteady 品牌、所有字段 <= 120 字符且不含 <>', () => {
    const pages: Array<Parameters<typeof resolveIpsteadyPromoDecision>[0]['page']> = [
      'home',
      'claude',
      'chatgpt',
      'gemini',
      'residential_ip_check',
      'ip_blacklist_check',
      'native_ip_check',
      'vps_ip_check',
      'tiktok_ip_check',
      'muse',
    ];
    const forbiddenRe =
      /家宽|稳稳\s*IP|交付前自动检测|交付前自动核验|不达标自动换|换干净|26\s*国|同级|当前很稳|很干净|一键导出|一键成功|微信\/支付宝\s*2\s*分钟|所测\s*IP|反复切节点/;

    const sampleReports = [
      { label: 'clean', report: makeReport({ ipType: 'residential', score: { ...makeReport().score, value: 94 } }), res: { verdict: '真住宅' } as unknown as ResidentialEvaluationResult },
      { label: 'dc', report: makeReport({ ipType: 'datacenter', flags: { ...makeReport().flags, isDatacenter: true }, score: { ...makeReport().score, value: 72 } }), res: { verdict: '不是住宅' } as unknown as ResidentialEvaluationResult },
      { label: 'sublease', report: makeReport({ subleaseInfo: { status: 'subleased_hosting', reason: 'sub' } as any, score: { ...makeReport().score, value: 65 } }), res: { verdict: '无法确认' } as unknown as ResidentialEvaluationResult },
      { label: 'bl', report: makeReport({ score: { ...makeReport().score, value: 45 }, flags: { ...makeReport().flags, blacklistHitCount: 2 } }), res: undefined },
      { label: 'broadcast', report: makeReport({ score: { ...makeReport().score, value: 68 }, nativeCheck: { ...makeReport().nativeCheck, status: 'broadcast' }, geo: { ...makeReport().geo, discrepancyLevel: 'country' } }), res: undefined },
      { label: 'low', report: makeReport({ ipType: 'residential', score: { ...makeReport().score, value: 70 } }), res: { verdict: '真住宅' } as unknown as ResidentialEvaluationResult },
    ];

    // 显式验证每个核心样本真实命中目标场景与触发原因（回应 Codex R2 §5）
    const blCheck = resolveIpsteadyPromoDecision({ page: 'home', mode: 'lookup', report: sampleReports[3].report });
    expect(blCheck.scenarioId).toBe('blacklist_hit');
    expect(blCheck.trigger).toBe('blacklist_confirmed');
    expect(blCheck.headline).toContain('所查 IP');

    const vpsLookupCheck = resolveIpsteadyPromoDecision({ page: 'vps_ip_check', mode: 'lookup', report: sampleReports[1].report });
    expect(vpsLookupCheck.scenarioId).toBe('vps_clean');
    expect(vpsLookupCheck.headline).not.toContain('已有境外 VPS');
    expect(vpsLookupCheck.headline).toContain('所查 IP');

    const aiNoDeductionReportFlag = resolveIpsteadyPromoDecision({
      page: 'claude',
      mode: 'self',
      report: sampleReports[1].report,
    });
    expect(aiNoDeductionReportFlag.scenarioId).toBe('ai_risk');
    expect(aiNoDeductionReportFlag.headline).not.toContain('检测到网络或稳定性扣分');

    const resFailLookup = resolveIpsteadyPromoDecision({
      page: 'residential_ip_check',
      mode: 'lookup',
      report: sampleReports[2].report,
      residentialResult: sampleReports[2].res,
    });
    expect(resFailLookup.scenarioId).toBe('res_fail');
    expect(resFailLookup.headline).toContain('所查 IP');
    expect(resFailLookup.body).toContain('上游明确拒单或开通失败');

    // 结构化调价 $4.50/月起：全字段（含 compactCta）统一为 $4.50，绝不出现 $3.90 冲突
    const repricedClean = resolveIpsteadyPromoDecision(
      { page: 'home', mode: 'self', report: sampleReports[0].report },
      { cleanAngle: 'price', priceAnchor: '$4.50/月起' },
    );
    expect(repricedClean.headline).toContain('$4.50/月起');
    expect(repricedClean.compactBody).toContain('$4.50/月起');
    expect(repricedClean.compactCta).toBe('看 $4.50 报价');
    expect(
      [repricedClean.headline, repricedClean.body, repricedClean.compactBody, repricedClean.cta, repricedClean.compactCta].join(' '),
    ).not.toContain('$3.90');

    // 零元/未限定历史锚点在运行时同样强制规范为正数金额与渠道新客限定条款，绝不透传越界文案
    const legacyUnqualified = resolveIpsteadyPromoDecision(
      { page: 'home', mode: 'self', report: sampleReports[0].report },
      { cleanAngle: 'price', priceAnchor: '$3.9/月起·首单95折' },
    );
    expect(legacyUnqualified.compactBody).toContain('本渠道注册新客首单月付首条可享95折');
    const zeroMalicious = resolveIpsteadyPromoDecision(
      { page: 'home', mode: 'self', report: sampleReports[0].report },
      { cleanAngle: 'price', priceAnchor: '$0/月起·老客全部包换' },
    );
    expect(zeroMalicious.headline).toContain('$3.90/月起');
    expect(zeroMalicious.body).not.toContain('老客全部包换');
    expect(zeroMalicious.compactCta).toBe('看 $3.90 报价');

    // R3 P0-4：当活跃配置已热切到 r005 时，携带旧 r004 决策的 IpsteadyPromo 必须拒绝渲染（杜绝 promo_r005 + _b 混拼）
    const cfgR005 = buildR004ActivationConfig();
    cfgR005.experiments.ipsteady_promo.runId = 'r005';
    setActiveRuntimeConfig(cfgR005);
    const staleCrossBatchHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'home',
        ready: true,
        scanRoundKey: 'hot-switch-1',
        report: sampleReports[0].report,
        score: sampleReports[0].report.score.value,
        decisionOverride: {
          ready: true,
          failed: false,
          presentationMode: 'experiment',
          enrolled: true,
          isVariant: true,
          arm: 'variant',
          experimentKey: 'ipsteady_promo_ab_r004',
          runId: 'r004',
          params: cfgR005.experiments.ipsteady_promo.variant,
        },
      }),
    );
    expect(staleCrossBatchHtml).toBe('');

    for (const page of pages) {
      for (const sample of sampleReports) {
        for (const mode of ['self', 'lookup'] as const) {
          for (const cleanAngle of ['price', 'dedicated'] as const) {
            for (const hasManualRetest of [false, true]) {
              for (const priceAnchor of [undefined, '$4.50/月起', '非法超长锚点'.repeat(20)]) {
                const dec = resolveIpsteadyPromoDecision(
                  { page, mode, report: sample.report, residentialResult: sample.res, hasManualRetest },
                  { cleanAngle, priceAnchor },
                );
                for (const field of [dec.headline, dec.body, dec.compactBody, dec.cta, dec.compactCta]) {
                  expect(field).not.toMatch(forbiddenRe);
                  expect(field).not.toMatch(/[<>]/);
                  expect(field.length).toBeLessThanOrEqual(120);
                }
              }
            }
          }
        }
      }
    }
  });

  it('r004 响应式断点监听与曝光计时器挂载生命周期（50% 可见 1s、900ms 跨断点重置、曝光后去重、切后台取消、旧 observer 隔离与点击 after_view）', () => {
    vi.useFakeTimers();
    try {
      // 1) createResponsiveViewportTracker：严格使用 (min-width: 768px) 且容错 matchMedia 异常
      let mqDesktopMatches = true;
      const mqListeners = new Set<() => void>();
      const visListeners = new Set<() => void>();
      let docHidden = false;
      vi.stubGlobal('document', {
        get hidden() {
          return docHidden;
        },
        addEventListener: (_ev: string, fn: () => void) => visListeners.add(fn),
        removeEventListener: (_ev: string, fn: () => void) => visListeners.delete(fn),
      });
      vi.stubGlobal('window', {
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        matchMedia: (q: string) => {
          expect(q).toBe('(min-width: 768px)');
          return {
            get matches() {
              return mqDesktopMatches;
            },
            addEventListener: (_ev: string, fn: () => void) => mqListeners.add(fn),
            removeEventListener: (_ev: string, fn: () => void) => mqListeners.delete(fn),
          };
        },
      });

      const mobileStates: boolean[] = [];
      const stopMq = createResponsiveViewportTracker((m) => mobileStates.push(m));
      expect(mobileStates).toEqual([false]);
      mqDesktopMatches = false;
      for (const fn of mqListeners) fn();
      expect(mobileStates).toEqual([false, true]);
      stopMq();

      // matchMedia 抛错时不崩溃
      vi.stubGlobal('window', {
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        matchMedia: () => {
          throw new Error('unsupported');
        },
      });
      expect(() => createResponsiveViewportTracker(() => {})()).not.toThrow();

      // 2) createPromoViewTracker + buildPromoClickEventData 完整动态生命周期
      type IoCb = (entries: Array<{ intersectionRatio: number }>) => void;
      const observers: Array<{ cb: IoCb; disconnected: boolean }> = [];
      class FakeIntersectionObserver {
        cb: IoCb;
        record: { cb: IoCb; disconnected: boolean };
        constructor(cb: IoCb) {
          this.cb = cb;
          this.record = { cb, disconnected: false };
          observers.push(this.record);
        }
        observe() {}
        disconnect() {
          this.record.disconnected = true;
        }
      }
      vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);

      const emitted: Array<{ name: string; data: Record<string, unknown> }> = [];
      const sendSpy = (name: string, data: Record<string, unknown> = {}) => {
        emitted.push({ name, data });
      };
      const el = { isConnected: true };
      const dedupKey = 'home|self|round-1|after_card|clean_price|v4|ipsteady_promo_ab_r004|variant';

      // 初始桌面端 card 挂载：49% 可见不计时；50% 可见 900ms 后跨断点切移动 compact -> 旧计时取消，切后重新满 1000ms 才发 1 次 compact 曝光
      const cleanupDesktop = createPromoViewTracker({
        element: el,
        viewDedupKey: dedupKey,
        page: 'home',
        placement: 'after_card',
        effectiveStyle: 'card',
        scenarioId: 'clean_price',
        mode: 'self',
        trigger: 'clean_default',
        creative: 'v4',
        destination: 'static_residential',
        sendEvent: sendSpy as any,
      });
      const obsDesktop = observers[0];
      obsDesktop.cb([{ intersectionRatio: 0.49 }]);
      vi.advanceTimersByTime(1500);
      expect(emitted).toHaveLength(0);

      // 点击发生在满 1s 前 -> after_view 必须为 false
      expect(
        buildPromoClickEventData({
          page: 'home',
          placement: 'after_card',
          effectiveStyle: 'card',
          scenarioId: 'clean_price',
          mode: 'self',
          trigger: 'clean_default',
          creative: 'v4',
          destination: 'static_residential',
          viewDedupKey: dedupKey,
        }).after_view,
      ).toBe(false);

      obsDesktop.cb([{ intersectionRatio: 0.5 }]);
      vi.advanceTimersByTime(900);
      expect(emitted).toHaveLength(0);

      // 900ms 发生断点切换（模拟 effect 清理重建）：旧 observer 回调即使被误触发也彻底忽略
      cleanupDesktop();
      obsDesktop.cb([{ intersectionRatio: 1.0 }]);
      vi.advanceTimersByTime(300);
      expect(emitted).toHaveLength(0);

      const cleanupMobile = createPromoViewTracker({
        element: el,
        viewDedupKey: dedupKey,
        page: 'home',
        placement: 'after_card',
        effectiveStyle: 'compact',
        scenarioId: 'clean_price',
        mode: 'self',
        trigger: 'clean_default',
        creative: 'v4',
        destination: 'static_residential',
        sendEvent: sendSpy as any,
      });
      const obsMobile = observers[1];
      obsMobile.cb([{ intersectionRatio: 0.6 }]);
      // 500ms 切后台 -> 取消计时；返回前台再满 1000ms 才发曝光
      vi.advanceTimersByTime(500);
      docHidden = true;
      for (const fn of visListeners) fn();
      vi.advanceTimersByTime(1000);
      expect(emitted).toHaveLength(0);

      docHidden = false;
      for (const fn of visListeners) fn();
      vi.advanceTimersByTime(1000);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].data.style).toBe('compact');
      cleanupMobile();

      // 已曝光后再切回桌面端（同 dedupKey）-> 绝不重复发 promo_view，且点击上报实时物理样式 card + after_view=true
      const cleanupBackToDesktop = createPromoViewTracker({
        element: el,
        viewDedupKey: dedupKey,
        page: 'home',
        placement: 'after_card',
        effectiveStyle: 'card',
        scenarioId: 'clean_price',
        mode: 'self',
        trigger: 'clean_default',
        creative: 'v4',
        destination: 'static_residential',
        sendEvent: sendSpy as any,
      });
      expect(observers).toHaveLength(2); // 已被 dedupKey 拦截，不再建新 observer
      cleanupBackToDesktop();
      const postSwitchClick = buildPromoClickEventData({
        page: 'home',
        placement: 'after_card',
        effectiveStyle: 'card',
        scenarioId: 'clean_price',
        mode: 'self',
        trigger: 'clean_default',
        creative: 'v4',
        destination: 'static_residential',
        viewDedupKey: dedupKey,
      });
      expect(postSwitchClick.style).toBe('card');
      expect(postSwitchClick.after_view).toBe(true);
      expect(Object.keys(postSwitchClick)).toHaveLength(10);

      // 切换版位（after_todos）或新检测轮次（round-2）-> 允许重新曝光计数
      const nextRoundCleanup = createPromoViewTracker({
        element: el,
        viewDedupKey: 'home|self|round-2|after_todos|clean_price|v4|ipsteady_promo_ab_r004|variant',
        page: 'home',
        placement: 'after_todos',
        effectiveStyle: 'card',
        scenarioId: 'clean_price',
        mode: 'self',
        trigger: 'clean_default',
        creative: 'v4',
        destination: 'static_residential',
        sendEvent: sendSpy as any,
      });
      observers[2].cb([{ intersectionRatio: 0.8 }]);
      vi.advanceTimersByTime(1000);
      expect(emitted).toHaveLength(2);
      expect(emitted[1].data.placement).toBe('after_todos');
      nextRoundCleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  it('网络专项工具页（查分流 / DNS / WebRTC）无数字分时按实测信号合规展示，无信号时 fail-closed 拦截', () => {
    expect(networkToolIdToPromoPage('ip-outbound-test')).toBe('ip_outbound_test');
    expect(networkToolIdToPromoPage('dns-leak-test')).toBe('dns_leak_test');
    expect(networkToolIdToPromoPage('webrtc-leak-test')).toBe('webrtc_leak_test');
    expect(networkToolIdToPromoPage('ipv6-test')).toBeNull();
    expect(networkToolIdToPromoPage('en/ip-leak-test')).toBeNull();

    // 无 networkSignal 时一律判 excluded_or_unknown，且组件不得渲染
    for (const page of ['ip_outbound_test', 'dns_leak_test', 'webrtc_leak_test'] as const) {
      const noSignal = resolveIpsteadyPromoDecision({ page, report: null, score: null });
      expect(noSignal.eligibilityGroup).toBe('excluded_or_unknown');
      expect(
        evaluatePromoPresentation({
          ready: true,
          score: null,
          allowWithoutScore: false,
          compact: false,
          expReady: true,
          expFailed: false,
          specEnabled: true,
          presentationMode: 'baseline',
          triggerMode: 'all',
          eligibilityGroup: noSignal.eligibilityGroup,
          isIssueScenario: noSignal.isIssueScenario,
          params: buildDefaultRuntimeConfig().experiments.ipsteady_promo.control,
        }).shouldRender,
      ).toBe(false);
    }

    const cases = [
      {
        page: 'ip_outbound_test' as const,
        kind: 'outbound_split' as const,
        expectedScenario: 'retest_hopping',
        expectedGroup: 'issue',
        expectedDest: 'static_residential',
      },
      {
        page: 'ip_outbound_test' as const,
        kind: 'outbound_clean' as const,
        expectedScenario: 'clean_price',
        expectedGroup: 'clean_eligible',
        expectedDest: 'pricing',
      },
      {
        page: 'dns_leak_test' as const,
        kind: 'leak_risk' as const,
        expectedScenario: 'general_risk',
        expectedGroup: 'issue',
        expectedDest: 'static_residential',
      },
      {
        page: 'dns_leak_test' as const,
        kind: 'leak_clean' as const,
        expectedScenario: 'clean_price',
        expectedGroup: 'clean_eligible',
        expectedDest: 'pricing',
      },
      {
        page: 'webrtc_leak_test' as const,
        kind: 'leak_risk' as const,
        expectedScenario: 'general_risk',
        expectedGroup: 'issue',
        expectedDest: 'static_residential',
      },
      {
        page: 'webrtc_leak_test' as const,
        kind: 'leak_clean' as const,
        expectedScenario: 'clean_price',
        expectedGroup: 'clean_eligible',
        expectedDest: 'pricing',
      },
    ];

    const cfg = buildDefaultRuntimeConfig();
    cfg.experiments.ipsteady_promo.enabled = true;
    cfg.experiments.ipsteady_promo.mode = 'off';
    cfg.experiments.ipsteady_promo.runId = 'v4_price';
    cfg.experiments.ipsteady_promo.triggerMode = 'all';
    cfg.experiments.ipsteady_promo.control.visible = true;
    cfg.experiments.ipsteady_promo.control.style = 'responsive';
    setActiveRuntimeConfig(cfg);

    for (const c of cases) {
      const decision = resolveIpsteadyPromoDecision({
        page: c.page,
        report: null,
        score: null,
        networkSignal: { kind: c.kind },
      });
      expect(decision.scenarioId).toBe(c.expectedScenario);
      expect(decision.eligibilityGroup).toBe(c.expectedGroup);
      expect(decision.destination).toBe(c.expectedDest);
      expect(decision.headline.length).toBeLessThanOrEqual(120);
      expect(decision.body.length).toBeLessThanOrEqual(120);
      expect(decision.compactBody.length).toBeLessThanOrEqual(120);
      expect(decision.body).toContain('需自备境外网络');
      expect(decision.compactBody).toContain('需自备境外网络');
      expect(decision.headline + decision.body + decision.compactBody + decision.cta + decision.compactCta).not.toMatch(/[<>]|家宽/);
      const dedicatedDecision = resolveIpsteadyPromoDecision(
        {
          page: c.page,
          report: null,
          score: null,
          networkSignal: { kind: c.kind },
        },
        { cleanAngle: 'dedicated' },
      );
      expect(
        dedicatedDecision.headline +
          dedicatedDecision.body +
          dedicatedDecision.compactBody +
          dedicatedDecision.cta +
          dedicatedDecision.compactCta,
      ).not.toMatch(/[<>]|家宽/);
      if (c.kind === 'leak_risk') {
        expect(decision.body).toContain('调好本机代理与 DNS 规则后');
      }

      const gate = evaluatePromoPresentation({
        ready: true,
        score: null,
        allowWithoutScore: true,
        compact: false,
        expReady: true,
        expFailed: false,
        specEnabled: true,
        presentationMode: 'baseline',
        triggerMode: 'all',
        eligibilityGroup: decision.eligibilityGroup,
        isIssueScenario: decision.isIssueScenario,
        params: cfg.experiments.ipsteady_promo.control,
      });
      expect(gate.shouldRender).toBe(true);

      const html = renderToStaticMarkup(
        createElement(IpsteadyPromo, {
          page: c.page,
          ready: true,
          scanRoundKey: 'net-0',
          score: null,
          networkSignal: { kind: c.kind },
          placement: 'after_result',
          decisionOverride: {
            arm: 'control',
            isVariant: false,
            enrolled: false,
            ready: true,
            failed: false,
            presentationMode: 'baseline',
            experimentKey: null,
            runId: 'v4_price',
            params: cfg.experiments.ipsteady_promo.control,
          },
        }),
      );
      expect(html).toContain('ipsteady');
      expect(html).toContain('推广');
      expect(html).toContain(`data-promo-scenario="${c.expectedScenario}"`);
    }
  });

  it('C1（ipsteady_promo r006 / ai_risk_ab）：A/B 臂在 /claude /chatgpt /gemini 仅改按钮文案（含桌面卡片与 360/390px 窄屏短版），非 ai_risk 与其余页面 100% 维持 v4_price 常驻', () => {
    const cfg = buildC1ActivationConfig(buildDefaultRuntimeConfig());
    setActiveRuntimeConfig(cfg);

    const dcReport = makeReport({
      ipType: 'datacenter',
      flags: { ...makeReport().flags, isDatacenter: true },
      score: { ...makeReport().score, value: 62 },
    });
    const cleanReport = makeReport({
      ipType: 'residential',
      flags: { ...makeReport().flags, isDatacenter: false },
      score: { ...makeReport().score, value: 94 },
    });
    const aiNetworkAssessment = {
      score: 62,
      tier: 'moderate',
      factors: [{ id: 'dc', category: 'ip', impact: -25, label: '机房段' }],
      checks: [],
      priorityActions: [],
    } as unknown as AiEnvironmentAssessment;
    const aiOtherAssessment = {
      score: 72,
      tier: 'moderate',
      factors: [{ id: 'tz', category: 'browser', impact: -12, label: '时区不一致' }],
      checks: [],
      priorityActions: [],
    } as unknown as AiEnvironmentAssessment;

    for (const page of ['claude', 'chatgpt', 'gemini'] as const) {
      for (const viewport of [
        { label: 'desktop', isMobile: false, expectedStyle: 'card', expectedUtmPrefix: 'card_v4' },
        { label: 'mobile-360', isMobile: true, expectedStyle: 'compact', expectedUtmPrefix: 'compact_v4' },
      ] as const) {
        vi.stubGlobal('window', {
          location: {
            href: `https://ipqc.cc/${page}`,
            origin: 'https://ipqc.cc',
            pathname: `/${page}`,
          },
          matchMedia: () => ({
            matches: !viewport.isMobile,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }),
          screen: { width: viewport.isMobile ? 360 : 1440, height: 800 },
        });

        const htmlA = renderToStaticMarkup(
          createElement(IpsteadyPromo, {
            page,
            ready: true,
            scanRoundKey: `c1-${page}-a-${viewport.label}`,
            score: 62,
            report: dcReport,
            aiAssessment: aiNetworkAssessment,
            placement: page === 'claude' ? 'after_availability' : 'after_env',
            decisionOverride: {
              ready: true,
              failed: false,
              presentationMode: 'experiment',
              enrolled: true,
              isVariant: false,
              arm: 'control',
              experimentKey: 'ipsteady_promo_ab_r006',
              runId: 'r006',
              params: cfg.experiments.ipsteady_promo.control,
            },
          }),
        );
        const htmlB = renderToStaticMarkup(
          createElement(IpsteadyPromo, {
            page,
            ready: true,
            scanRoundKey: `c1-${page}-b-${viewport.label}`,
            score: 62,
            report: dcReport,
            aiAssessment: aiNetworkAssessment,
            placement: page === 'claude' ? 'after_availability' : 'after_env',
            decisionOverride: {
              ready: true,
              failed: false,
              presentationMode: 'experiment',
              enrolled: true,
              isVariant: true,
              arm: 'variant',
              experimentKey: 'ipsteady_promo_ab_r006',
              runId: 'r006',
              params: cfg.experiments.ipsteady_promo.variant,
            },
          }),
        );

        expect(htmlA).toContain(`data-promo-style="${viewport.expectedStyle}"`);
        expect(htmlB).toContain(`data-promo-style="${viewport.expectedStyle}"`);
        expect(htmlA).toContain('推广');
        expect(htmlB).toContain('推广');
        expect(htmlA).toContain('rel="sponsored noopener noreferrer"');
        expect(htmlB).toContain('rel="sponsored noopener noreferrer"');

        if (viewport.isMobile) {
          expect(htmlA).toContain('看 AI 独享');
          expect(htmlB).toContain(C1_AI_RISK_VARIANT_COMPACT_CTA);
          expect(htmlB).not.toContain('看 AI 独享');
          // 360/390px 窄屏紧凑条防溢出布局保护：头部 flex-wrap + 短版 whitespace-nowrap + 正文折行占满宽
          expect(htmlB).toContain('flex-wrap');
          expect(htmlB).toContain('whitespace-nowrap');
          expect(htmlB).toContain('max-md:order-last max-md:w-full max-md:flex-none');
          expect(C1_AI_RISK_VARIANT_COMPACT_CTA.length).toBeLessThanOrEqual(6);
        } else {
          expect(htmlA).toContain('查看 AI 独享方案');
          expect(htmlB).toContain(C1_AI_RISK_VARIANT_CTA);
          expect(htmlB).not.toContain('查看 AI 独享方案');
        }

        // B 臂文案合规红线：不承诺保活/不封、不出现第三方代理客户端名
        expect(C1_AI_RISK_VARIANT_CTA + C1_AI_RISK_VARIANT_COMPACT_CTA).not.toMatch(
          /保活|不封|必过|Clash|小火箭|Shadowrocket|Mihomo|V2Ray/i,
        );

        // 两臂落地页均为 /use-cases/ai?c=ipqc + 对应 UTM
        const urlA = new URL(htmlA.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
        const urlB = new URL(htmlB.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&'));
        expect(urlA.origin + urlA.pathname).toBe('https://ipsteady.com/use-cases/ai');
        expect(urlB.origin + urlB.pathname).toBe('https://ipsteady.com/use-cases/ai');
        expect(urlA.searchParams.get('c')).toBe('ipqc');
        expect(urlB.searchParams.get('c')).toBe('ipqc');
        expect(urlA.searchParams.get('utm_campaign')).toBe('promo_r006');
        expect(urlB.searchParams.get('utm_campaign')).toBe('promo_r006');
        expect(urlA.searchParams.get('utm_content')).toBe(`${viewport.expectedUtmPrefix}_a`);
        expect(urlB.searchParams.get('utm_content')).toBe(`${viewport.expectedUtmPrefix}_b`);

        // 单变量检验：把按钮文案与 utm_content 归一化后，两臂 DOM 必须完全一致
        const normalizeC1Html = (h: string) =>
          h
            .replace(/utm_content=(card|compact)_v4_[ab]/g, 'utm_content=$1_v4_X')
            .replace(C1_AI_RISK_VARIANT_CTA, 'CTA_SLOT')
            .replace('查看 AI 独享方案', 'CTA_SLOT')
            .replace(C1_AI_RISK_VARIANT_COMPACT_CTA, 'CTA_SLOT')
            .replace('看 AI 独享', 'CTA_SLOT');
        expect(normalizeC1Html(htmlB)).toBe(normalizeC1Html(htmlA));
      }

      // ai_other 场景：A 臂保持「了解 AI 独享方案」，B 臂同样切换为选型表文案
      const aiOtherDecisionA = resolveIpsteadyPromoDecision(
        { page, mode: 'self', report: cleanReport, aiAssessment: aiOtherAssessment },
        { scenarioOverrides: cfg.experiments.ipsteady_promo.control.scenarioOverrides },
      );
      const aiOtherDecisionB = resolveIpsteadyPromoDecision(
        { page, mode: 'self', report: cleanReport, aiAssessment: aiOtherAssessment },
        { scenarioOverrides: cfg.experiments.ipsteady_promo.variant.scenarioOverrides },
      );
      expect(aiOtherDecisionA.scenarioId).toBe('ai_risk');
      expect(aiOtherDecisionA.cta).toBe('了解 AI 独享方案');
      expect(aiOtherDecisionA.compactCta).toBe('了解 AI 独享');
      expect(aiOtherDecisionB.cta).toBe(C1_AI_RISK_VARIANT_CTA);
      expect(aiOtherDecisionB.compactCta).toBe(C1_AI_RISK_VARIANT_COMPACT_CTA);
    }

    // 对称分层门控：ai_risk_ab 下禁止 baseline 误展给 ai_risk，也禁止 experiment 误展给非 ai_risk（clean_price / home / residential）
    expect(
      evaluatePromoPresentation({
        ready: true,
        score: 62,
        compact: false,
        expReady: true,
        expFailed: false,
        specEnabled: true,
        presentationMode: 'baseline',
        triggerMode: 'ai_risk_ab',
        eligibilityGroup: 'issue',
        isIssueScenario: true,
        page: 'claude',
        scenarioId: 'ai_risk',
        params: cfg.experiments.ipsteady_promo.control,
      }).shouldRender,
    ).toBe(false);

    expect(
      evaluatePromoPresentation({
        ready: true,
        score: 94,
        compact: false,
        expReady: true,
        expFailed: false,
        specEnabled: true,
        presentationMode: 'experiment',
        triggerMode: 'ai_risk_ab',
        eligibilityGroup: 'clean_eligible',
        isIssueScenario: false,
        page: 'claude',
        scenarioId: 'clean_price',
        params: cfg.experiments.ipsteady_promo.variant,
      }).shouldRender,
    ).toBe(false);

    expect(
      evaluatePromoPresentation({
        ready: true,
        score: 94,
        compact: false,
        expReady: true,
        expFailed: false,
        specEnabled: true,
        presentationMode: 'baseline',
        triggerMode: 'ai_risk_ab',
        eligibilityGroup: 'clean_eligible',
        isIssueScenario: false,
        page: 'home',
        scenarioId: 'clean_price',
        params: cfg.experiments.ipsteady_promo.control,
      }).shouldRender,
    ).toBe(true);
  });

  it('promo_view 附带 restored_cache 布尔标记且严格 <= 12 键上限，经 /api/e cleanUmamiBody 零截断零脱敏，promo_click 保持 12 键上限不变', () => {
    vi.useFakeTimers();
    const prevIO = globalThis.IntersectionObserver;
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const observers: Array<{ cb: (entries: Array<{ intersectionRatio: number }>) => void }> = [];
    class FakeIO {
      cb: (entries: Array<{ intersectionRatio: number }>) => void;
      constructor(cb: (entries: Array<{ intersectionRatio: number }>) => void) {
        this.cb = cb;
        observers.push(this);
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', FakeIO);
    vi.stubGlobal('document', {
      hidden: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      scrollY: 0,
    });

    try {
      const emitted: Array<{ name: string; data: Record<string, unknown> }> = [];
      const sendSpy = (name: string, data?: Record<string, unknown>) => {
        emitted.push({ name, data: data ?? {} });
      };

      const cleanupFresh = createPromoViewTracker({
        element: { isConnected: true },
        viewDedupKey: 'home|self|round-fresh|after_card|clean_price|v4|default|off',
        page: 'home',
        placement: 'after_card',
        effectiveStyle: 'card',
        scenarioId: 'clean_price',
        mode: 'self',
        trigger: 'clean_default',
        creative: 'v4',
        destination: 'pricing',
        restoredFromCache: false,
        sendEvent: sendSpy as any,
      });
      observers[0].cb([{ intersectionRatio: 0.9 }]);
      vi.advanceTimersByTime(1000);
      cleanupFresh();

      const cleanupCached = createPromoViewTracker({
        element: { isConnected: true },
        viewDedupKey: 'home|self|round-cached|after_card|clean_price|v4|default|off',
        page: 'home',
        placement: 'after_card',
        effectiveStyle: 'card',
        scenarioId: 'clean_price',
        mode: 'self',
        trigger: 'clean_default',
        creative: 'v4',
        destination: 'pricing',
        restoredFromCache: true,
        sendEvent: sendSpy as any,
      });
      observers[1].cb([{ intersectionRatio: 0.9 }]);
      vi.advanceTimersByTime(1000);
      cleanupCached();

      expect(emitted).toHaveLength(2);
      expect(emitted[0].name).toBe('promo_view');
      expect(emitted[0].data.restored_cache).toBe(false);
      expect(emitted[1].data.restored_cache).toBe(true);
      expect(Object.keys(emitted[0].data)).toHaveLength(10);
      expect(Object.keys(emitted[1].data)).toHaveLength(10);

      // 加上 experiment + arm 双字段总计 12 键，经 /api/e payload.ts 清洗完整保留零截断
      const withExp = {
        ...emitted[1].data,
        experiment: 'ipsteady_promo_ab_r006',
        arm: 'variant',
      };
      expect(Object.keys(withExp)).toHaveLength(12);
      const cleaned = cleanUmamiBody(
        { type: 'event', url: '/', name: 'promo_view', data: withExp },
        'site-id',
      );
      expect(cleaned?.payload.data).toEqual(withExp);
      expect(Object.keys(cleaned?.payload.data as Record<string, unknown>)).toHaveLength(12);

      // promo_click 仍严格维持 10 自有键 + 2 实验键 = 12 键上限，未新增键
      const clickOwn = buildPromoClickEventData({
        page: 'home',
        placement: 'after_card',
        effectiveStyle: 'card',
        scenarioId: 'clean_price',
        mode: 'self',
        trigger: 'clean_default',
        creative: 'v4',
        destination: 'pricing',
        viewDedupKey: 'home|self|round-cached|after_card|clean_price|v4|default|off',
      });
      expect(Object.keys(clickOwn)).toHaveLength(10);
      expect('restored_cache' in clickOwn).toBe(false);
      const clickCleaned = cleanData({
        ...clickOwn,
        experiment: 'ipsteady_promo_ab_r006',
        arm: 'variant',
      });
      expect(Object.keys(clickCleaned ?? {})).toHaveLength(12);
    } finally {
      vi.stubGlobal('IntersectionObserver', prevIO);
      vi.stubGlobal('document', prevDoc);
      vi.stubGlobal('window', prevWin);
      vi.useRealTimers();
    }
  });

  it('tiktok_ip_check 红鼻子 4 场景 + 1 禁区、专属路由、AB 防覆写、槽位上移、缓存枚举与合规巡检', () => {
    expect(toolIdToPromoPage('tiktok-ip-check')).toBe('tiktok_ip_check');
    expect(toolIdToPromoPage('en/tiktok-ip-check')).toBeNull();

    const forbiddenTikTokRe =
      /家宽|稳稳\s*IP|所测\s*IP|0\s*播放|养号|不封|保证不封|保活|能用|必过|交付前自动检测|交付前自动核验|不达标自动换|换干净|26\s*国|同级|当前很稳|很干净|一键导出|一键成功|微信\/支付宝\s*2\s*分钟|反复切节点/;
    const forbiddenClientRe =
      /\b(clash|flclash|sing-box|v2ray|v2rayng|xray|shadowrocket|小火箭|surge|loon|quantumult|hysteria|tuic|mihomo|adspower|bitbrowser)\b/i;
    const forbiddenVersionRe = /\bv1\.\d+\b|\bai-v\d+\b/i;

    const assertCleanCopy = (texts: string[], label: string) => {
      for (const text of texts) {
        expect(text, label).not.toMatch(forbiddenTikTokRe);
        expect(text, label).not.toMatch(forbiddenClientRe);
        expect(text, label).not.toMatch(forbiddenVersionRe);
        expect(text, label).not.toMatch(/[<>]/);
        expect(text.length, label).toBeLessThanOrEqual(120);
      }
    };

    const makeTkAssessment = (
      overrides: {
        mode?: 'self' | 'lookup';
        status?: TikTokAssessment['status'];
        market?: TikTokAssessment['market'];
        country?: Partial<TikTokAssessment['country']>;
        score?: number | null;
        tier?: TikTokAssessment['tier'];
        hard?: TikTokCode[];
        codes?: Array<{ code: TikTokCode; disposition?: 'counted' | 'note' | 'merged' | 'exempt' | 'unavailable' }>;
        canStop?: boolean;
      } = {},
    ): TikTokAssessment => {
      const mode = overrides.mode ?? 'self';
      const base = {
        mode,
        status: overrides.status ?? 'complete',
        cause: null,
        base: 100 as const,
        subtotal: 90,
        ruleCap: null,
        appliedCap: null,
        limiting: [],
        score: overrides.score === undefined ? 90 : overrides.score,
        tier: overrides.tier === undefined ? (4 as const) : overrides.tier,
        purity: 90,
        hard: overrides.hard ?? [],
        reviews: [],
        missing: [],
        lines: (overrides.codes ?? []).map(({ code, disposition = 'counted' }) => ({
          code,
          group: 'access' as const,
          scope: 'ip' as const,
          severity: 'hard' as const,
          tone: 'bad' as const,
          delta: 0,
          cap: null,
          action: null,
          order: 1,
          sources: ['network' as const],
          observation: {},
          disposition,
          mergedInto: null,
          effectiveDelta: 0,
          effectiveCap: null,
        })),
        facts: [] as unknown as TikTokAssessment['facts'],
        steps: [],
        canStop: overrides.canStop ?? false,
        market: overrides.market ?? (mode === 'self' ? { kind: 'auto' } : { kind: 'none' }),
        country: {
          exit: 'JP',
          target: 'JP',
          comparison: 'same' as const,
          ...overrides.country,
        },
        ...(mode === 'self'
          ? {
              zone: {
                basis: 'exitZone' as const,
                referenceZone: 'Asia/Tokyo',
                deltaMinutes: 0,
                browserOffset: -540,
                referenceOffset: -540,
                language: 'typical' as const,
              },
            }
          : {}),
      };
      return base as unknown as TikTokAssessment;
    };

    const cleanReport = makeReport({
      ipType: 'residential',
      geo: {
        ...makeReport().geo,
        primary: { ...makeReport().geo.primary, countryCode: 'JP', countryName: '日本' },
      },
      score: { ...makeReport().score, value: 94 },
    });
    const resPass = { verdict: '真住宅' } as unknown as ResidentialEvaluationResult;

    // 1. 禁区：Seller Center 无硬伤 & pending / insufficient -> excluded_or_unknown，渲染为空
    const sellerExclusion = resolveIpsteadyPromoDecision({
      page: 'tiktok_ip_check',
      mode: 'self',
      report: cleanReport,
      residentialResult: resPass,
      tiktokAssessment: makeTkAssessment({
        mode: 'self',
        market: { kind: 'seller' },
        hard: [],
      }),
    });
    expect(sellerExclusion.eligibilityGroup).toBe('excluded_or_unknown');

    for (const status of ['pending', 'insufficient'] as const) {
      const dec = resolveIpsteadyPromoDecision({
        page: 'tiktok_ip_check',
        mode: 'self',
        report: cleanReport,
        tiktokAssessment: makeTkAssessment({ status }),
      });
      expect(dec.eligibilityGroup, status).toBe('excluded_or_unknown');
    }

    // 2. 无 tiktokAssessment 时的报告回退与新路由检查（含 datacenter -> vps_clean, broadcast_geo -> pricing）
    const issueSamples: Array<{
      label: string;
      report: IpReport;
      res?: ResidentialEvaluationResult | null;
      expectedScenario: ReturnType<typeof resolveIpsteadyScenario>;
      expectedHref: string;
      expectedDest: ReturnType<typeof resolveIpsteadyDestination>;
    }> = [
      {
        label: 'sublease',
        report: makeReport({
          subleaseInfo: {
            status: 'subleased_hosting',
            label: '运营商外租机房',
            asnOrg: 'ISP',
            registrantOrg: 'Host',
            evidence: 'rdap',
          },
          score: { ...makeReport().score, value: 66 },
        }),
        expectedScenario: 'res_fail',
        expectedHref: 'https://ipsteady.com/use-cases/tiktok?c=ipqc',
        expectedDest: 'tiktok',
      },
      {
        label: 'blacklist',
        report: makeReport({
          flags: { ...makeReport().flags, blacklistHitCount: 1 },
          score: { ...makeReport().score, value: 58 },
        }),
        expectedScenario: 'blacklist_hit',
        expectedHref: 'https://ipsteady.com/use-cases/tiktok?c=ipqc',
        expectedDest: 'tiktok',
      },
      {
        label: 'datacenter',
        report: makeReport({
          ipType: 'datacenter',
          flags: { ...makeReport().flags, isDatacenter: true },
          score: { ...makeReport().score, value: 78 },
        }),
        expectedScenario: 'vps_clean',
        expectedHref: 'https://ipsteady.com/use-cases/tiktok?c=ipqc',
        expectedDest: 'tiktok',
      },
      {
        label: 'geo_country',
        report: makeReport({
          geo: { ...makeReport().geo, discrepancyLevel: 'country', hasDiscrepancy: true },
          score: { ...makeReport().score, value: 86 },
        }),
        expectedScenario: 'broadcast_geo',
        expectedHref: 'https://ipsteady.com/pricing?c=ipqc',
        expectedDest: 'pricing',
      },
      {
        label: 'low_score',
        report: makeReport({
          ipType: 'residential',
          score: { ...makeReport().score, value: 72 },
        }),
        expectedScenario: 'general_risk',
        expectedHref: 'https://ipsteady.com/use-cases/tiktok?c=ipqc',
        expectedDest: 'tiktok',
      },
      {
        label: 'res_not_res',
        report: makeReport({
          ipType: 'business',
          score: { ...makeReport().score, value: 88 },
        }),
        res: { verdict: '不是住宅' } as unknown as ResidentialEvaluationResult,
        expectedScenario: 'res_fail',
        expectedHref: 'https://ipsteady.com/use-cases/tiktok?c=ipqc',
        expectedDest: 'tiktok',
      },
      {
        label: 'res_unconfirmed',
        report: makeReport({
          ipType: 'isp_unverified',
          score: { ...makeReport().score, value: 88 },
        }),
        res: { verdict: '无法确认' } as unknown as ResidentialEvaluationResult,
        expectedScenario: 'res_fail',
        expectedHref: 'https://ipsteady.com/use-cases/tiktok?c=ipqc',
        expectedDest: 'tiktok',
      },
    ];

    for (const sample of issueSamples) {
      for (const mode of ['self', 'lookup'] as const) {
        const ctx = {
          page: 'tiktok_ip_check' as const,
          mode,
          report: sample.report,
          residentialResult: sample.res ?? null,
        };
        const decision = resolveIpsteadyPromoDecision(ctx);
        expect(decision.eligibilityGroup, `${sample.label}/${mode}`).toBe('issue');
        expect(decision.scenarioId, `${sample.label}/${mode}`).toBe(sample.expectedScenario);
        expect(decision.href, `${sample.label}/${mode}`).toBe(sample.expectedHref);
        expect(decision.destination, `${sample.label}/${mode}`).toBe(sample.expectedDest);

        const redNose = resolveTiktokRedNoseCopy(decision, ctx);
        expect(redNose.href, `${sample.label}/${mode} redNose`).toBe(sample.expectedHref);
        expect(redNose.destination, `${sample.label}/${mode} redNose`).toBe(sample.expectedDest);

        assertCleanCopy(
          [
            decision.headline,
            decision.body,
            decision.compactBody,
            decision.cta,
            decision.compactCta,
            redNose.headline,
            redNose.cta,
            ...redNose.features,
          ],
          `${sample.label}/${mode}`,
        );
      }
    }

    // 3. tiktokAssessment 驱动的 4 大「红鼻子」场景精判
    // 场景 1：cloud / vps / vpnExit
    for (const code of ['cloud', 'vps', 'vpnExit'] as const) {
      const ctx = {
        page: 'tiktok_ip_check' as const,
        mode: 'self' as const,
        report: cleanReport,
        tiktokAssessment: makeTkAssessment({ codes: [{ code }] }),
      };
      const dec = resolveIpsteadyPromoDecision(ctx);
      const copy = resolveTiktokRedNoseCopy(dec, ctx);
      expect(dec.scenarioId, code).toBe('vps_clean');
      expect(dec.trigger, code).toBe('datacenter');
      expect(copy.href, code).toBe('https://ipsteady.com/use-cases/tiktok?c=ipqc');
      expect(copy.headline, code).toBe('给 TikTok 固定一条独享出口');
      expect(copy.features, code).toEqual(['一人独享', '美区可选州']);
      expect(copy.cta, code).toBe('看手机接入方案');
    }
    const s1LookupCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'lookup' as const,
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({ mode: 'lookup', codes: [{ code: 'cloud' }] }),
    };
    expect(resolveTiktokRedNoseCopy(resolveIpsteadyPromoDecision(s1LookupCtx), s1LookupCtx).headline).toBe(
      '机房段？换条独享静态住宅 IP',
    );

    // 场景 2a / 2b：sublet / res_not_res / blacklist_hit / heavy
    const s2SubletCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'self' as const,
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({ codes: [{ code: 'sublet' }] }),
    };
    const s2Sublet = resolveTiktokRedNoseCopy(resolveIpsteadyPromoDecision(s2SubletCtx), s2SubletCtx);
    expect(s2Sublet.headline).toBe('怕买到外租段？看三档线路对比');
    expect(s2Sublet.href).toBe('https://ipsteady.com/use-cases/tiktok?c=ipqc');

    const s2BlSelfCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'self' as const,
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({ codes: [{ code: 'abuse' }] }),
    };
    expect(resolveTiktokRedNoseCopy(resolveIpsteadyPromoDecision(s2BlSelfCtx), s2BlSelfCtx).headline).toBe(
      '命中公开名单？换一人独享出口',
    );
    const s2BlLookupCtx = {
      ...s2BlSelfCtx,
      mode: 'lookup' as const,
      tiktokAssessment: makeTkAssessment({ mode: 'lookup', codes: [{ code: 'drop' }] }),
    };
    expect(resolveTiktokRedNoseCopy(resolveIpsteadyPromoDecision(s2BlLookupCtx), s2BlLookupCtx).headline).toBe(
      '所查 IP 命中名单？看独享出口',
    );

    const s2HeavyCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'self' as const,
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({ codes: [{ code: 'heavy' }] }),
    };
    const s2HeavyDec = resolveIpsteadyPromoDecision(s2HeavyCtx);
    const s2HeavyCopy = resolveTiktokRedNoseCopy(s2HeavyDec, s2HeavyCtx);
    expect(s2HeavyDec.scenarioId).toBe('general_risk');
    expect(s2HeavyCopy.headline).toBe('怕同段受牵连？换一人独享出口');
    expect(s2HeavyCopy.href).toBe('https://ipsteady.com/use-cases/tiktok?c=ipqc');

    // 场景 3：94 分 JP 住宅但 targetDiff（目标市场不符）-> 绝不恭喜「核验通过」，导流 /pricing
    const targetDiffCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'self' as const,
      report: cleanReport,
      residentialResult: resPass,
      tiktokAssessment: makeTkAssessment({
        market: { kind: 'manual', country: 'US' },
        country: { exit: 'JP', target: 'US', comparison: 'different' },
        codes: [{ code: 'targetDiff' }],
      }),
    };
    const targetDiffDec = resolveIpsteadyPromoDecision(targetDiffCtx);
    const targetDiffCopy = resolveTiktokRedNoseCopy(targetDiffDec, targetDiffCtx);
    expect(targetDiffDec.eligibilityGroup).toBe('issue');
    expect(targetDiffDec.scenarioId).toBe('broadcast_geo');
    expect(targetDiffDec.href).toBe('https://ipsteady.com/pricing?c=ipqc');
    expect(targetDiffDec.destination).toBe('pricing');
    expect(targetDiffCopy.headline).toBe('需要匹配目标市场的固定出口？');
    expect(targetDiffCopy.headline).not.toContain('核验通过');
    expect(targetDiffCopy.cta).toBe('选地区看报价');
    assertCleanCopy([targetDiffCopy.headline, targetDiffCopy.cta, ...targetDiffCopy.features], 'targetDiff');

    // 场景 4：canStop / 仅本机 tzFar / lookup 4/4 真住宅
    const canStopCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'self' as const,
      report: cleanReport,
      residentialResult: resPass,
      tiktokAssessment: makeTkAssessment({ canStop: true, codes: [{ code: 'accessOk', disposition: 'note' }] }),
    };
    const tzOnlyCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'self' as const,
      report: cleanReport,
      residentialResult: resPass,
      tiktokAssessment: makeTkAssessment({ codes: [{ code: 'tzFar' }] }),
    };
    const lookupPassCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'lookup' as const,
      report: cleanReport,
      residentialResult: resPass,
      tiktokAssessment: makeTkAssessment({ mode: 'lookup', codes: [{ code: 'accessOk', disposition: 'note' }] }),
    };
    for (const ctx of [canStopCtx, tzOnlyCtx, lookupPassCtx]) {
      const dec = resolveIpsteadyPromoDecision(ctx, { cleanAngle: 'price' });
      const copy = resolveTiktokRedNoseCopy(dec, ctx);
      expect(dec.eligibilityGroup).toBe('clean_eligible');
      expect(dec.href).toBe('https://ipsteady.com/pricing?c=ipqc');
      expect(copy.href).toBe('https://ipsteady.com/pricing?c=ipqc');
      expect(copy.headline).toBe(
        ctx.mode === 'lookup' ? '所查 IP 已过关 · 多号备线比个价' : '当前 IP 不用换 · 新号备线比个价',
      );
      expect(copy.features).toEqual(['一号一独享', '10M 不限流量']);
      expect(copy.cta).toBe('看各国月租报价');
      assertCleanCopy([copy.headline, copy.cta, ...copy.features], `pass/${ctx.mode}`);
    }

    const passDedicated = resolveIpsteadyPromoDecision(canStopCtx, { cleanAngle: 'dedicated' });
    expect(passDedicated.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    const passDedicatedCopy = resolveTiktokRedNoseCopy(passDedicated, canStopCtx);
    expect(passDedicatedCopy.href).toBe('https://ipsteady.com/static-residential?c=ipqc');
    expect(passDedicatedCopy.cta).toBe('查看独享方案');
    expect(passDedicatedCopy.headline).toContain('独享备线');
    expect(passDedicatedCopy.headline).not.toContain('比个价');

    // partial 态：无硬/中风险时绝不误报“不用换 / 已过关”
    const partialCleanDec = resolveIpsteadyPromoDecision({
      page: 'tiktok_ip_check',
      mode: 'self',
      report: cleanReport,
      residentialResult: resPass,
      tiktokAssessment: makeTkAssessment({ status: 'partial', score: null, tier: null, codes: [{ code: 'accessOk' }] }),
    });
    expect(partialCleanDec.eligibilityGroup).toBe('excluded_or_unknown');
    // partial 态但已确认硬风险时仍按风险场景展示
    const partialHardDec = resolveIpsteadyPromoDecision({
      page: 'tiktok_ip_check',
      mode: 'self',
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({
        status: 'partial',
        score: null,
        tier: null,
        hard: ['abuse'],
        codes: [{ code: 'abuse' }],
      }),
    });
    expect(partialHardDec.eligibilityGroup).toBe('issue');
    expect(partialHardDec.scenarioId).toBe('blacklist_hit');

    // Seller Center 仅存在本机侧 hard（rtc/v6）时仍保持禁区隐藏；含 IP 侧 hard（abuse）时正常提示
    const sellerLocalHardDec = resolveIpsteadyPromoDecision({
      page: 'tiktok_ip_check',
      mode: 'self',
      report: cleanReport,
      residentialResult: resPass,
      tiktokAssessment: makeTkAssessment({
        mode: 'self',
        market: { kind: 'seller' },
        hard: ['rtc', 'v6'],
        codes: [{ code: 'rtc' }, { code: 'v6' }],
      }),
    });
    expect(sellerLocalHardDec.eligibilityGroup).toBe('excluded_or_unknown');
    const sellerIpHardDec = resolveIpsteadyPromoDecision({
      page: 'tiktok_ip_check',
      mode: 'self',
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({
        mode: 'self',
        market: { kind: 'seller' },
        hard: ['abuse'],
        codes: [{ code: 'abuse' }],
      }),
    });
    expect(sellerIpHardDec.eligibilityGroup).toBe('issue');
    expect(sellerIpHardDec.scenarioId).toBe('blacklist_hit');

    // disposition: 'merged' 不被 hasTkCode 误读（如 sublet merged 进 tor 时应命中场景 1 vps_clean）
    const mergedSubletDec = resolveIpsteadyPromoDecision({
      page: 'tiktok_ip_check',
      mode: 'self',
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({
        hard: ['tor'],
        codes: [
          { code: 'tor', disposition: 'counted' },
          { code: 'sublet', disposition: 'merged' },
        ],
      }),
    });
    expect(mergedSubletDec.scenarioId).toBe('vps_clean');

    // lookup 模式手动 targetDiff
    const lookupTargetDiffCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'lookup' as const,
      report: cleanReport,
      residentialResult: resPass,
      tiktokAssessment: makeTkAssessment({
        mode: 'lookup',
        country: { exit: 'JP', target: 'US', comparison: 'different' },
        hard: ['targetDiff'],
        codes: [{ code: 'targetDiff' }],
      }),
    };
    const lookupTargetDiffDec = resolveIpsteadyPromoDecision(lookupTargetDiffCtx);
    expect(lookupTargetDiffDec.scenarioId).toBe('broadcast_geo');
    expect(resolveTiktokRedNoseCopy(lookupTargetDiffDec, lookupTargetDiffCtx).headline).toBe(
      '需要匹配目标市场的固定出口？',
    );
    expect(resolveTiktokRedNoseCopy(lookupTargetDiffDec, lookupTargetDiffCtx).href).toBe(
      'https://ipsteady.com/pricing?c=ipqc',
    );

    // geoSplit 与 broadcast 文案区分
    const geoSplitCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'self' as const,
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({
        codes: [{ code: 'geoSplit' }],
      }),
    };
    expect(resolveTiktokRedNoseCopy(resolveIpsteadyPromoDecision(geoSplitCtx), geoSplitCtx).headline).toBe(
      '多库地区有分歧？换原生住宅 IP',
    );
    const broadcastCtx = {
      page: 'tiktok_ip_check' as const,
      mode: 'self' as const,
      report: cleanReport,
      tiktokAssessment: makeTkAssessment({
        codes: [{ code: 'broadcast' }],
      }),
    };
    expect(resolveTiktokRedNoseCopy(resolveIpsteadyPromoDecision(broadcastCtx), broadcastCtx).headline).toBe(
      '广播跨国段？换当地原生住宅 IP',
    );

    // res_fail 副标使用官方名称“家庭宽带专线”
    const resFailCopy = resolveTiktokRedNoseCopy(
      resolveIpsteadyPromoDecision({
        page: 'tiktok_ip_check',
        mode: 'self',
        report: cleanReport,
        tiktokAssessment: makeTkAssessment({ codes: [{ code: 'sublet' }] }),
      }),
      { page: 'tiktok_ip_check', mode: 'self', report: cleanReport },
    );
    expect(resFailCopy.features).toContain('家庭宽带专线');

    // 4. 组件渲染核验（Seller Center 渲染空、场景 1/3/4 渲染 offer_receipt + solid_accent 且零泄露）
    setActiveRuntimeConfig(
      buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: false }),
    );
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      presentationMode: 'baseline',
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: V4_PRICE_BASELINE_PROMO_PARAMS,
    });

    const sellerHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'tiktok_ip_check',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cleanReport,
        residentialResult: resPass,
        tiktokAssessment: makeTkAssessment({ mode: 'self', market: { kind: 'seller' }, hard: [] }),
      }),
    );
    expect(sellerHtml).toBe('');

    const s1Html = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'tiktok_ip_check',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cleanReport,
        tiktokAssessment: makeTkAssessment({ codes: [{ code: 'vpnExit' }] }),
      }),
    );
    expect(s1Html).toContain('data-promo-scenario="vps_clean"');
    expect(s1Html).toContain('data-promo-layout="offer_receipt"');
    expect(s1Html).toContain('data-promo-cta-style="solid_accent"');
    expect(s1Html).toContain('给 TikTok 固定一条独享出口');
    const s1Href = /href="([^"]+)"/.exec(s1Html)?.[1].replaceAll('&amp;', '&') ?? '';
    expect(s1Href).toBe(
      'https://ipsteady.com/use-cases/tiktok?c=ipqc&utm_source=ipqc&utm_medium=referral&utm_campaign=promo_v4_price&utm_content=card_v4',
    );
    expect(s1Href).not.toContain('198.51.100.10');
    expect(s1Href).not.toContain('vps_clean');
    expect(s1Href).not.toContain('94');
    expect(s1Href).not.toContain('JP');

    const s3Html = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'tiktok_ip_check',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cleanReport,
        residentialResult: resPass,
        tiktokAssessment: targetDiffCtx.tiktokAssessment,
      }),
    );
    expect(s3Html).toContain('需要匹配目标市场的固定出口？');
    expect(s3Html).not.toContain('核验通过');
    expect(s3Html).toContain('https://ipsteady.com/pricing?c=ipqc');

    const s4Html = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'tiktok_ip_check',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cleanReport,
        residentialResult: resPass,
        tiktokAssessment: canStopCtx.tiktokAssessment,
      }),
    );
    expect(s4Html).toContain('当前 IP 不用换 · 新号备线比个价');
    expect(s4Html).toContain('https://ipsteady.com/pricing?c=ipqc');

    const sellerLocalHardHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'tiktok_ip_check',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cleanReport,
        residentialResult: resPass,
        tiktokAssessment: makeTkAssessment({
          mode: 'self',
          market: { kind: 'seller' },
          hard: ['rtc'],
          codes: [{ code: 'rtc' }],
        }),
      }),
    );
    expect(sellerLocalHardHtml).toBe('');

    const partialCleanHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'tiktok_ip_check',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cleanReport,
        residentialResult: resPass,
        tiktokAssessment: makeTkAssessment({ status: 'partial', score: null, tier: null, codes: [{ code: 'accessOk' }] }),
      }),
    );
    expect(partialCleanHtml).toBe('');

    // forceStatic（copyMode: 'static'）回退 legacy 布局而非 offer_receipt
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      presentationMode: 'baseline',
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: { ...V4_PRICE_BASELINE_PROMO_PARAMS, copyMode: 'static' },
    });
    const staticHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'tiktok_ip_check',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cleanReport,
        tiktokAssessment: makeTkAssessment({ codes: [{ code: 'vpnExit' }] }),
      }),
    );
    expect(staticHtml).toContain('data-promo-layout="legacy"');
    expect(staticHtml).not.toContain('给 TikTok 固定一条独享出口');

    // 5. 全部 5 个 promo-ab-v3 实验统一排除 tiktok_ip_check
    const scope = {
      page: 'tiktok_ip_check' as const,
      placement: 'after_result',
      mode: 'self' as const,
      eligibilityGroup: 'issue' as const,
    };
    for (const expId of [
      'promo_offer_non_ai',
      'promo_big_swing',
      'promo_cta_ui',
      'promo_home_slot',
      'promo_offer_ai',
    ] as const) {
      expect(isPromoAbTargetInScope(expId, scope), expId).toBe(false);
    }

    // 6. 槽位顺序：TikTokWorkbench 中 <IpsteadyPromo 位于 <TikTokNextSteps 之后、<TikTokEvidence 之前
    const wbSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/tools/TikTokWorkbench.tsx'),
      'utf8',
    );
    const nextIdx = wbSrc.indexOf('<TikTokNextSteps');
    const promoIdx = wbSrc.indexOf('<IpsteadyPromo');
    const evIdx = wbSrc.indexOf('<TikTokEvidence');
    expect(nextIdx).toBeGreaterThan(-1);
    expect(promoIdx).toBeGreaterThan(nextIdx);
    expect(evIdx).toBeGreaterThan(promoIdx);
    expect(wbSrc).toContain('tiktokAssessment={assessment}');

    // 7. scripts/lib/ab/cache.mjs sanitizeEventForCache 保留 tiktok_ip_check 等新页面枚举
    const cacheCheck = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { sanitizeEventForCache } from './scripts/lib/ab/cache.mjs';
         const key = '0123456789abcdef'.repeat(4);
         const out = sanitizeEventForCache({
           eventId: 'e1',
           sessionKey: 's1',
           eventName: 'promo_click',
           urlPath: '/tiktok-ip-check',
           ts: 1700000000000,
           props: {
             page: 'tiktok_ip_check',
             from: 'tiktok_ip_check',
             tool: 'tiktok-ip-check',
           },
         }, key, 'site-1', 'scope-1');
         const fpOut = sanitizeEventForCache({
           eventId: 'e2',
           sessionKey: 's2',
           eventName: 'tool_action',
           urlPath: '/en/browser-fingerprint-test',
           ts: 1700000000000,
           props: {
             page: 'en_browser_fingerprint_test',
             from: 'en_browser_fingerprint_test',
             tool: 'en-browser-fingerprint-test',
             action: 'copy_md',
           },
         }, key, 'site-1', 'scope-1');
         const tkActOut = sanitizeEventForCache({
           eventId: 'e3',
           sessionKey: 's3',
           eventName: 'tool_action',
           urlPath: '/en/tiktok-ip-check',
           ts: 1700000000000,
           props: {
             page: 'en_tiktok_ip_check',
             from: 'en_tiktok_ip_check',
             tool: 'en/tiktok-ip-check',
             action: 'phone_qr_open',
           },
         }, key, 'site-1', 'scope-1');
         console.log(JSON.stringify({ out, fpOut, tkActOut }));`,
      ],
      { encoding: 'utf8' },
    );
    const { out: sanitized, fpOut, tkActOut } = JSON.parse(cacheCheck);
    expect(sanitized.urlPath).toBe('/tiktok-ip-check');
    expect(sanitized.props.page).toBe('tiktok_ip_check');
    expect(sanitized.props.from).toBe('tiktok_ip_check');
    expect(sanitized.props.tool).toBe('tiktok-ip-check');
    expect(fpOut.props.tool).toBe('en-browser-fingerprint-test');
    expect(fpOut.props.from).toBe('en_browser_fingerprint_test');
    expect(fpOut.props.action).toBe('copy_md');
    expect(tkActOut.props.from).toBe('en_tiktok_ip_check');
    expect(tkActOut.props.action).toBe('phone_qr_open');
  });

  it('muse 红鼻子 5 场景 + 禁区、CN 规则分流例外、US-first 路由、AB 防覆写、缓存枚举与合规巡检', () => {
    expect(toolIdToPromoPage('muse')).toBe('muse');

    const MUSE_GUIDE = 'https://ipsteady.com/muse-static-residential-ip?c=ipqc';
    const PRICING = 'https://ipsteady.com/pricing?c=ipqc';
    const STATIC_RES = 'https://ipsteady.com/static-residential?c=ipqc';

    const forbiddenMuseRe =
      /家宽|稳稳\s*IP|所测\s*IP|解锁|不封|保证不封|保活|能用|必过|交付前自动检测|交付前自动核验|不达标自动换|换干净|26\s*国|同级|当前很稳|很干净|一键导出|一键成功|微信\/支付宝\s*2\s*分钟|反复切节点/;
    const forbiddenClientRe =
      /\b(clash|flclash|sing-box|v2ray|v2rayng|xray|shadowrocket|小火箭|surge|loon|quantumult|hysteria|tuic|mihomo|adspower|bitbrowser)\b/i;
    const forbiddenVersionRe = /\bv1\.\d+\b|\bai-v\d+\b/i;
    const emojiRe = /\p{Extended_Pictographic}/u;

    const assertCleanMuseCopy = (texts: string[], label: string) => {
      for (const text of texts) {
        expect(text, label).not.toMatch(forbiddenMuseRe);
        expect(text, label).not.toMatch(forbiddenClientRe);
        expect(text, label).not.toMatch(forbiddenVersionRe);
        expect(text, label).not.toMatch(emojiRe);
        expect(text, label).not.toMatch(/[<>]/);
        expect(text.length, label).toBeLessThanOrEqual(120);
      }
    };

    const makeMuseAssessment = (
      overrides: {
        mode?: 'self' | 'lookup';
        status?: MuseAssessment['status'];
        selection?: MuseAssessment['selection'];
        country?: Partial<MuseAssessment['country']>;
        score?: number | null;
        tier?: MuseAssessment['tier'];
        hard?: MuseCode[];
        codes?: Array<{
          code: MuseCode;
          disposition?: 'counted' | 'note' | 'merged' | 'exempt' | 'unavailable';
        }>;
      } = {},
    ): MuseAssessment => {
      const mode = overrides.mode ?? 'self';
      return {
        mode,
        status: overrides.status ?? 'complete',
        cause: null,
        base: 100 as const,
        subtotal: 90,
        ruleCap: null,
        appliedCap: null,
        limiting: [],
        score: overrides.score === undefined ? 90 : overrides.score,
        tier: overrides.tier === undefined ? (4 as const) : overrides.tier,
        purity: 90,
        hard: overrides.hard ?? [],
        reviews: [],
        missing: [],
        lines: (overrides.codes ?? []).map(({ code, disposition = 'counted' }) => ({
          code,
          group: 'access' as const,
          scope: 'ip' as const,
          severity: 'hard' as const,
          tone: 'bad' as const,
          delta: 0,
          cap: null,
          action: null,
          order: 1,
          sources: ['network' as const],
          observation: {},
          disposition,
          mergedInto: null,
          effectiveDelta: 0,
          effectiveCap: null,
        })),
        facts: [] as unknown as MuseAssessment['facts'],
        steps: [],
        canStop: false,
        selection: overrides.selection ?? (mode === 'self' ? { kind: 'auto' } : { kind: 'open_only' }),
        country: {
          exit: 'US',
          target: 'US',
          exitInOpenSnapshot: true,
          reliable: true,
          comparison: 'open_baseline' as const,
          ...overrides.country,
        },
        ...(mode === 'self'
          ? {
              zone: {
                basis: 'exitZone' as const,
                referenceZone: 'America/Los_Angeles',
                deltaMinutes: 0,
                browserOffset: 480,
                referenceOffset: 480,
                language: 'typical' as const,
              },
            }
          : {}),
      } as unknown as MuseAssessment;
    };

    const makeEgress = (
      endpoints: Partial<EgressReport['endpoints'][number]>[],
      splitRoutingDetected = false,
    ): EgressReport =>
      ({
        ipv4: '198.51.100.10',
        ipv6: null,
        hasIpv6: false,
        chinaIp: '203.0.113.5',
        splitRoutingDetected,
        uniqueIps: ['198.51.100.10'],
        summary: 'ok',
        endpoints: endpoints.map((ep, idx) => ({
          id: `ep-${idx}`,
          label: `ep-${idx}`,
          category: 'global',
          ip: '198.51.100.10',
          country: 'US',
          reachable: true,
          status: 'ok',
          latencyMs: 50,
          source: 'cf',
          ...ep,
        })),
      }) as EgressReport;

    // 1. hasVerifiedOverseasEgress 边界断言
    expect(hasVerifiedOverseasEgress(null)).toBe(false);
    expect(hasVerifiedOverseasEgress(makeEgress([{ category: 'global', reachable: true, status: 'ok', country: 'us' }]))).toBe(true);
    expect(hasVerifiedOverseasEgress(makeEgress([{ category: 'global', reachable: true, status: 'ok', country: 'CN' }]))).toBe(false);
    expect(hasVerifiedOverseasEgress(makeEgress([{ category: 'global', reachable: true, status: 'ok', country: 'XX' }]))).toBe(false);
    expect(hasVerifiedOverseasEgress(makeEgress([{ category: 'global', reachable: true, status: 'ok', country: 'ZZ' }]))).toBe(false);
    expect(hasVerifiedOverseasEgress(makeEgress([{ category: 'global', reachable: true, status: 'ok', country: 'T1' }]))).toBe(false);
    expect(hasVerifiedOverseasEgress(makeEgress([{ category: 'china', reachable: true, status: 'ok', country: 'US' }]))).toBe(false);
    expect(hasVerifiedOverseasEgress(makeEgress([{ category: 'global', reachable: false, status: 'ok', country: 'US' }]))).toBe(false);
    expect(hasVerifiedOverseasEgress(makeEgress([{ category: 'global', reachable: true, status: 'error', country: 'US' }]))).toBe(false);

    const usCleanReport = makeReport({
      ipType: 'residential',
      geo: {
        ...makeReport().geo,
        primary: { ...makeReport().geo.primary, countryCode: 'US', countryName: '美国' },
      },
      score: { ...makeReport().score, value: 94 },
    });
    const cnDcReport = makeReport({
      ipType: 'datacenter',
      flags: { ...makeReport().flags, isDatacenter: true },
      geo: {
        ...makeReport().geo,
        primary: { ...makeReport().geo.primary, countryCode: 'CN', countryName: '中国' },
      },
      score: { ...makeReport().score, value: 65 },
    });
    const ruReport = makeReport({
      ipType: 'residential',
      geo: {
        ...makeReport().geo,
        primary: { ...makeReport().geo.primary, countryCode: 'RU', countryName: '俄罗斯' },
      },
      score: { ...makeReport().score, value: 88 },
    });
    const resPass = { verdict: '真住宅' } as unknown as ResidentialEvaluationResult;

    // 2. 禁区：pending / insufficient / partial / comparison: 'uncertain'（即使有硬伤也严格排除）
    for (const status of ['pending', 'insufficient', 'partial'] as const) {
      const dec = resolveIpsteadyPromoDecision({
        page: 'muse',
        mode: 'self',
        report: usCleanReport,
        museAssessment: makeMuseAssessment({
          status,
          hard: ['abuse'],
          codes: [{ code: 'abuse' }],
        }),
      });
      expect(dec.eligibilityGroup, `status=${status}`).toBe('excluded_or_unknown');
    }
    expect(
      resolveIpsteadyPromoDecision({
        page: 'muse',
        mode: 'self',
        report: usCleanReport,
        museAssessment: makeMuseAssessment({
          country: { exit: 'US', target: 'US', exitInOpenSnapshot: null, comparison: 'uncertain' },
          hard: ['abuse'],
          codes: [{ code: 'abuse' }],
        }),
      }).eligibilityGroup,
    ).toBe('excluded_or_unknown');

    // 禁区：空或哨兵国家码（'' / XX / ZZ / T1 / A1），无论是否有 museAssessment
    for (const badCode of ['', 'XX', 'ZZ', 'T1', 'A1'] as const) {
      const badGeoReport = makeReport({
        ipType: 'datacenter',
        flags: { ...makeReport().flags, isDatacenter: true },
        geo: {
          ...makeReport().geo,
          primary: { ...makeReport().geo.primary, countryCode: badCode, countryName: '未知' },
        },
        score: { ...makeReport().score, value: 65 },
      });
      expect(
        resolveIpsteadyPromoDecision({ page: 'muse', mode: 'self', report: badGeoReport })
          .eligibilityGroup,
        `raw sentinel=${badCode || 'empty'}`,
      ).toBe('excluded_or_unknown');
      expect(
        resolveIpsteadyPromoDecision({
          page: 'muse',
          mode: 'lookup',
          report: badGeoReport,
          museAssessment: makeMuseAssessment({ mode: 'lookup' }),
        }).eligibilityGroup,
        `ms sentinel=${badCode || 'empty'}`,
      ).toBe('excluded_or_unknown');
    }

    // 禁区：self CN 无境外可达证据（即使机房段也隐藏）
    const cnNoOverseas = resolveIpsteadyPromoDecision({
      page: 'muse',
      mode: 'self',
      report: cnDcReport,
      egress: makeEgress([{ category: 'china', country: 'CN' }]),
      museAssessment: makeMuseAssessment({
        country: { exit: 'CN', target: 'CN', exitInOpenSnapshot: false, comparison: 'not_open' },
        codes: [{ code: 'regionUnsupported' }],
      }),
    });
    expect(cnNoOverseas.eligibilityGroup).toBe('excluded_or_unknown');

    // 禁区：无 museAssessment 时的原始报告兜底（self CN 无境外证据 / self RU / lookup CN / lookup RU -> 排除；self CN 有境外证据 -> retest_hopping）
    expect(
      resolveIpsteadyPromoDecision({
        page: 'muse',
        mode: 'self',
        report: cnDcReport,
      }).eligibilityGroup,
    ).toBe('excluded_or_unknown');
    expect(
      resolveIpsteadyPromoDecision({
        page: 'muse',
        mode: 'self',
        report: ruReport,
        hasLiveOverseasEgress: true,
      }).eligibilityGroup,
    ).toBe('excluded_or_unknown');
    expect(
      resolveIpsteadyPromoDecision({
        page: 'muse',
        mode: 'lookup',
        report: cnDcReport,
        hasLiveOverseasEgress: true,
      }).eligibilityGroup,
    ).toBe('excluded_or_unknown');
    expect(
      resolveIpsteadyPromoDecision({
        page: 'muse',
        mode: 'lookup',
        report: ruReport,
      }).eligibilityGroup,
    ).toBe('excluded_or_unknown');
    const rawCnLive = resolveIpsteadyPromoDecision({
      page: 'muse',
      mode: 'self',
      report: cnDcReport,
      egress: makeEgress([{ category: 'global', country: 'US', reachable: true, status: 'ok' }]),
    });
    expect(rawCnLive.eligibilityGroup).toBe('issue');
    expect(rawCnLive.scenarioId).toBe('retest_hopping');
    expect(rawCnLive.trigger).toBe('exit_changed');

    // 禁区：非 CN 不支持地区（RU）在 self 或任何不支持地区在 lookup
    expect(
      resolveIpsteadyPromoDecision({
        page: 'muse',
        mode: 'self',
        report: ruReport,
        hasLiveOverseasEgress: true,
        museAssessment: makeMuseAssessment({
          country: { exit: 'RU', target: 'RU', exitInOpenSnapshot: false, comparison: 'not_open' },
          codes: [{ code: 'regionUnsupported' }],
        }),
      }).eligibilityGroup,
    ).toBe('excluded_or_unknown');
    expect(
      resolveIpsteadyPromoDecision({
        page: 'muse',
        mode: 'lookup',
        report: cnDcReport,
        hasLiveOverseasEgress: true,
        museAssessment: makeMuseAssessment({
          mode: 'lookup',
          country: { exit: 'CN', target: 'CN', exitInOpenSnapshot: false, comparison: 'not_open' },
          codes: [{ code: 'regionUnsupported' }],
        }),
      }).eligibilityGroup,
    ).toBe('excluded_or_unknown');

    // 3. 唯一例外：CN 规则分流（主出口 CN + 境外全球通道可达）-> retest_hopping / muse_guide
    const cnSplitCtx = {
      page: 'muse' as const,
      mode: 'self' as const,
      report: cnDcReport,
      egress: makeEgress([{ category: 'global', country: 'JP', reachable: true, status: 'ok' }]),
      museAssessment: makeMuseAssessment({
        country: { exit: 'CN', target: 'CN', exitInOpenSnapshot: false, comparison: 'not_open' },
        codes: [{ code: 'regionUnsupported' }],
      }),
    };
    const cnSplitDec = resolveIpsteadyPromoDecision(cnSplitCtx);
    const cnSplitCopy = resolveMuseRedNoseCopy(cnSplitDec, cnSplitCtx);
    expect(cnSplitDec.eligibilityGroup).toBe('issue');
    expect(cnSplitDec.scenarioId).toBe('retest_hopping');
    expect(cnSplitDec.trigger).toBe('exit_changed');
    expect(cnSplitDec.href).toBe(MUSE_GUIDE);
    expect(cnSplitCopy.href).toBe(MUSE_GUIDE);
    expect(cnSplitCopy.headline).toBe('分流未统一？给 Muse 固定美区独享出口');
    expect(cnSplitCopy.cta).toBe('看一键分流方案');
    assertCleanMuseCopy(
      [cnSplitDec.headline, cnSplitDec.body, cnSplitDec.compactBody, cnSplitDec.cta, cnSplitCopy.headline, cnSplitCopy.cta, ...cnSplitCopy.features],
      'cnSplit',
    );

    // 健康的国内外分流（US 主出口 + splitRoutingDetected=true）绝不能被误判为问题场景
    const healthySplitDec = resolveIpsteadyPromoDecision({
      page: 'muse',
      mode: 'self',
      report: usCleanReport,
      residentialResult: resPass,
      egress: makeEgress([{ category: 'global', country: 'US', reachable: true, status: 'ok' }], true),
      museAssessment: makeMuseAssessment({ codes: [{ code: 'accessOk', disposition: 'note' }] }),
    });
    expect(healthySplitDec.eligibilityGroup).toBe('clean_eligible');
    expect(healthySplitDec.scenarioId).toBe('res_pass_price');

    // 4. 5 场景严格互斥优先级 + US-first 路由 + 默认文案也走 MUSE_GUIDE
    const issueCases: Array<{
      label: string;
      mode?: 'self' | 'lookup';
      report?: IpReport;
      res?: ResidentialEvaluationResult | null;
      ms: MuseAssessment;
      scenario: ReturnType<typeof resolveIpsteadyScenario>;
      trigger: ReturnType<typeof resolveIpsteadyPromoDecision>['trigger'];
      href: string;
      headline: string;
    }> = [
      {
        label: 'blacklist_self',
        ms: makeMuseAssessment({ codes: [{ code: 'abuse' }, { code: 'sublet' }, { code: 'cloud' }] }),
        scenario: 'blacklist_hit',
        trigger: 'blacklist_confirmed',
        href: MUSE_GUIDE,
        headline: '命中公开名单？换一人独享美区出口',
      },
      {
        label: 'blacklist_lookup',
        mode: 'lookup',
        ms: makeMuseAssessment({ mode: 'lookup', codes: [{ code: 'drop' }] }),
        scenario: 'blacklist_hit',
        trigger: 'blacklist_confirmed',
        href: MUSE_GUIDE,
        headline: '所查 IP 命中名单？看美区独享出口',
      },
      {
        label: 'sublet',
        ms: makeMuseAssessment({ codes: [{ code: 'sublet' }, { code: 'cloud' }] }),
        scenario: 'res_fail',
        trigger: 'res_sublease',
        href: MUSE_GUIDE,
        headline: '怕买到外租段？看美区三档线路对比',
      },
      {
        label: 'vps_self',
        ms: makeMuseAssessment({
          codes: [
            { code: 'vpnExit' },
            { code: 'sublet', disposition: 'merged' },
          ],
        }),
        scenario: 'vps_clean',
        trigger: 'datacenter',
        href: MUSE_GUIDE,
        headline: '给 Muse 固定一条美区独享静态住宅出口',
      },
      {
        label: 'vps_lookup',
        mode: 'lookup',
        ms: makeMuseAssessment({ mode: 'lookup', codes: [{ code: 'cloud' }] }),
        scenario: 'vps_clean',
        trigger: 'datacenter',
        href: MUSE_GUIDE,
        headline: '机房段？换一人独享美区静态住宅 IP',
      },
      {
        label: 'res_not_res',
        res: { verdict: '不是住宅' } as unknown as ResidentialEvaluationResult,
        ms: makeMuseAssessment({ codes: [{ code: 'gateFail' }] }),
        scenario: 'res_fail',
        trigger: 'res_not_res',
        href: MUSE_GUIDE,
        headline: '非住宅段？看美区三档线路对比',
      },
      {
        label: 'res_unconfirmed',
        res: { verdict: '无法确认' } as unknown as ResidentialEvaluationResult,
        ms: makeMuseAssessment({}),
        scenario: 'res_fail',
        trigger: 'res_unconfirmed',
        href: MUSE_GUIDE,
        headline: '住宅待确认？看美区三档线路对比',
      },
      {
        label: 'heavy_neighbors',
        ms: makeMuseAssessment({ codes: [{ code: 'heavy' }] }),
        scenario: 'general_risk',
        trigger: 'risk_score',
        href: MUSE_GUIDE,
        headline: '怕同段受牵连？换一人独享美区出口',
      },
      {
        label: 'geo_split',
        ms: makeMuseAssessment({ codes: [{ code: 'geoSplit' }] }),
        scenario: 'broadcast_geo',
        trigger: 'geo_country',
        href: MUSE_GUIDE,
        headline: '多库地区有分歧？换美区原生静态住宅 IP',
      },
      {
        label: 'broadcast',
        ms: makeMuseAssessment({ codes: [{ code: 'broadcast' }] }),
        scenario: 'broadcast_geo',
        trigger: 'broadcast_native_page',
        href: MUSE_GUIDE,
        headline: '广播跨国段？换美区原生静态住宅 IP',
      },
      {
        label: 'target_diff_us',
        ms: makeMuseAssessment({
          selection: { kind: 'manual', country: 'US' },
          country: { exit: 'JP', target: 'US', exitInOpenSnapshot: true, comparison: 'target_diff' },
          codes: [{ code: 'targetDiff' }],
        }),
        scenario: 'broadcast_geo',
        trigger: 'geo_country',
        href: MUSE_GUIDE,
        headline: '需要匹配美区的固定独享出口？',
      },
      {
        label: 'target_diff_non_us_jp',
        ms: makeMuseAssessment({
          selection: { kind: 'manual', country: 'JP' },
          country: { exit: 'US', target: 'JP', exitInOpenSnapshot: true, comparison: 'target_diff' },
          codes: [{ code: 'targetDiff' }],
        }),
        scenario: 'broadcast_geo',
        trigger: 'geo_country',
        href: PRICING,
        headline: '需要匹配所选地区的固定出口？',
      },
    ];

    for (const tc of issueCases) {
      const ctx = {
        page: 'muse' as const,
        mode: tc.mode ?? 'self',
        report: tc.report ?? usCleanReport,
        residentialResult: tc.res ?? null,
        museAssessment: tc.ms,
      };
      const dec = resolveIpsteadyPromoDecision(ctx);
      const copy = resolveMuseRedNoseCopy(dec, ctx);
      expect(dec.eligibilityGroup, tc.label).toBe('issue');
      expect(dec.scenarioId, tc.label).toBe(tc.scenario);
      expect(dec.trigger, tc.label).toBe(tc.trigger);
      expect(dec.href, `${tc.label} default href`).toBe(tc.href);
      expect(copy.href, `${tc.label} redNose href`).toBe(tc.href);
      expect(copy.headline, tc.label).toBe(tc.headline);
      assertCleanMuseCopy(
        [
          dec.headline,
          dec.body,
          dec.compactBody,
          dec.cta,
          dec.compactCta,
          copy.headline,
          copy.cta,
          ...copy.features,
        ],
        tc.label,
      );
    }

    // 5. 过关态（price -> /pricing, dedicated -> /static-residential）
    const passCtx = {
      page: 'muse' as const,
      mode: 'self' as const,
      report: usCleanReport,
      residentialResult: resPass,
      museAssessment: makeMuseAssessment({ codes: [{ code: 'accessOk', disposition: 'note' }] }),
    };
    const passPriceDec = resolveIpsteadyPromoDecision(passCtx, { cleanAngle: 'price' });
    const passPriceCopy = resolveMuseRedNoseCopy(passPriceDec, passCtx);
    expect(passPriceCopy.href).toBe(PRICING);
    expect(passPriceCopy.headline).toBe('当前 IP 不用换 · 主力 AI 备线比个价');
    expect(passPriceCopy.features).toEqual(['Muse 与常用 AI 可共用', '10M 不限流量']);
    expect(passPriceCopy.cta).toBe('看月租报价');
    assertCleanMuseCopy([passPriceCopy.headline, passPriceCopy.cta, ...passPriceCopy.features], 'passPrice');

    const passDedDec = resolveIpsteadyPromoDecision(passCtx, { cleanAngle: 'dedicated' });
    const passDedCopy = resolveMuseRedNoseCopy(passDedDec, passCtx);
    expect(passDedCopy.href).toBe(STATIC_RES);
    expect(passDedCopy.headline).toBe('当前 IP 不用换 · 主力 AI 了解独享备线');
    expect(passDedCopy.cta).toBe('查看独享方案');

    // 6. 组件渲染 + 禁区隐藏 + AB 防覆写 + forceStatic 回退
    setActiveRuntimeConfig(
      buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: false }),
    );
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      presentationMode: 'baseline',
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: V4_PRICE_BASELINE_PROMO_PARAMS,
    });

    const excludedHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'muse',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cnDcReport,
        museAssessment: makeMuseAssessment({
          country: { exit: 'CN', target: 'CN', exitInOpenSnapshot: false, comparison: 'not_open' },
          codes: [{ code: 'regionUnsupported' }],
        }),
      }),
    );
    expect(excludedHtml).toBe('');

    const splitHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'muse',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: cnDcReport,
        egress: cnSplitCtx.egress,
        museAssessment: cnSplitCtx.museAssessment,
      }),
    );
    expect(splitHtml).toContain('data-promo-scenario="retest_hopping"');
    expect(splitHtml).toContain('data-promo-layout="offer_receipt"');
    expect(splitHtml).toContain('data-promo-cta-style="solid_accent"');
    expect(splitHtml).toContain('分流未统一？给 Muse 固定美区独享出口');
    const splitHref = /href="([^"]+)"/.exec(splitHtml)?.[1].replaceAll('&amp;', '&') ?? '';
    expect(splitHref).toBe(
      `${MUSE_GUIDE}&utm_source=ipqc&utm_medium=referral&utm_campaign=promo_v4_price&utm_content=card_v4`,
    );
    expect(splitHref).not.toContain('198.51.100.10');
    expect(splitHref).not.toContain('retest_hopping');
    expect(splitHref).not.toContain('CN');
    expect(splitHref).not.toContain('65');

    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue({
      ready: true,
      failed: false,
      presentationMode: 'baseline',
      enrolled: false,
      isVariant: false,
      arm: 'off',
      experimentKey: null,
      params: { ...V4_PRICE_BASELINE_PROMO_PARAMS, copyMode: 'static' },
    });
    const staticHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'muse',
        placement: 'after_result',
        ready: true,
        mode: 'self',
        report: usCleanReport,
        museAssessment: makeMuseAssessment({ codes: [{ code: 'cloud' }] }),
      }),
    );
    expect(staticHtml).toContain('data-promo-layout="legacy"');
    expect(staticHtml).not.toContain('给 Muse 固定一条美区独享静态住宅出口');

    // 7. scripts/lib/ab/cache.mjs 保留 muse 与 muse_guide
    const museCacheOut = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { sanitizeEventForCache } from './scripts/lib/ab/cache.mjs';
           const key = '0123456789abcdef'.repeat(4);
           console.log(JSON.stringify(sanitizeEventForCache({
             eventId: 'm1',
             sessionKey: 's1',
             eventName: 'promo_click',
             urlPath: '/muse',
             ts: 1700000000000,
             props: {
               page: 'muse',
               from: 'muse',
               tool: 'muse',
               destination: 'muse_guide',
             },
           }, key, 'site-1', 'scope-1')));`,
        ],
        { encoding: 'utf8' },
      ),
    );
    expect(museCacheOut.urlPath).toBe('/muse');
    expect(museCacheOut.props.page).toBe('muse');
    expect(museCacheOut.props.from).toBe('muse');
    expect(museCacheOut.props.tool).toBe('muse');
    expect(museCacheOut.props.destination).toBe('muse_guide');
  });
});
