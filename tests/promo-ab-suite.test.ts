import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PurityHome, type PurityHomeProps } from '@/components/purity/PurityHome';
import {
  buildPromoClickEventData,
  IpsteadyPromo,
  resetIpsteadyPromoViewDedupForTests,
} from '@/components/ui/IpsteadyPromo';
import { resetEntryTrialStateForTests, setActiveRuntimeConfig } from '@/lib/analytics/entry-trial';
import {
  ensurePromoAbEnrolled,
  isPromoAbTargetInScope,
  readPromoAbCohort,
  recordPromoAbOutcome,
  resolvePromoAbPresentation,
} from '@/lib/analytics/promo-ab-cohort';
import { resetPromoAbRuntimeForTests } from '@/lib/analytics/promo-ab-runtime';
import * as useEntryTrialMod from '@/lib/analytics/use-entry-trial';
import * as usePromoAbMod from '@/lib/analytics/use-promo-ab';
import {
  BIG_SWING_VARIANT_ARM_SPEC,
  buildPromoBigSwingConfig,
  buildPromoCtaUiConfig,
  buildPromoHomeSlotConfig,
  buildPromoOfferAiConfig,
  buildPromoOfferNonAiConfig,
  DEFAULT_PROMO_AB_ARM_SPEC,
  HOME_SLOT_VARIANT_ARM_SPEC,
  OFFER_AI_VARIANT_ARM_SPEC,
  OFFER_NON_AI_VARIANT_ARM_SPEC,
  parseLocalPromoAbPreview,
  promoAbV3ConfigSchema,
} from '@/lib/experiments/promo-ab-schema';
import {
  buildDefaultRuntimeConfig,
  buildV4PriceBaselineConfig,
  V4_PRICE_BASELINE_PROMO_PARAMS,
} from '@/lib/experiments/schema';
import type { StorageLike } from '@/lib/probes/history';
import {
  applyBigSwingPromoVariant,
  applyHomeSlotMinimalVariant,
  applyOfferAiVariant,
  applyOfferNonAiVariant,
  isAllowedIpsteadyHref,
  resolveIpsteadyPromoDecision,
  type IpsteadyPromoDecision,
  type IpsteadyPromoPage,
  type IpsteadyScenarioId,
  type IpsteadyPromoTrigger,
} from '@/lib/promo/ipsteady-scenarios';
import {
  makeReport as makePurityReport,
  makeSplitState as makePuritySplitState,
} from '@/lib/purity/__tests__/fixtures';
import type { FullScanState, IpReport } from '@/types/ipqc';

const BANNED_TERMS = [
  '交付前自动检测',
  '不达标自动换',
  '不达标包换',
  '26 国',
  '26国',
  '老客 95 折',
  '老客95折',
  '保活',
  '防封',
  '解禁',
  '无理由退款',
  '本渠道注册新客',
  '需自备境外网络',
  '以结算为准',
  'Clash',
  'Shadowrocket',
  'Surge',
  'v2ray',
  'Sing-box',
  'Quantumult',
];

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeReport(score = 68, overrides: Record<string, unknown> = {}): IpReport {
  return {
    ip: '198.51.100.10',
    ipVersion: 4,
    isPrivate: false,
    queriedAt: '2027-01-05T02:00:00.000Z',
    ipType: 'residential',
    ipTypeConfidence: 'high',
    ipTypeLabel: '住宅 IP',
    geo: {
      primary: { countryCode: 'US', countryName: '美国', region: 'CA', city: 'LA' },
      sources: [],
      consistent: true,
      discrepancies: [],
    },
    asn: { asn: 7922, org: 'Comcast', type: 'isp' },
    dnsbl: { checked: 8, listed: 0, listings: [], status: 'clean' },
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
      value: score,
      grade: score >= 80 ? 'A' : 'B',
      label: score >= 80 ? '纯净' : '中性',
      tone: 'tier4',
      summary: 'ok',
      breakdown: [],
    },
    dataFreshness: { degraded: false, sources: [] },
    ...overrides,
  } as unknown as IpReport;
}

function makeFullScanState(report: IpReport, suggestions: FullScanState['suggestions'] = []): FullScanState {
  return {
    phase: 'complete',
    startedAt: 1700000000000,
    completedAt: 1700000002000,
    error: null,
    ip: report.ip,
    report,
    suggestions,
    dnsLeak: { status: 'done', data: { servers: [], leaked: false } },
    webrtc: { status: 'done', data: { localIps: [], publicIps: [], leaked: false } },
    ipv6: { status: 'done', data: { hasIpv6: false, ip: null } },
    egress: { status: 'done', data: null },
  } as unknown as FullScanState;
}

function makeBaselineDecision(): useEntryTrialMod.ExperimentDecision {
  return {
    ready: true,
    failed: false,
    presentationMode: 'baseline',
    enrolled: false,
    isVariant: false,
    arm: 'off',
    experimentKey: null,
    params: V4_PRICE_BASELINE_PROMO_PARAMS,
  };
}

function makePurityHomeProps(
  report: IpReport,
  overrides: Partial<PurityHomeProps> = {},
): PurityHomeProps {
  return {
    state: makeFullScanState(report),
    report,
    mounted: true,
    isLookup: false,
    isScanning: false,
    isStageError: false,
    displayIpRaw: report.ip,
    displayIpText: report.ip,
    geoSummary: '美国 · CA',
    maskIp: false,
    copiedIp: false,
    status: { text: '检测完成', tone: 'ok' },
    onCopyIp: () => {},
    onToggleMask: () => {},
    onRetest: () => {},
    onBackToSelf: () => {},
    onLookupIp: () => {},
    onOpenSearch: () => {},
    searchSlot: null,
    aiLinksSlot: createElement('nav', { 'data-testid': 'ai-links' }, '专项链接'),
    exportSlot: null,
    detailsSlot: null,
    detailsOpen: false,
    onToggleDetails: () => {},
    onWhy: () => {},
    promoEligible: true,
    scanRoundKey: 'round-1',
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  resetEntryTrialStateForTests();
  resetPromoAbRuntimeForTests();
  resetIpsteadyPromoViewDedupForTests();
});

describe('promo-ab-v3 四实验统一 6 字段 Schema、CLI 与开发预览解析', () => {
  it('全部 5 个实验 AA/AB 严格精确匹配，拒收混搭、同错与借用 scannable_terms', () => {
    const builders = [
      buildPromoCtaUiConfig,
      buildPromoBigSwingConfig,
      buildPromoHomeSlotConfig,
      buildPromoOfferAiConfig,
      buildPromoOfferNonAiConfig,
    ];
    for (const build of builders) {
      const aa = build({
        mode: 'aa',
        runId: 'r001',
        recruitStartDay: '2026-12-30',
        recruitEndDay: '2027-01-01',
      });
      const ab = build({
        mode: 'ab',
        runId: 'r002',
        recruitStartDay: '2026-12-30',
        recruitEndDay: '2027-01-12',
      });
      expect(promoAbV3ConfigSchema.safeParse(aa).success).toBe(true);
      expect(promoAbV3ConfigSchema.safeParse(ab).success).toBe(true);

      // AA 两臂必须全部基线
      const badAa = structuredClone(aa);
      badAa.active!.variant.homeSlotMode = 'after_todos_minimal';
      expect(promoAbV3ConfigSchema.safeParse(badAa).success).toBe(false);

      // AB control 不得夹带实验位
      const badControl = structuredClone(ab);
      badControl.active!.control.aiOfferMode = 'ai_selection';
      expect(promoAbV3ConfigSchema.safeParse(badControl).success).toBe(false);

      // AB variant 不得混搭到其他实验
      const badVariant = structuredClone(ab);
      if (badVariant.active!.experimentId === 'promo_home_slot') {
        badVariant.active!.variant.copyLayout = 'scannable_terms';
      } else {
        badVariant.active!.variant.homeSlotMode = 'after_todos_minimal';
      }
      expect(promoAbV3ConfigSchema.safeParse(badVariant).success).toBe(false);
    }

    // 禁止同错：enabled=true, ab 两臂相同
    const sameErr = buildPromoOfferAiConfig({
      mode: 'ab',
      runId: 'r003',
      recruitStartDay: '2026-12-30',
      recruitEndDay: '2027-01-12',
    });
    sameErr.active!.variant = { ...DEFAULT_PROMO_AB_ARM_SPEC };
    expect(promoAbV3ConfigSchema.safeParse(sameErr).success).toBe(false);
  });

  it('scripts/promo-ab-config.mjs 输出全部 5 个实验配置并通过 Schema 校验', () => {
    const scriptPath = path.resolve(process.cwd(), 'scripts/promo-ab-config.mjs');
    const exps = [
      'promo_cta_ui',
      'promo_big_swing',
      'promo_home_slot',
      'promo_offer_ai',
      'promo_offer_non_ai',
    ];
    for (const exp of exps) {
      const stdout = execFileSync(
        process.execPath,
        [
          scriptPath,
          '--build-ab',
          '--exp',
          exp,
          '--run-id',
          'r007',
          '--start',
          '2026-12-30',
          '--end',
          '2027-01-12',
        ],
        { encoding: 'utf8' },
      );
      const parsed = promoAbV3ConfigSchema.safeParse(JSON.parse(stdout));
      expect(parsed.success, `exp=${exp} stdout=${stdout}`).toBe(true);
    }
  });

  it('parseLocalPromoAbPreview 支持全部 10 个令牌，拒绝非法/重复参数', () => {
    expect(parseLocalPromoAbPreview('?preview_promo_ab=control')?.armSpec).toEqual(
      DEFAULT_PROMO_AB_ARM_SPEC,
    );
    expect(parseLocalPromoAbPreview('?preview_promo_ab=big_swing_a')?.experimentId).toBe(
      'promo_big_swing',
    );
    expect(parseLocalPromoAbPreview('?preview_promo_ab=variant')?.armSpec).toEqual(
      BIG_SWING_VARIANT_ARM_SPEC,
    );
    expect(parseLocalPromoAbPreview('?preview_promo_ab=big_swing_b')?.armSpec).toEqual(
      BIG_SWING_VARIANT_ARM_SPEC,
    );
    expect(parseLocalPromoAbPreview('?preview_promo_ab=home_slot_a')?.arm).toBe('control');
    expect(parseLocalPromoAbPreview('?preview_promo_ab=home_slot_b')?.armSpec).toEqual(
      HOME_SLOT_VARIANT_ARM_SPEC,
    );
    expect(parseLocalPromoAbPreview('?preview_promo_ab=offer_ai_a')?.arm).toBe('control');
    expect(parseLocalPromoAbPreview('?preview_promo_ab=offer_ai_b')?.armSpec).toEqual(
      OFFER_AI_VARIANT_ARM_SPEC,
    );
    expect(parseLocalPromoAbPreview('?preview_promo_ab=offer_non_ai_a')?.arm).toBe('control');
    expect(parseLocalPromoAbPreview('?preview_promo_ab=offer_non_ai_b')?.armSpec).toEqual(
      OFFER_NON_AI_VARIANT_ARM_SPEC,
    );
    expect(parseLocalPromoAbPreview('?preview_promo_ab=unknown')).toBeNull();
    expect(parseLocalPromoAbPreview('?preview_promo_ab=offer_ai_a&preview_promo_ab=offer_ai_b')).toBeNull();
    expect(parseLocalPromoAbPreview('')).toBeNull();
  });
});

describe('范围门控（A/B 同口径 5 处拦截）与零泄露 UTM', () => {
  it('promo_home_slot 仅首页、promo_offer_ai 仅 AI 三页自查、promo_offer_non_ai 严排除 AI 三页含 clean_price', async () => {
    expect(
      isPromoAbTargetInScope('promo_home_slot', { page: 'home', placement: 'after_card', mode: 'self', eligibilityGroup: 'issue' }),
    ).toBe(true);
    expect(
      isPromoAbTargetInScope('promo_home_slot', { page: 'home', placement: 'after_todos', mode: 'lookup', eligibilityGroup: 'clean_eligible' }),
    ).toBe(true);
    expect(
      isPromoAbTargetInScope('promo_home_slot', { page: 'claude', placement: 'after_availability', mode: 'self', eligibilityGroup: 'issue' }),
    ).toBe(false);

    for (const p of ['claude', 'chatgpt', 'gemini'] as const) {
      expect(
        isPromoAbTargetInScope('promo_offer_ai', { page: p, placement: 'after_availability', mode: 'self', eligibilityGroup: 'issue' }),
      ).toBe(true);
      expect(
        isPromoAbTargetInScope('promo_offer_ai', { page: p, placement: 'after_env', mode: 'self', eligibilityGroup: 'clean_eligible' }),
      ).toBe(true);
      expect(
        isPromoAbTargetInScope('promo_offer_ai', { page: p, placement: 'after_availability', mode: 'lookup', eligibilityGroup: 'issue' }),
      ).toBe(false);
      expect(
        isPromoAbTargetInScope('promo_offer_non_ai', { page: p, mode: 'self', eligibilityGroup: 'clean_eligible', scenarioId: 'clean_price' }),
      ).toBe(false);
    }

    expect(
      isPromoAbTargetInScope('promo_offer_non_ai', { page: 'residential_ip_check', mode: 'lookup', eligibilityGroup: 'issue' }),
    ).toBe(true);
    expect(
      isPromoAbTargetInScope('promo_offer_non_ai', { page: 'home', mode: 'self', eligibilityGroup: 'clean_eligible' }),
    ).toBe(true);
    expect(
      isPromoAbTargetInScope('promo_offer_non_ai', { page: 'ip_outbound_test', mode: 'self', eligibilityGroup: 'issue' }),
    ).toBe(true);
    expect(
      isPromoAbTargetInScope('promo_offer_non_ai', { page: 'home', mode: 'self', eligibilityGroup: 'excluded_or_unknown' }),
    ).toBe(false);

    // tiktok_ip_check 与 muse 使用独立红鼻子卡片与专属落地页分流，排除全部 5 个通用 promo-ab-v3 实验
    for (const page of ['tiktok_ip_check', 'muse'] as const) {
      for (const expId of [
        'promo_home_slot',
        'promo_offer_ai',
        'promo_offer_non_ai',
        'promo_big_swing',
        'promo_cta_ui',
      ] as const) {
        for (const eligibilityGroup of ['issue', 'clean_eligible'] as const) {
          for (const mode of ['self', 'lookup'] as const) {
            expect(
              isPromoAbTargetInScope(expId, {
                page,
                placement: 'after_result',
                mode,
                eligibilityGroup,
              }),
              `${page}/${expId}/${eligibilityGroup}/${mode}`,
            ).toBe(false);
          }
        }
      }
    }

    // 越界页面调用 ensurePromoAbEnrolled / resolvePromoAbPresentation / recordPromoAbOutcome 全部静默拦截
    const cfg = buildPromoOfferAiConfig({
      mode: 'ab',
      runId: 'r003',
      recruitStartDay: '2027-01-05',
      recruitEndDay: '2027-01-19',
    });
    const now = Date.UTC(2027, 0, 5, 2, 0, 0);
    const storage = makeMemoryStorage();
    const sender = vi.fn(async () => ({ confirmed: true }));

    const blockedHome = await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'desktop',
      storage,
      sender,
      optedOut: false,
      scope: { page: 'home', placement: 'after_card', mode: 'self', eligibilityGroup: 'issue' },
      nowFn: () => now,
      randomFn: () => 0.9,
    });
    expect(blockedHome.enrolled).toBe(false);
    expect(readPromoAbCohort(storage)).toBeNull();
    expect(sender).not.toHaveBeenCalled();

    // 进入正确 AI 页后才正常入组
    const enrolledAi = await ensurePromoAbEnrolled({
      config: cfg,
      viewport: 'desktop',
      storage,
      sender,
      optedOut: false,
      scope: { page: 'claude', placement: 'after_availability', mode: 'self', eligibilityGroup: 'issue' },
      nowFn: () => now,
      randomFn: () => 0.9,
    });
    expect(enrolledAi.enrolled).toBe(true);

    // 切回首页后同步恢复返回 inactive，且 outcome 不入库
    expect(
      resolvePromoAbPresentation({
        config: cfg,
        storage,
        optedOut: false,
        nowMs: now + 1000,
        scope: { page: 'home', placement: 'after_card', mode: 'self', eligibilityGroup: 'issue' },
      }).active,
    ).toBe(false);
    await recordPromoAbOutcome({
      config: cfg,
      kind: 'first_any_click',
      storage,
      sender,
      optedOut: false,
      scope: { page: 'home', placement: 'after_card', mode: 'self', eligibilityGroup: 'issue' },
      nowFn: () => now + 1000,
    });
    expect(Object.keys(readPromoAbCohort(storage)!.outcomes)).toHaveLength(0);
  });

  it('promo_click 事件严格保持 10 个自有键，不新增键', () => {
    const data = buildPromoClickEventData({
      page: 'residential_ip_check',
      placement: 'after_result',
      effectiveStyle: 'card',
      scenarioId: 'res_fail',
      mode: 'lookup',
      trigger: 'res_sublease',
      creative: 'v4',
      destination: 'quality_delivery_checks',
      viewDedupKey: 'k1',
    });
    expect(Object.keys(data)).toHaveLength(10);
  });
});

describe('实验 2 promo_home_slot：统一 compact、单 aside 与极简 B 卡', () => {
  it('PurityHome 在 home_slot_a 挂 after_card 原版、在 home_slot_b 挂 after_todos 极简卡，且严格只有一个 <aside>', () => {
    setActiveRuntimeConfig(
      buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: false }),
    );
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue(makeBaselineDecision());
    const report = makePurityReport();

    const renderWithArm = (
      arm: 'control' | 'variant',
      isLookup = false,
      todos: FullScanState['suggestions'] = [],
    ) => {
      const spyPromoAb = vi.spyOn(usePromoAbMod, 'usePromoAb').mockReturnValue({
        active: true,
        enrolled: true,
        settled: true,
        experimentId: 'promo_home_slot',
        mode: 'ab',
        arm,
        expKey: 'promo_home_slot_ab_r002',
        ctaEmphasis: 'default',
        armSpec: arm === 'variant' ? HOME_SLOT_VARIANT_ARM_SPEC : DEFAULT_PROMO_AB_ARM_SPEC,
        utmRunId: 'pab_r002',
        utmArm: arm,
        onFirstView: () => {},
        onPromoClick: () => {},
      });
      const baseState = makePuritySplitState(report);
      const state: FullScanState = {
        ...baseState,
        mode: isLookup ? 'lookup' : 'self',
        suggestions: todos,
      };
      const html = renderToStaticMarkup(
        createElement(
          PurityHome,
          makePurityHomeProps(report, {
            isLookup,
            state,
          }),
        ),
      );
      // 父层与子层：子层传 disabled=true（由父层接管），避免双订阅/双入组
      const disabledCalls = spyPromoAb.mock.calls.filter((args) => args[0].disabled === true);
      expect(disabledCalls.length).toBe(1);
      spyPromoAb.mockRestore();
      return html;
    };

    const todoItem: FullScanState['suggestions'] = [
      {
        id: 't1',
        priority: 1,
        category: 'ip',
        severity: 'high',
        title: '机房段',
        detail: '识别为机房段',
        action: '检查出口',
      },
    ];

    for (const [isLookup, todos] of [
      [false, []],
      [false, todoItem],
      [true, []],
      [true, todoItem],
    ] as const) {
      const htmlA = renderWithArm('control', isLookup, [...todos]);
      const htmlB = renderWithArm('variant', isLookup, [...todos]);
      expect(htmlA.match(/<aside\b/g)).toHaveLength(1);
      expect(htmlB.match(/<aside\b/g)).toHaveLength(1);
      expect(htmlA).toContain('data-promo-placement="after_card"');
      expect(htmlA).toContain('data-promo-layout="legacy"');
      expect(htmlB).toContain('data-promo-placement="after_todos"');
      expect(htmlB).toContain('data-promo-layout="home_slot_minimal"');
      expect(htmlB).toContain('原生静态住宅 IP');
      expect(htmlB).toContain('一人独享');
      expect(htmlB).toContain('不限流量');
      expect(htmlB.replace(/<[^>]+>/g, '')).toContain('美区 $3.90/月起');
      expect(htmlB.match(/\$[\d.]+/g)).toEqual(['$3.90']);
      expect(htmlB.indexOf('data-promo-placement="after_todos"')).toBeLessThan(
        htmlB.indexOf('data-testid="ai-links"'),
      );
      if (!isLookup) {
        expect(htmlB.indexOf('出口一览')).toBeLessThan(
          htmlB.indexOf('data-promo-placement="after_todos"'),
        );
      }
      if (todos.length > 0) {
        expect(htmlB.indexOf('需要处理')).toBeLessThan(
          htmlB.indexOf('data-promo-placement="after_todos"'),
        );
      }
      for (const term of BANNED_TERMS) {
        expect(htmlB).not.toContain(term);
      }
    }

    // 源码契约：两处挂载共享 sharedPromoProps（统一 compact: true），且 L1 护栏不拓宽到 after_todos
    const puritySrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/purity/PurityHome.tsx'),
      'utf8',
    );
    expect(puritySrc).toContain('compact: true');
    expect(puritySrc).toContain('<IpsteadyPromo {...sharedPromoProps} placement="after_card" />');
    expect(puritySrc).toContain('<IpsteadyPromo {...sharedPromoProps} placement="after_todos" />');
    expect(puritySrc).toContain('roundLockRef');
    const promoSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ui/IpsteadyPromo.tsx'),
      'utf8',
    );
    expect(promoSrc).toContain(
      "params.page === 'home' && params.mode === 'self' && params.placement === 'after_card'",
    );

    // pricing 目标时文案为「选地区看报价」
    const cleanDecision = resolveIpsteadyPromoDecision({
      page: 'home',
      mode: 'self',
      report: makeReport(92),
    });
    const pricingCopy = applyHomeSlotMinimalVariant(cleanDecision, '$4.20/月起');
    expect(pricingCopy.cta).toBe('选地区看报价');
    expect(pricingCopy.monthlyPrice).toBe('$4.20');
    expect(applyHomeSlotMinimalVariant(cleanDecision, 'bad-price').monthlyPrice).toBe('$3.90');
  });
});

describe('实验 3 promo_offer_ai：12 格文案矩阵与反色渲染', () => {
  it('覆盖 Claude/ChatGPT/Gemini × 4 状态，统一 /use-cases/ai?c=ipqc，零禁词/客户端名', () => {
    const platforms: Array<{ page: 'claude' | 'chatgpt' | 'gemini'; label: string }> = [
      { page: 'claude', label: 'Claude' },
      { page: 'chatgpt', label: 'ChatGPT' },
      { page: 'gemini', label: 'Gemini' },
    ];
    const cases: Array<{
      scenarioId: IpsteadyScenarioId;
      trigger: IpsteadyPromoTrigger;
      expected: (name: string) => string;
    }> = [
      { scenarioId: 'ai_risk', trigger: 'ai_network', expected: (n) => `给 ${n} 配固定出口` },
      { scenarioId: 'ai_risk', trigger: 'ai_other', expected: (n) => `${n} 用哪种线路？` },
      { scenarioId: 'general_risk', trigger: 'risk_score', expected: (n) => `${n} 换线前先比较` },
      { scenarioId: 'clean_price', trigger: 'clean_default', expected: (n) => `给 ${n} 备条线路` },
    ];

    for (const { page, label } of platforms) {
      for (const c of cases) {
        const ctx = { page, mode: 'self' as const, report: makeReport(70) };
        const decision: IpsteadyPromoDecision = {
          ...resolveIpsteadyPromoDecision(ctx),
          scenarioId: c.scenarioId,
          trigger: c.trigger,
        };
        const out = applyOfferAiVariant(decision, ctx, '$4.80/月起');
        expect(out.headline).toBe(c.expected(label));
        expect(out.headline.length).toBeLessThanOrEqual(16);
        expect(out.monthlyPrice).toBe('$4.80');
        expect(out.features).toEqual(['美区静态住宅 IP', '一人独享']);
        expect(out.cta).toBe('看线路选型表');
        expect(out.href).toBe('https://ipsteady.com/use-cases/ai?c=ipqc');
        expect(out.destination).toBe('use_cases_ai');
        const text = [out.headline, ...out.features, out.cta].join(' ');
        expect(text).not.toContain('$');
        for (const term of BANNED_TERMS) {
          expect(text).not.toContain(term);
        }
      }
    }

    // 渲染断言：单价唯一、推广显式、唯一外链、无房图、无 PII UTM
    setActiveRuntimeConfig(
      buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: false }),
    );
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue(makeBaselineDecision());
    vi.spyOn(usePromoAbMod, 'usePromoAb').mockReturnValue({
      active: true,
      enrolled: true,
      settled: true,
      experimentId: 'promo_offer_ai',
      mode: 'ab',
      arm: 'variant',
      expKey: 'promo_offer_ai_ab_r003',
      ctaEmphasis: 'default',
      armSpec: OFFER_AI_VARIANT_ARM_SPEC,
      utmRunId: 'pab_r003',
      utmArm: 'variant',
      onFirstView: () => {},
      onPromoClick: () => {},
    });
    const html = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'claude',
        placement: 'after_availability',
        ready: true,
        compact: true,
        mode: 'self',
        report: makeReport(60, { flags: { isDatacenter: true } }),
      }),
    );
    expect(html).toContain('data-promo-layout="ai_selection"');
    expect(html).toContain('aria-label="ipsteady 推广"');
    expect(html).toContain('>推广<');
    expect(html).toContain('看线路选型表');
    expect(html).not.toContain('/ipsteady/home.webp');
    expect(html.match(/\$[\d.]+/g)).toEqual(['$3.90']);
    expect(html.match(/<a /g)).toHaveLength(1);
    const href = /href="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&');
    expect(href).toBe(
      'https://ipsteady.com/use-cases/ai?c=ipqc&utm_source=ipqc&utm_medium=referral&utm_campaign=promo_pab_r003&utm_content=card_v4_b',
    );
    for (const term of BANNED_TERMS) {
      expect(html).not.toContain(term);
    }
  });
});

describe('实验 4 promo_offer_non_ai：16 行文案矩阵与 D/S/F/P 路由', () => {
  const D = 'https://ipsteady.com/quality?c=ipqc#delivery-checks';
  const F = 'https://ipsteady.com/static-residential?c=ipqc#fixed-exit';
  const S = 'https://ipsteady.com/static-residential?c=ipqc';
  const P = 'https://ipsteady.com/pricing?c=ipqc';

  const matrix: Array<{
    page: IpsteadyPromoPage;
    mode: 'self' | 'lookup';
    scenarioId: IpsteadyScenarioId;
    trigger: IpsteadyPromoTrigger;
    headline: string;
    features: [string, string];
    cta: string;
    href: string;
  }> = [
    { page: 'residential_ip_check', mode: 'self', scenarioId: 'res_fail', trigger: 'res_sublease', headline: '怕买到外租段？', features: ['原生住宅 IP', '交付核验'], cta: '看核验示例', href: D },
    { page: 'residential_ip_check', mode: 'lookup', scenarioId: 'res_fail', trigger: 'res_sublease', headline: '怕买到外租段？', features: ['原生住宅 IP', '交付核验'], cta: '看核验示例', href: D },
    { page: 'residential_ip_check', mode: 'self', scenarioId: 'res_fail', trigger: 'res_not_res', headline: '换住宅 IP，先看怎么验', features: ['交付核验', '异常处理'], cta: '看核验示例', href: D },
    { page: 'residential_ip_check', mode: 'lookup', scenarioId: 'res_fail', trigger: 'res_not_res', headline: '买住宅 IP，先看怎么验', features: ['交付核验', '异常处理'], cta: '看核验示例', href: D },
    { page: 'residential_ip_check', mode: 'self', scenarioId: 'res_fail', trigger: 'res_unconfirmed', headline: '住宅属性拿不准？', features: ['原生住宅 IP', '交付核验'], cta: '看核验示例', href: D },
    { page: 'residential_ip_check', mode: 'self', scenarioId: 'res_fail', trigger: 'datacenter', headline: '从机房换到住宅 IP', features: ['交付核验', '异常处理'], cta: '看核验示例', href: D },
    { page: 'residential_ip_check', mode: 'lookup', scenarioId: 'res_fail', trigger: 'datacenter', headline: '机房段？看看住宅 IP', features: ['交付核验', '异常处理'], cta: '看核验示例', href: D },
    { page: 'ip_blacklist_check', mode: 'self', scenarioId: 'blacklist_hit', trigger: 'blacklist_confirmed', headline: '换条 IP，还会共享吗？', features: ['静态住宅 IP', '租期内独享'], cta: '看独享方案', href: S },
    { page: 'ip_blacklist_check', mode: 'lookup', scenarioId: 'blacklist_hit', trigger: 'blacklist_confirmed', headline: '买的 IP 会共享吗？', features: ['静态住宅 IP', '租期内独享'], cta: '看独享方案', href: S },
    { page: 'native_ip_check', mode: 'self', scenarioId: 'broadcast_geo', trigger: 'geo_country', headline: '按地区换住宅 IP', features: ['原生静态', '一人独享'], cta: '选地区看报价', href: P },
    { page: 'native_ip_check', mode: 'lookup', scenarioId: 'broadcast_geo', trigger: 'geo_country', headline: '按地区选住宅 IP', features: ['原生静态', '一人独享'], cta: '选地区看报价', href: P },
    { page: 'native_ip_check', mode: 'self', scenarioId: 'broadcast_geo', trigger: 'broadcast_native_page', headline: '换一条原生住宅 IP', features: ['静态独享', '不限流量'], cta: '选地区看报价', href: P },
    { page: 'native_ip_check', mode: 'lookup', scenarioId: 'broadcast_geo', trigger: 'broadcast_low_score', headline: '按地区选原生住宅 IP', features: ['静态独享', '不限流量'], cta: '选地区看报价', href: P },
    { page: 'vps_ip_check', mode: 'self', scenarioId: 'vps_clean', trigger: 'datacenter', headline: '保留 VPS，加个住宅出口', features: ['SOCKS5', '链式接入'], cta: '看接入演示', href: F },
    { page: 'vps_ip_check', mode: 'lookup', scenarioId: 'vps_clean', trigger: 'datacenter', headline: '另选一条住宅出口', features: ['SOCKS5', '链式接入'], cta: '看接入演示', href: F },
    { page: 'home', mode: 'self', scenarioId: 'vps_clean', trigger: 'datacenter', headline: '给机房线路加个住宅出口', features: ['SOCKS5', '链式接入'], cta: '看接入演示', href: F },
    { page: 'home', mode: 'self', scenarioId: 'retest_hopping', trigger: 'manual_retest', headline: '换节点，出口能不变吗？', features: ['静态住宅 IP', '链式接入'], cta: '看固定出口演示', href: F },
    { page: 'ip_outbound_test', mode: 'self', scenarioId: 'retest_hopping', trigger: 'exit_changed', headline: '多个站，想用同一出口？', features: ['静态住宅 IP', '链式接入'], cta: '看固定出口演示', href: F },
    { page: 'home', mode: 'self', scenarioId: 'general_risk', trigger: 'risk_score', headline: '想另备一条固定出口？', features: ['静态住宅 IP', '一人独享'], cta: '看独享方案', href: S },
    { page: 'home', mode: 'lookup', scenarioId: 'general_risk', trigger: 'risk_score', headline: '挑一条备用出口', features: ['静态住宅 IP', '一人独享'], cta: '看独享方案', href: S },
    { page: 'dns_leak_test', mode: 'self', scenarioId: 'general_risk', trigger: 'risk_score', headline: '排查后想固定出口？', features: ['静态住宅 IP', '链式接入'], cta: '看接入演示', href: F },
    { page: 'webrtc_leak_test', mode: 'self', scenarioId: 'general_risk', trigger: 'risk_score', headline: '排查后想固定出口？', features: ['静态住宅 IP', '链式接入'], cta: '看接入演示', href: F },
    { page: 'residential_ip_check', mode: 'self', scenarioId: 'res_pass_price', trigger: 'res_pass', headline: '住宅 IP 备线多少钱？', features: ['静态独享', '不限流量'], cta: '看月租报价', href: P },
    { page: 'residential_ip_check', mode: 'lookup', scenarioId: 'res_pass_price', trigger: 'res_pass', headline: '住宅 IP 月租比一比', features: ['静态独享', '不限流量'], cta: '看月租报价', href: P },
    { page: 'home', mode: 'self', scenarioId: 'clean_price', trigger: 'clean_default', headline: '再备一条住宅 IP？', features: ['一人独享', '不限流量'], cta: '选地区看报价', href: P },
    { page: 'home', mode: 'lookup', scenarioId: 'clean_price', trigger: 'clean_default', headline: '按月选静态住宅 IP', features: ['一人独享', '不限流量'], cta: '选地区看报价', href: P },
    { page: 'ip_outbound_test', mode: 'self', scenarioId: 'clean_price', trigger: 'clean_default', headline: '需要固定住宅出口？', features: ['一人独享', '不限流量'], cta: '选地区看报价', href: P },
  ];

  it('全部 16 行（含 self/lookup 细分）文案、白名单路由、禁词与单价唯一均通过', () => {
    for (const row of matrix) {
      const ctx = { page: row.page, mode: row.mode, report: makeReport(70) };
      const decision: IpsteadyPromoDecision = {
        ...resolveIpsteadyPromoDecision(ctx),
        scenarioId: row.scenarioId,
        trigger: row.trigger,
      };
      const out = applyOfferNonAiVariant(decision, ctx, '$4.90/月起');
      expect(out.headline).toBe(row.headline);
      expect(out.features).toEqual(row.features);
      expect(out.cta).toBe(row.cta);
      expect(out.href).toBe(row.href);
      expect(isAllowedIpsteadyHref(out.href)).toBe(true);
      expect(out.monthlyPrice).toBe('$4.90');
      const text = [out.headline, ...out.features, out.cta].join(' ');
      expect(text).not.toContain('$');
      expect(text).not.toContain('95折');
      for (const term of BANNED_TERMS) {
        expect(text).not.toContain(term);
      }
      // 非法价格回退默认 $3.90
      expect(applyOfferNonAiVariant(decision, ctx, '$0.01/月起').monthlyPrice).toBe('$3.90');
    }
  });

  it('AI 三页（含 clean_price）严格拒绝渲染 offer_non_ai B 卡；住宅页渲染极简回执卡', () => {
    setActiveRuntimeConfig(
      buildV4PriceBaselineConfig(buildDefaultRuntimeConfig(), { incrementVersion: false }),
    );
    vi.spyOn(useEntryTrialMod, 'useExperiment').mockReturnValue(makeBaselineDecision());
    vi.spyOn(usePromoAbMod, 'usePromoAb').mockReturnValue({
      active: true,
      enrolled: true,
      settled: true,
      experimentId: 'promo_offer_non_ai',
      mode: 'ab',
      arm: 'variant',
      expKey: 'promo_offer_non_ai_ab_r004',
      ctaEmphasis: OFFER_NON_AI_VARIANT_ARM_SPEC.ctaEmphasis,
      armSpec: OFFER_NON_AI_VARIANT_ARM_SPEC,
      utmRunId: 'pab_r004',
      utmArm: 'variant',
      onFirstView: () => {},
      onPromoClick: () => {},
    });

    const aiHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'claude',
        placement: 'after_availability',
        ready: true,
        compact: true,
        report: makeReport(92),
      }),
    );
    expect(aiHtml).toContain('data-promo-layout="legacy"');
    expect(aiHtml).not.toContain('utm_campaign=promo_pab_r004');

    const resHtml = renderToStaticMarkup(
      createElement(IpsteadyPromo, {
        page: 'residential_ip_check',
        placement: 'after_result',
        ready: true,
        compact: false,
        mode: 'lookup',
        report: makeReport(55, {
          subleaseInfo: { status: 'subleased_hosting' },
        }),
        residentialResult: { verdict: '不是住宅' } as any,
      }),
    );
    expect(resHtml).toContain('data-promo-layout="offer_receipt"');
    expect(resHtml).toContain('怕买到外租段？');
    expect(resHtml).toContain('看核验示例');
    expect(resHtml).toContain('https://ipsteady.com/quality?c=ipqc');
    expect(resHtml).toContain('#delivery-checks');
    expect(resHtml).not.toContain('95折');
    expect(resHtml.match(/\$[\d.]+/g)).toEqual(['$3.90']);
    for (const term of BANNED_TERMS) {
      expect(resHtml).not.toContain(term);
    }
  });

  it('IpsteadyPromo.tsx 不再对实心强调按钮写死 text-white', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ui/IpsteadyPromo.tsx'),
      'utf8',
    );
    expect(src).not.toContain('text-white');
  });
});
