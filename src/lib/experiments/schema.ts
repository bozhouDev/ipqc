import { z } from 'zod';
import {
  ALLOWED_IPSTEADY_HREFS,
  C1_AI_RISK_VARIANT_COMPACT_CTA,
  C1_AI_RISK_VARIANT_CTA,
  DEFAULT_IPSTEADY_PRICE_ANCHOR,
  IPSTEADY_AI_PROMO_PAGES,
  IPSTEADY_PROMO_PAGES,
  isValidIpsteadyPriceAnchor,
  resolveIpsteadyPromoDecision,
  type AllowedIpsteadyHref,
  type IpsteadyAiPromoPage,
  type IpsteadyPromoPage,
} from '@/lib/promo/ipsteady-scenarios';
import type { IpReport, ResidentialEvaluationResult } from '@/types/ipqc';

export const V1_EXPERIMENT_TEST_IDS = [
  'home_mobile',
  'claude_desktop',
  'ipsteady_promo',
] as const;

export const EXPERIMENT_TEST_IDS = [
  ...V1_EXPERIMENT_TEST_IDS,
  'home_baseline',
] as const;

export type V1ExperimentTestId = (typeof V1_EXPERIMENT_TEST_IDS)[number];
export type ExperimentTestId = (typeof EXPERIMENT_TEST_IDS)[number];
export type ExperimentMode = 'off' | 'aa' | 'ab';
export type HomeBaselinePhase = 'recruiting' | 'followup_only' | 'reconciling';
export type ExperimentSchemaVersion = 'v1' | 'v2';
export type ExperimentParamScalar = string | number | boolean;
export type ExperimentArmParams = Record<string, unknown>;
export type IpsteadyTriggerMode =
  | 'issue_only'
  | 'all'
  | 'all_clean_ab'
  | 'mobile_clean_ab'
  | 'ai_risk_ab';
export type IpsteadyStyleMode = 'card' | 'compact' | 'responsive';

export const MAX_EXPERIMENTS_CONFIG_BYTES = 16_384;
export const DEFAULT_IPSTEADY_HREF = 'https://ipsteady.com/?c=ipqc';

const SAFE_TEXT_RE = /^[^<>]{0,120}$/;
const SAFE_RUN_ID_RE = /^(?:|[a-zA-Z0-9][a-zA-Z0-9_-]{0,23})$/;

const safeTextSchema = z
  .string()
  .max(120)
  .regex(SAFE_TEXT_RE, '仅允许纯文本且长度 <= 120（禁止 HTML 标签）');

const homeMobileArmSchema = z
  .object({
    showClaude: z.boolean(),
    cta: safeTextSchema,
    mobileTopSlot: z.enum(['network_boost', 'residential']).optional(),
  })
  .strict();

const claudeDesktopArmSchema = z
  .object({
    explainTerminal: z.boolean(),
    cta: safeTextSchema,
    note: safeTextSchema,
  })
  .strict();

const ipsteadyHrefSchema = z.enum(ALLOWED_IPSTEADY_HREFS);

const ipsteadyScenarioOverrideSchema = z
  .object({
    href: ipsteadyHrefSchema.optional(),
    headline: safeTextSchema.optional(),
    body: safeTextSchema.optional(),
    compactBody: safeTextSchema.optional(),
    cta: safeTextSchema.optional(),
    compactCta: safeTextSchema.optional(),
  })
  .strict();

const ipsteadyScenarioOverridesMapSchema = z
  .object({
    ai_risk: ipsteadyScenarioOverrideSchema.optional(),
    res_fail: ipsteadyScenarioOverrideSchema.optional(),
    blacklist_hit: ipsteadyScenarioOverrideSchema.optional(),
    broadcast_geo: ipsteadyScenarioOverrideSchema.optional(),
    retest_hopping: ipsteadyScenarioOverrideSchema.optional(),
    vps_clean: ipsteadyScenarioOverrideSchema.optional(),
    general_risk: ipsteadyScenarioOverrideSchema.optional(),
    res_pass_price: ipsteadyScenarioOverrideSchema.optional(),
    clean_price: ipsteadyScenarioOverrideSchema.optional(),
  })
  .strict();

const LEGACY_PROMO_RUN_IDS = new Set(['', 'r001', 'r002', 'r003']);

const ipsteadyPromoArmSchema = z
  .object({
    visible: z.boolean(),
    href: ipsteadyHrefSchema,
    headline: safeTextSchema,
    body: safeTextSchema,
    compactBody: safeTextSchema,
    cta: safeTextSchema,
    compactCta: safeTextSchema,
    style: z.enum(['card', 'compact', 'responsive']).optional(),
    placement: z.enum(['after_card', 'after_todos']).optional(),
    copyMode: z.enum(['contextual', 'static']).optional(),
    cleanAngle: z.enum(['price', 'dedicated']).optional(),
    priceAnchor: safeTextSchema.optional(),
    scenarioOverrides: ipsteadyScenarioOverridesMapSchema.optional(),
    onlyWhenScoreBelow: z.number().min(0).max(100),
  })
  .strict();

function makeBaseExperimentShape<Id extends ExperimentTestId, Arm extends z.ZodTypeAny>(
  id: Id,
  armSchema: Arm,
) {
  return {
    id: z.literal(id),
    runId: z.string().regex(SAFE_RUN_ID_RE, 'runId 仅允许空串或 1-24 位字母数字横杠下划线'),
    mode: z.enum(['off', 'aa', 'ab']),
    trafficPercent: z.number().min(0).max(100),
    variantRatio: z.number().min(0).max(1),
    ttlDays: z.number().int().min(1).max(60),
    control: armSchema,
    variant: armSchema,
  };
}

export const homeMobileSpecSchema = z
  .object(makeBaseExperimentShape('home_mobile', homeMobileArmSchema))
  .strict();
export const claudeDesktopSpecSchema = z
  .object(makeBaseExperimentShape('claude_desktop', claudeDesktopArmSchema))
  .strict();
export const ipsteadyPromoSpecSchema = z
  .object({
    ...makeBaseExperimentShape('ipsteady_promo', ipsteadyPromoArmSchema),
    enabled: z.boolean(),
    triggerMode: z
      .enum(['issue_only', 'all', 'all_clean_ab', 'mobile_clean_ab', 'ai_risk_ab'])
      .optional(),
  })
  .strict()
  .superRefine((spec, ctx) => {
    if (spec.triggerMode === 'all_clean_ab' && spec.mode === 'ab' && spec.enabled) {
      if (!spec.control.visible || !spec.variant.visible) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['control', 'visible'],
          message: 'all_clean_ab 开启 ab 时两臂 visible 均必须为 true（禁止单臂入组后静默隐藏）',
        });
      }
      if (!spec.control.cleanAngle || !spec.variant.cleanAngle) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['control', 'cleanAngle'],
          message: 'all_clean_ab 开启 ab 时两臂均必须声明 cleanAngle（price / dedicated）',
        });
      } else if (spec.control.cleanAngle === spec.variant.cleanAngle) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variant', 'cleanAngle'],
          message: 'all_clean_ab 开启 ab 时两臂 cleanAngle 必须互异，避免误配为同文案 AA',
        });
      }
      if (!spec.control.style || !spec.variant.style || spec.control.style !== spec.variant.style) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variant', 'style'],
          message: 'all_clean_ab 开启 ab 时两臂均须显式声明且保持一致的 style',
        });
      }
      if ((spec.control.placement ?? 'after_card') !== (spec.variant.placement ?? 'after_card')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variant', 'placement'],
          message: 'all_clean_ab 开启 ab 时两臂 placement 必须保持一致',
        });
      }
      if (spec.control.onlyWhenScoreBelow !== spec.variant.onlyWhenScoreBelow) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variant', 'onlyWhenScoreBelow'],
          message: 'all_clean_ab 开启 ab 时两臂 onlyWhenScoreBelow 必须保持一致',
        });
      }
      if (spec.control.copyMode === 'static' || spec.variant.copyMode === 'static') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['control', 'copyMode'],
          message: 'all_clean_ab 策略包对照禁止使用 copyMode=static 覆盖场景引擎',
        });
      }
    }

    // 非历史活跃批次及所有 all_clean_ab / mobile_clean_ab / ai_risk_ab 启用态均强制校验严格结构化正数价格与白名单优惠枚举
    const requireStrictPriceAnchor =
      spec.enabled &&
      spec.mode === 'ab' &&
      (spec.triggerMode === 'all_clean_ab' ||
        spec.triggerMode === 'mobile_clean_ab' ||
        spec.triggerMode === 'ai_risk_ab' ||
        !LEGACY_PROMO_RUN_IDS.has(spec.runId));
    if (requireStrictPriceAnchor) {
      for (const armName of ['control', 'variant'] as const) {
        const pa = spec[armName].priceAnchor;
        if (pa !== undefined && pa.trim() !== '' && !isValidIpsteadyPriceAnchor(pa)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [armName, 'priceAnchor'],
            message:
              'priceAnchor 须为正数金额 `$X.XX/月起`（>= $0.50）或加经审核渠道优惠枚举，禁止未限定促销短句',
          });
        }
      }
    }

    // r004 启用态专用策略包锁（回应 Codex R2/R3/R4 P0-B：保留名 r004 任意启用态先要求 mode=ab，禁止复用 r004 跑 aa 或 off 常驻）
    if (spec.runId === 'r004' && spec.enabled) {
      const r004Errors = collectActiveR004SpecErrors(spec);
      for (const err of r004Errors) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: err.path,
          message: err.message,
        });
      }
    }

    // mobile_clean_ab 启用态专用锁：手机端高分单变量样式对照（control=compact vs variant=card，双臂锁定 price 角度与定价页）
    if (spec.triggerMode === 'mobile_clean_ab' && spec.enabled) {
      const r005Errors = collectActiveR005SpecErrors(spec);
      for (const err of r005Errors) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: err.path,
          message: err.message,
        });
      }
    }

    // ai_risk_ab（C1 / r006）启用态专用单变量锁：仅改 AI 页 ai_risk 按钮文案，其余位置/样式/标题/正文/落地页与全站 v4_price 基线完全锁定
    if ((spec.triggerMode === 'ai_risk_ab' || spec.runId === 'r006') && spec.enabled) {
      const c1Errors = collectActiveC1SpecErrors(spec);
      for (const err of c1Errors) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: err.path,
          message: err.message,
        });
      }
    }
  });

function collectActiveR004SpecErrors(spec: {
  runId: string;
  enabled: boolean;
  mode: ExperimentMode;
  triggerMode?: IpsteadyTriggerMode;
  trafficPercent: number;
  variantRatio: number;
  ttlDays: number;
  control: {
    visible: boolean;
    href: string;
    headline: string;
    body: string;
    compactBody: string;
    cta: string;
    compactCta: string;
    style?: IpsteadyStyleMode;
    placement?: 'after_card' | 'after_todos';
    copyMode?: 'contextual' | 'static';
    cleanAngle?: 'price' | 'dedicated';
    priceAnchor?: string;
    scenarioOverrides?: Record<string, unknown>;
    onlyWhenScoreBelow: number;
  };
  variant: {
    visible: boolean;
    href: string;
    headline: string;
    body: string;
    compactBody: string;
    cta: string;
    compactCta: string;
    style?: IpsteadyStyleMode;
    placement?: 'after_card' | 'after_todos';
    copyMode?: 'contextual' | 'static';
    cleanAngle?: 'price' | 'dedicated';
    priceAnchor?: string;
    scenarioOverrides?: Record<string, unknown>;
    onlyWhenScoreBelow: number;
  };
}): Array<{ path: string[]; message: string }> {
  const errors: Array<{ path: string[]; message: string }> = [];
  if (spec.mode !== 'ab') {
    errors.push({
      path: ['mode'],
      message: '活跃 r004 启用态必须为 mode=ab，禁止复用 r004 跑 aa 或 off 常驻',
    });
  }
  if (spec.triggerMode !== 'all_clean_ab') {
    errors.push({ path: ['triggerMode'], message: '活跃 r004 必须使用 triggerMode=all_clean_ab' });
  }
  if (spec.trafficPercent !== 100) {
    errors.push({ path: ['trafficPercent'], message: '活跃 r004 必须保持 trafficPercent=100' });
  }
  if (Math.abs(spec.variantRatio - 0.5) > 1e-9) {
    errors.push({ path: ['variantRatio'], message: '活跃 r004 必须保持 50/50（variantRatio=0.5）' });
  }
  if (spec.ttlDays !== 28) {
    errors.push({ path: ['ttlDays'], message: '活跃 r004 必须锁定 ttlDays=28（对齐预注册 672 小时）' });
  }
  if (!spec.control.visible || !spec.variant.visible) {
    errors.push({ path: ['control', 'visible'], message: '活跃 r004 两臂 visible 均必须为 true' });
  }
  if (spec.control.style !== 'responsive' || spec.variant.style !== 'responsive') {
    errors.push({ path: ['control', 'style'], message: '活跃 r004 两臂均必须固定为 style=responsive' });
  }
  if (
    (spec.control.placement ?? 'after_card') !== 'after_card' ||
    (spec.variant.placement ?? 'after_card') !== 'after_card'
  ) {
    errors.push({
      path: ['control', 'placement'],
      message: '活跃 r004 两臂 placement 均必须固定为 after_card',
    });
  }
  if (spec.control.copyMode === 'static' || spec.variant.copyMode === 'static') {
    errors.push({
      path: ['control', 'copyMode'],
      message: '活跃 r004 禁止 copyMode=static',
    });
  }
  if (spec.control.cleanAngle !== 'price' || spec.variant.cleanAngle !== 'dedicated') {
    errors.push({
      path: ['control', 'cleanAngle'],
      message: '活跃 r004 锁定 A 臂 cleanAngle=price、B 臂 cleanAngle=dedicated，禁止反转或留空',
    });
  }
  if (spec.control.onlyWhenScoreBelow !== 0 || spec.variant.onlyWhenScoreBelow !== 0) {
    errors.push({
      path: ['control', 'onlyWhenScoreBelow'],
      message: '活跃 r004 高分实验位 onlyWhenScoreBelow 必须为 0',
    });
  }
  if (spec.control.href !== DEFAULT_IPSTEADY_HREF || spec.variant.href !== DEFAULT_IPSTEADY_HREF) {
    errors.push({
      path: ['control', 'href'],
      message: '活跃 r004 禁止通过臂级 href 覆盖 8 页策略包默认承接页（须保留默认根链接）',
    });
  }
  for (const armName of ['control', 'variant'] as const) {
    const arm = spec[armName];
    for (const f of ['headline', 'body', 'compactBody', 'cta', 'compactCta'] as const) {
      if (arm[f].trim() !== '') {
        errors.push({
          path: [armName, f],
          message: `活跃 r004 禁止通过臂级静态文案 ${f} 覆盖高分策略包`,
        });
      }
    }
    const ov = arm.scenarioOverrides as Record<string, unknown> | undefined;
    if (ov && (ov.clean_price !== undefined || ov.res_pass_price !== undefined)) {
      errors.push({
        path: [armName, 'scenarioOverrides'],
        message: '活跃 r004 禁止通过 scenarioOverrides 覆写高分实验场景（clean_price / res_pass_price）',
      });
    }
    const pa = (arm.priceAnchor ?? '').trim();
    if (pa !== '' && !isValidIpsteadyPriceAnchor(pa)) {
      errors.push({
        path: [armName, 'priceAnchor'],
        message: '活跃 r004 priceAnchor 须为正数金额或加经审核渠道优惠枚举，禁止未限定促销短句',
      });
    }
  }
  const cPrice = (spec.control.priceAnchor ?? '').trim();
  const vPrice = (spec.variant.priceAnchor ?? '').trim();
  if (cPrice !== vPrice) {
    errors.push({
      path: ['variant', 'priceAnchor'],
      message: '活跃 r004 两臂 priceAnchor 必须一致，避免跨臂价格口径不一致',
    });
  }
  return errors;
}

/** 校验给定完整运行时配置是否为合法的活跃 r004 发布快照，并核对全部 8 页×两臂实际解析落地页 */
export function validateActiveR004ReleaseConfig(cfg: RuntimeExperimentsConfig): {
  valid: boolean;
  errors: string[];
  resolvedDestinations: Array<{
    page: IpsteadyPromoPage;
    controlHref: AllowedIpsteadyHref;
    variantHref: AllowedIpsteadyHref;
  }>;
} {
  const errors: string[] = [];
  const parsed = runtimeExperimentsConfigSchema.safeParse(cfg);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`${issue.path.join('.')}: ${issue.message}`);
    }
    return { valid: false, errors, resolvedDestinations: [] };
  }
  const promo = parsed.data.experiments.ipsteady_promo;
  if (promo.runId !== 'r004' || !promo.enabled || promo.mode !== 'ab') {
    errors.push('ipsteady_promo 当前未处于活跃 r004（enabled=true, mode=ab, runId=r004）状态');
  } else {
    for (const e of collectActiveR004SpecErrors(promo)) {
      errors.push(`${e.path.join('.')}: ${e.message}`);
    }
  }

  const probeReport = {
    ip: '198.51.100.10',
    ipVersion: 4,
    isPrivate: false,
    queriedAt: '2026-12-22T09:00:00.000Z',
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
      blacklistHitCount: 0,
    },
    score: { value: 94, grade: 'A', label: '优秀', tone: 'tier5', summary: 'ok', breakdown: [] },
    dataFreshness: { degraded: false, sources: [] },
  } as unknown as IpReport;
  const probeRes = { verdict: '真住宅' } as unknown as ResidentialEvaluationResult;

  const resolvedDestinations: Array<{
    page: IpsteadyPromoPage;
    controlHref: AllowedIpsteadyHref;
    variantHref: AllowedIpsteadyHref;
  }> = [];

  for (const page of IPSTEADY_PROMO_PAGES) {
    const ctx = {
      page,
      mode: 'self' as const,
      report: probeReport,
      residentialResult: page === 'residential_ip_check' ? probeRes : undefined,
    };
    const cDec = resolveIpsteadyPromoDecision(ctx, {
      cleanAngle: promo.control.cleanAngle ?? 'price',
      priceAnchor: promo.control.priceAnchor,
    });
    const vDec = resolveIpsteadyPromoDecision(ctx, {
      cleanAngle: promo.variant.cleanAngle ?? 'dedicated',
      priceAnchor: promo.variant.priceAnchor,
    });
    const expectedControl: AllowedIpsteadyHref = 'https://ipsteady.com/pricing?c=ipqc';
    const expectedVariant: AllowedIpsteadyHref =
      page === 'claude' || page === 'chatgpt' || page === 'gemini'
        ? 'https://ipsteady.com/use-cases/ai?c=ipqc'
        : 'https://ipsteady.com/static-residential?c=ipqc';
    if (cDec.href !== expectedControl) {
      errors.push(`${page} A 臂实际解析落地页=${cDec.href}，预期=${expectedControl}`);
    }
    if (vDec.href !== expectedVariant) {
      errors.push(`${page} B 臂实际解析落地页=${vDec.href}，预期=${expectedVariant}`);
    }
    resolvedDestinations.push({
      page,
      controlHref: cDec.href,
      variantHref: vDec.href,
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    resolvedDestinations,
  };
}

export const homeBaselineArmSchema = z
  .object({
    autoSaveBaseline: z.boolean(),
  })
  .strict();

const SAFE_CALENDAR_DAY_RE = /^20\d{2}-\d{2}-\d{2}$/;

function isValidStrictCalendarDay(day: string): boolean {
  if (!SAFE_CALENDAR_DAY_RE.test(day)) return false;
  const [yStr, mStr, dStr] = day.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const strictCalendarDaySchema = z
  .string()
  .refine(isValidStrictCalendarDay, '必须为合法的 YYYY-MM-DD 日历日期');

export const homeBaselineSpecSchema = z
  .object({
    ...makeBaseExperimentShape('home_baseline', homeBaselineArmSchema),
    phase: z.enum(['recruiting', 'followup_only', 'reconciling']),
    recruitStartDay: strictCalendarDaySchema.optional(),
    recruitEndDay: strictCalendarDaySchema.optional(),
  })
  .strict()
  .superRefine((spec, ctx) => {
    if (spec.recruitStartDay && spec.recruitEndDay && spec.recruitEndDay < spec.recruitStartDay) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recruitEndDay'],
        message: 'recruitEndDay 不得早于 recruitStartDay',
      });
    }
    if (spec.mode === 'aa') {
      if (spec.control.autoSaveBaseline || spec.variant.autoSaveBaseline) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variant', 'autoSaveBaseline'],
          message: 'A/A 期间两臂均严禁自动保存对照快照',
        });
      }
    }
    if (spec.mode === 'ab') {
      if (spec.control.autoSaveBaseline !== false || spec.variant.autoSaveBaseline !== true) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variant', 'autoSaveBaseline'],
          message: 'L1 A/B 必须严格锁定 A=手动(false) vs B=自动留作对照(true)',
        });
      }
      if (spec.variantRatio !== 0.5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variantRatio'],
          message: 'L1 A/B 必须为 50/50 对等分流',
        });
      }
    }
  });

export const runtimeExperimentsConfigSchema = z
  .object({
    version: z.number().int().min(1),
    updatedAt: z.string().min(1).max(64),
    experiments: z
      .object({
        home_mobile: homeMobileSpecSchema,
        claude_desktop: claudeDesktopSpecSchema,
        ipsteady_promo: ipsteadyPromoSpecSchema,
      })
      .strict(),
  })
  .strict();

export const runtimeExperimentsV2ConfigSchema = z
  .object({
    version: z.number().int().min(1),
    updatedAt: z.string().min(1).max(64),
    experiments: z
      .object({
        home_mobile: homeMobileSpecSchema,
        claude_desktop: claudeDesktopSpecSchema,
        ipsteady_promo: ipsteadyPromoSpecSchema,
        home_baseline: homeBaselineSpecSchema,
      })
      .strict(),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    const promo = cfg.experiments.ipsteady_promo;
    const hb = cfg.experiments.home_baseline;
    const promoActive = promo.mode !== 'off';
    const baselineActive = hb.mode !== 'off';
    if (promoActive && baselineActive) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['experiments', 'home_baseline', 'mode'],
        message: '单槽隔离红线：禁止 ipsteady_promo（C1）与 home_baseline（L1，含 aa/ab/followup_only）同时激活',
      });
    }
    if (baselineActive) {
      // 闭环 B04：活跃 L1 在 schema 层强制贯穿 C1 四条件、r+数字批次、全流量、完整日期与 TTL 约束，任何读写路径不可绕过
      if (
        promo.enabled !== true ||
        promo.mode !== 'off' ||
        promo.triggerMode !== 'all' ||
        promo.control.visible !== true ||
        promo.variant.visible !== true
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['experiments', 'ipsteady_promo'],
          message:
            '启用 home_baseline 前必须确认 C1 已按 4 条件独立收口：enabled=true, mode=off, triggerMode=all, control/variant.visible=true',
        });
      }
      if (!/^r\d+$/.test(hb.runId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['experiments', 'home_baseline', 'runId'],
          message: '活跃 home_baseline.runId 必须符合 r+数字 规范（如 r001/r002）',
        });
      }
      if (hb.trafficPercent !== 100) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['experiments', 'home_baseline', 'trafficPercent'],
          message: '活跃 home_baseline 必须锁定 trafficPercent=100（禁止 0 流量或未授权灰度）',
        });
      }
      if (!hb.recruitStartDay || !hb.recruitEndDay) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['experiments', 'home_baseline', 'recruitStartDay'],
          message: '活跃 home_baseline 必须显式配置合法的 recruitStartDay 与 recruitEndDay',
        });
      } else {
        const startMs = Date.parse(`${hb.recruitStartDay}T00:00:00+08:00`);
        const endMs = Date.parse(`${hb.recruitEndDay}T00:00:00+08:00`);
        const recruitDays = Math.round((endMs - startMs) / 86_400_000) + 1;
        if (hb.mode === 'ab' && recruitDays < 7) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['experiments', 'home_baseline', 'recruitEndDay'],
            message: `正式 A/B 招募至少完整覆盖 7 个上海自然日，当前仅 ${recruitDays} 天`,
          });
        }
        const requiredTtlDays = recruitDays + 9;
        if (hb.ttlDays < requiredTtlDays) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['experiments', 'home_baseline', 'ttlDays'],
            message: `home_baseline.ttlDays (${hb.ttlDays}) 必须 >= recruitDays(${recruitDays}) + 9 天（D8 + 24h）`,
          });
        }
      }
    }
  });

/**
 * GET /api/experiments?v=2 响应协议：
 * - 当磁盘为原生 v2（experiments.v2.json）：返回 sourceSchemaVersion='v2' 且原生包含 home_baseline；
 * - 当磁盘仅剩 3 项旧盘（experiments.json）：返回 sourceSchemaVersion='v1' 且不含 home_baseline（服务端绝不伪补 off）；
 * - 只有浏览器展示端允许在本地把缺失的 home_baseline 降级为 off；管理端/报表/裁决只接受原生 v2。
 */
export const runtimeExperimentsV2ResponseSchema = z.discriminatedUnion('sourceSchemaVersion', [
  runtimeExperimentsV2ConfigSchema.extend({
    sourceSchemaVersion: z.literal('v2'),
  }),
  runtimeExperimentsConfigSchema.extend({
    sourceSchemaVersion: z.literal('v1'),
  }),
]);

export type HomeMobileArmParams = z.infer<typeof homeMobileArmSchema>;
export type ClaudeDesktopArmParams = z.infer<typeof claudeDesktopArmSchema>;
export type IpsteadyPromoArmParams = z.infer<typeof ipsteadyPromoArmSchema>;
export type HomeBaselineArmParams = z.infer<typeof homeBaselineArmSchema>;
export type HomeBaselineSpec = z.infer<typeof homeBaselineSpecSchema>;
export type RuntimeExperimentsConfig = z.infer<typeof runtimeExperimentsConfigSchema>;
export type RuntimeExperimentsV2Config = z.infer<typeof runtimeExperimentsV2ConfigSchema>;
export type RuntimeExperimentsV2Response = z.infer<typeof runtimeExperimentsV2ResponseSchema>;
export type RuntimeExperimentSpec =
  | z.infer<typeof homeMobileSpecSchema>
  | z.infer<typeof claudeDesktopSpecSchema>
  | z.infer<typeof ipsteadyPromoSpecSchema>
  | HomeBaselineSpec;

/**
 * 全站 v4_price 清爽响应式常驻基线（桌面卡片 + 手机无图紧凑条 + 高分价格锚点），
 * 供 ai_risk_ab 等局部单场景实验期间，全站其余页面与非目标场景 100% 维持常驻广告、不降级、不入组。
 */
export const V4_PRICE_BASELINE_PROMO_PARAMS: IpsteadyPromoArmParams = Object.freeze({
  visible: true,
  href: DEFAULT_IPSTEADY_HREF,
  style: 'responsive',
  placement: 'after_card',
  copyMode: 'contextual',
  cleanAngle: 'price',
  priceAnchor: DEFAULT_IPSTEADY_PRICE_ANCHOR,
  headline: '',
  body: '',
  compactBody: '',
  cta: '',
  compactCta: '',
  onlyWhenScoreBelow: 0,
});

/**
 * 电脑端高分人群常驻基线独立参数（r004 胜出的价格锚点卡片，供 mobile_clean_ab 下电脑端高分直通展示不入组）。
 */
export const CLEAN_DESKTOP_PRICE_BASELINE_PARAMS: IpsteadyPromoArmParams = Object.freeze({
  visible: true,
  href: DEFAULT_IPSTEADY_HREF,
  style: 'card',
  placement: 'after_card',
  copyMode: 'contextual',
  cleanAngle: 'price',
  priceAnchor: DEFAULT_IPSTEADY_PRICE_ANCHOR,
  headline: '',
  body: '',
  compactBody: '',
  cta: '',
  compactCta: '',
  onlyWhenScoreBelow: 0,
});

/**
 * 问题人群常驻基线独立参数（与实验臂 control/variant 解耦，防止热改实验臂意外覆盖问题层表现）。
 * 仅受 ipsteady_promo.enabled 与 fail-closed 总控约束。
 */
export const ISSUE_BASELINE_PROMO_PARAMS: IpsteadyPromoArmParams = Object.freeze({
  visible: true,
  href: DEFAULT_IPSTEADY_HREF,
  style: 'responsive',
  placement: 'after_card',
  copyMode: 'contextual',
  priceAnchor: DEFAULT_IPSTEADY_PRICE_ANCHOR,
  headline: '',
  body: '',
  compactBody: '',
  cta: '',
  compactCta: '',
  onlyWhenScoreBelow: 0,
});

function parseEnvMode(raw: string | undefined): ExperimentMode {
  return raw === 'aa' || raw === 'ab' ? raw : 'off';
}

/**
 * 构建内置默认实验配置（两阶段安全上线默认关闭态，回应 Codex R2 P0-5）：
 * - 必须使用静态字面量引用 process.env.NEXT_PUBLIC_* 与 *_BUILD，确保 Next.js 客户端与服务端产物都能在构建期正确内联（回应 P0-06）
 * - 默认配置将 ipsteady_promo 保持兼容关闭待机（enabled=false, mode='off', style='compact'），
 *   严禁应用一上线就抢跑 r004 入组或抢先写入真实 T0 之前的分组；须通过版本递增原子覆盖配置正式激活 r004。
 */
export function buildDefaultRuntimeConfig(): RuntimeExperimentsConfig {
  const homeRaw =
    process.env.NEXT_PUBLIC_HOME_ENTRY_TRIAL || process.env.HOME_ENTRY_TRIAL_BUILD;
  const claudeRaw =
    process.env.NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL || process.env.CLAUDE_ENTRY_TRIAL_BUILD;

  return {
    version: 1,
    updatedAt: '2026-12-22T08:30:00Z',
    experiments: {
      home_mobile: {
        id: 'home_mobile',
        runId: '',
        mode: parseEnvMode(homeRaw),
        trafficPercent: 100,
        variantRatio: 0.5,
        ttlDays: 28,
        control: {
          showClaude: false,
          cta: '检查 Claude 网络环境',
        },
        variant: {
          showClaude: true,
          cta: '检查 Claude 网络环境',
        },
      },
      claude_desktop: {
        id: 'claude_desktop',
        runId: '',
        mode: parseEnvMode(claudeRaw),
        trafficPercent: 100,
        variantRatio: 0.5,
        ttlDays: 28,
        control: {
          explainTerminal: false,
          cta: '核对终端',
          note: '',
        },
        variant: {
          explainTerminal: true,
          cta: '核对 Claude Code 出口',
          note: '浏览器和 Claude Code 可能使用不同的出口 IP。',
        },
      },
      ipsteady_promo: {
        id: 'ipsteady_promo',
        enabled: false,
        runId: '',
        mode: 'off',
        triggerMode: 'issue_only',
        trafficPercent: 100,
        variantRatio: 0.5,
        ttlDays: 28,
        control: {
          visible: false,
          href: DEFAULT_IPSTEADY_HREF,
          style: 'compact',
          placement: 'after_card',
          copyMode: 'contextual',
          priceAnchor: DEFAULT_IPSTEADY_PRICE_ANCHOR,
          headline: '',
          body: '',
          compactBody: '',
          cta: '',
          compactCta: '',
          onlyWhenScoreBelow: 0,
        },
        variant: {
          visible: false,
          href: DEFAULT_IPSTEADY_HREF,
          style: 'compact',
          placement: 'after_card',
          copyMode: 'contextual',
          priceAnchor: DEFAULT_IPSTEADY_PRICE_ANCHOR,
          headline: '',
          body: '',
          compactBody: '',
          cta: '',
          compactCta: '',
          onlyWhenScoreBelow: 0,
        },
      },
    },
  };
}

/**
 * 基于既有线上基线构建严格校验的 r004 原子激活配置（保留 home_mobile / claude_desktop，version 自动 +1）。
 */
export function buildR004ActivationConfig(
  base: RuntimeExperimentsConfig = buildDefaultRuntimeConfig(),
  options: { nowIso?: string; priceAnchor?: string; incrementVersion?: boolean } = {},
): RuntimeExperimentsConfig {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  const rawPriceAnchor = options.priceAnchor?.trim() || '';
  const priceAnchor =
    rawPriceAnchor && isValidIpsteadyPriceAnchor(rawPriceAnchor)
      ? rawPriceAnchor
      : DEFAULT_IPSTEADY_PRICE_ANCHOR;
  if (rawPriceAnchor && !isValidIpsteadyPriceAnchor(rawPriceAnchor)) {
    throw new Error('r004 priceAnchor 须为正数金额 `$X.XX/月起` 或加经审核渠道优惠枚举');
  }
  next.experiments.ipsteady_promo = {
    id: 'ipsteady_promo',
    enabled: true,
    runId: 'r004',
    mode: 'ab',
    triggerMode: 'all_clean_ab',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: 28,
    control: {
      visible: true,
      href: DEFAULT_IPSTEADY_HREF,
      style: 'responsive',
      placement: 'after_card',
      copyMode: 'contextual',
      cleanAngle: 'price',
      priceAnchor,
      headline: '',
      body: '',
      compactBody: '',
      cta: '',
      compactCta: '',
      onlyWhenScoreBelow: 0,
    },
    variant: {
      visible: true,
      href: DEFAULT_IPSTEADY_HREF,
      style: 'responsive',
      placement: 'after_card',
      copyMode: 'contextual',
      cleanAngle: 'dedicated',
      priceAnchor,
      headline: '',
      body: '',
      compactBody: '',
      cta: '',
      compactCta: '',
      onlyWhenScoreBelow: 0,
    },
  };
  return runtimeExperimentsConfigSchema.parse(next);
}

function collectActiveR005SpecErrors(spec: {
  runId: string;
  enabled: boolean;
  mode: ExperimentMode;
  triggerMode?: IpsteadyTriggerMode;
  trafficPercent: number;
  variantRatio: number;
  ttlDays: number;
  control: {
    visible: boolean;
    href: string;
    headline: string;
    body: string;
    compactBody: string;
    cta: string;
    compactCta: string;
    style?: IpsteadyStyleMode;
    placement?: 'after_card' | 'after_todos';
    copyMode?: 'contextual' | 'static';
    cleanAngle?: 'price' | 'dedicated';
    priceAnchor?: string;
    scenarioOverrides?: Record<string, unknown>;
    onlyWhenScoreBelow: number;
  };
  variant: {
    visible: boolean;
    href: string;
    headline: string;
    body: string;
    compactBody: string;
    cta: string;
    compactCta: string;
    style?: IpsteadyStyleMode;
    placement?: 'after_card' | 'after_todos';
    copyMode?: 'contextual' | 'static';
    cleanAngle?: 'price' | 'dedicated';
    priceAnchor?: string;
    scenarioOverrides?: Record<string, unknown>;
    onlyWhenScoreBelow: number;
  };
}): Array<{ path: string[]; message: string }> {
  const errors: Array<{ path: string[]; message: string }> = [];
  if (spec.mode !== 'ab') {
    errors.push({ path: ['mode'], message: '活跃 r005 启用态必须为 mode=ab' });
  }
  if (spec.triggerMode !== 'mobile_clean_ab') {
    errors.push({ path: ['triggerMode'], message: '活跃 r005 必须使用 triggerMode=mobile_clean_ab' });
  }
  if (spec.trafficPercent !== 100) {
    errors.push({ path: ['trafficPercent'], message: '活跃 r005 必须保持 trafficPercent=100' });
  }
  if (Math.abs(spec.variantRatio - 0.5) > 1e-9) {
    errors.push({ path: ['variantRatio'], message: '活跃 r005 必须保持 50/50（variantRatio=0.5）' });
  }
  if (spec.ttlDays !== 28) {
    errors.push({ path: ['ttlDays'], message: '活跃 r005 必须锁定 ttlDays=28' });
  }
  if (!spec.control.visible || !spec.variant.visible) {
    errors.push({ path: ['control', 'visible'], message: '活跃 r005 两臂 visible 均必须为 true' });
  }
  if (spec.control.style !== 'compact' || spec.variant.style !== 'card') {
    errors.push({
      path: ['variant', 'style'],
      message: '活跃 r005 锁定 A 臂 style=compact（单行小条）、B 臂 style=card（价格卡片）',
    });
  }
  if (
    (spec.control.placement ?? 'after_card') !== 'after_card' ||
    (spec.variant.placement ?? 'after_card') !== 'after_card'
  ) {
    errors.push({ path: ['control', 'placement'], message: '活跃 r005 两臂 placement 均须为 after_card' });
  }
  if (spec.control.copyMode === 'static' || spec.variant.copyMode === 'static') {
    errors.push({ path: ['control', 'copyMode'], message: '活跃 r005 禁止 copyMode=static' });
  }
  if (spec.control.cleanAngle !== 'price' || spec.variant.cleanAngle !== 'price') {
    errors.push({
      path: ['variant', 'cleanAngle'],
      message: '活跃 r005 两臂均须锁定 cleanAngle=price（单变量只测样式）',
    });
  }
  if (spec.control.onlyWhenScoreBelow !== 0 || spec.variant.onlyWhenScoreBelow !== 0) {
    errors.push({ path: ['control', 'onlyWhenScoreBelow'], message: '活跃 r005 onlyWhenScoreBelow 必须为 0' });
  }
  if (spec.control.href !== DEFAULT_IPSTEADY_HREF || spec.variant.href !== DEFAULT_IPSTEADY_HREF) {
    errors.push({ path: ['control', 'href'], message: '活跃 r005 禁止臂级 href 覆盖定价承接页' });
  }
  for (const armName of ['control', 'variant'] as const) {
    const arm = spec[armName];
    const pa = (arm.priceAnchor ?? '').trim();
    if (pa !== '' && !isValidIpsteadyPriceAnchor(pa)) {
      errors.push({
        path: [armName, 'priceAnchor'],
        message: '活跃 r005 priceAnchor 须为正数金额或加经审核渠道优惠枚举',
      });
    }
  }
  if ((spec.control.priceAnchor ?? '').trim() !== (spec.variant.priceAnchor ?? '').trim()) {
    errors.push({ path: ['variant', 'priceAnchor'], message: '活跃 r005 两臂 priceAnchor 必须一致' });
  }
  return errors;
}

/** 校验给定完整运行时配置是否为合法的活跃 r005 发布快照（手机高分单变量样式对照：compact vs card） */
export function validateActiveR005ReleaseConfig(cfg: RuntimeExperimentsConfig): {
  valid: boolean;
  errors: string[];
  resolvedDestinations: Array<{
    page: IpsteadyPromoPage;
    controlHref: AllowedIpsteadyHref;
    variantHref: AllowedIpsteadyHref;
  }>;
} {
  const errors: string[] = [];
  const parsed = runtimeExperimentsConfigSchema.safeParse(cfg);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`${issue.path.join('.')}: ${issue.message}`);
    }
    return { valid: false, errors, resolvedDestinations: [] };
  }
  const promo = parsed.data.experiments.ipsteady_promo;
  if (promo.runId !== 'r005' || !promo.enabled || promo.mode !== 'ab') {
    errors.push('ipsteady_promo 当前未处于活跃 r005（enabled=true, mode=ab, runId=r005）状态');
  } else {
    for (const e of collectActiveR005SpecErrors(promo)) {
      errors.push(`${e.path.join('.')}: ${e.message}`);
    }
  }
  const probeReport = {
    ip: '198.51.100.10',
    ipVersion: 4,
    isPrivate: false,
    queriedAt: '2026-12-23T09:00:00.000Z',
    ipType: 'residential',
    ipTypeConfidence: 'high',
    ipTypeLabel: '住宅 IP',
    geo: { primary: { countryCode: 'US', countryName: '美国', region: 'CA', city: 'LA' }, sources: [], consistent: true, discrepancies: [] },
    asn: { asn: 7922, org: 'Comcast', type: 'isp' },
    dnsbl: { checked: 0, listed: 0, listings: [], status: 'clean' },
    flags: { isProxy: false, isVpn: false, isTor: false, isDatacenter: false, isAbuser: false, isBogon: false, isMobile: false, isSatellite: false, blacklistHitCount: 0 },
    score: { value: 94, grade: 'A', label: '优秀', tone: 'tier5', summary: 'ok', breakdown: [] },
    dataFreshness: { degraded: false, sources: [] },
  } as unknown as IpReport;
  const probeRes = { verdict: '真住宅' } as unknown as ResidentialEvaluationResult;
  const resolvedDestinations: Array<{
    page: IpsteadyPromoPage;
    controlHref: AllowedIpsteadyHref;
    variantHref: AllowedIpsteadyHref;
  }> = [];
  for (const page of IPSTEADY_PROMO_PAGES) {
    const ctx = {
      page,
      mode: 'self' as const,
      report: probeReport,
      residentialResult: page === 'residential_ip_check' ? probeRes : undefined,
    };
    const cDec = resolveIpsteadyPromoDecision(ctx, {
      cleanAngle: promo.control.cleanAngle ?? 'price',
      priceAnchor: promo.control.priceAnchor,
    });
    const vDec = resolveIpsteadyPromoDecision(ctx, {
      cleanAngle: promo.variant.cleanAngle ?? 'price',
      priceAnchor: promo.variant.priceAnchor,
    });
    const expectedHref: AllowedIpsteadyHref = 'https://ipsteady.com/pricing?c=ipqc';
    if (cDec.href !== expectedHref) {
      errors.push(`${page} A 臂落地页=${cDec.href}，预期=${expectedHref}`);
    }
    if (vDec.href !== expectedHref) {
      errors.push(`${page} B 臂落地页=${vDec.href}，预期=${expectedHref}`);
    }
    resolvedDestinations.push({ page, controlHref: cDec.href, variantHref: vDec.href });
  }
  return { valid: errors.length === 0, errors, resolvedDestinations };
}

/** 基于既有线上基线构建 r005 原子激活配置（手机端高分 compact vs card；电脑端高分与问题层走常驻基线，version +1） */
export function buildR005ActivationConfig(
  base: RuntimeExperimentsConfig = buildDefaultRuntimeConfig(),
  options: { nowIso?: string; priceAnchor?: string; incrementVersion?: boolean } = {},
): RuntimeExperimentsConfig {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  const rawPriceAnchor = options.priceAnchor?.trim() || '';
  const priceAnchor =
    rawPriceAnchor && isValidIpsteadyPriceAnchor(rawPriceAnchor)
      ? rawPriceAnchor
      : DEFAULT_IPSTEADY_PRICE_ANCHOR;
  if (rawPriceAnchor && !isValidIpsteadyPriceAnchor(rawPriceAnchor)) {
    throw new Error('r005 priceAnchor 须为正数金额 `$X.XX/月起` 或加经审核渠道优惠枚举');
  }
  next.experiments.ipsteady_promo = {
    id: 'ipsteady_promo',
    enabled: true,
    runId: 'r005',
    mode: 'ab',
    triggerMode: 'mobile_clean_ab',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: 28,
    control: {
      visible: true,
      href: DEFAULT_IPSTEADY_HREF,
      style: 'compact',
      placement: 'after_card',
      copyMode: 'contextual',
      cleanAngle: 'price',
      priceAnchor,
      headline: '',
      body: '',
      compactBody: '',
      cta: '',
      compactCta: '',
      onlyWhenScoreBelow: 0,
    },
    variant: {
      visible: true,
      href: DEFAULT_IPSTEADY_HREF,
      style: 'card',
      placement: 'after_card',
      copyMode: 'contextual',
      cleanAngle: 'price',
      priceAnchor,
      headline: '',
      body: '',
      compactBody: '',
      cta: '',
      compactCta: '',
      onlyWhenScoreBelow: 0,
    },
  };
  return runtimeExperimentsConfigSchema.parse(next);
}

export interface P1ReleaseValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * 校验即将生效的 P1（home_mobile r002：手机首页顶栏「网络提速」vs「住宅 IP」）发布配置：
 * - home_mobile 处于 ab、runId=r002、100% 流量 50/50、ttlDays=28；
 * - 两臂 showClaude=false（单变量对照，不混入旧底部 Claude 入口）；
 * - A 臂 mobileTopSlot=network_boost、B 臂 mobileTopSlot=residential；
 * - ipsteady_promo 不处于 ab/aa（避免跨实验争抢手机首页流量）。
 */
export function validateActiveP1ReleaseConfig(config: unknown): P1ReleaseValidationResult {
  const parsed = runtimeExperimentsConfigSchema.safeParse(config);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
    };
  }
  const errors: string[] = [];
  const hm = parsed.data.experiments.home_mobile;
  const promo = parsed.data.experiments.ipsteady_promo;
  if (hm.mode !== 'ab') errors.push(`home_mobile.mode 必须为 ab，当前=${hm.mode}`);
  if (hm.runId !== 'r002') errors.push(`home_mobile.runId 必须为 r002，当前=${hm.runId}`);
  if (hm.trafficPercent !== 100 || Math.abs(hm.variantRatio - 0.5) > 1e-9) {
    errors.push('home_mobile 必须保持 trafficPercent=100 且 variantRatio=0.5');
  }
  if (hm.ttlDays !== 28) errors.push(`home_mobile.ttlDays 必须锁定 28，当前=${hm.ttlDays}`);
  if (hm.control.showClaude !== false || hm.variant.showClaude !== false) {
    errors.push('P1 必须保持两臂 showClaude=false，避免混入旧 Claude 底部入口');
  }
  if ((hm.control.mobileTopSlot ?? 'network_boost') !== 'network_boost') {
    errors.push('P1 A 臂（control）mobileTopSlot 必须为 network_boost');
  }
  if (hm.variant.mobileTopSlot !== 'residential') {
    errors.push('P1 B 臂（variant）mobileTopSlot 必须为 residential');
  }
  if (promo.mode !== 'off') {
    errors.push(`P1 运行期间 ipsteady_promo.mode 应保持 off（常驻基线），当前=${promo.mode}`);
  }
  return { valid: errors.length === 0, errors };
}

/** 基于既有线上基线构建 P1（home_mobile r002）原子激活配置（保留 ipsteady_promo 常驻与 claude_desktop，version +1） */
export function buildP1ActivationConfig(
  base: RuntimeExperimentsConfig = buildDefaultRuntimeConfig(),
  options: { nowIso?: string; incrementVersion?: boolean } = {},
): RuntimeExperimentsConfig {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  next.experiments.home_mobile = {
    id: 'home_mobile',
    runId: 'r002',
    mode: 'ab',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: 28,
    control: {
      showClaude: false,
      cta: '检查 Claude 网络环境',
      mobileTopSlot: 'network_boost',
    },
    variant: {
      showClaude: false,
      cta: '检查 Claude 网络环境',
      mobileTopSlot: 'residential',
    },
  };
  return runtimeExperimentsConfigSchema.parse(next);
}


/**
 * 基于既有线上基线构建 P1（手机顶栏「住宅 IP」）收口全量放量配置：
 * - mode=off（停止分流与入组）、control/variant.mobileTopSlot=residential（100% 手机端永久生效）；
 * - 保留 ipsteady_promo 常驻与 claude_desktop，version 自动 +1，支持 Bot 零代码改动安全收口。
 */
export function buildP1ShipConfig(
  base: RuntimeExperimentsConfig = buildDefaultRuntimeConfig(),
  options: { nowIso?: string; incrementVersion?: boolean } = {},
): RuntimeExperimentsConfig {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  next.experiments.home_mobile = {
    id: 'home_mobile',
    runId: 'p1_residential',
    mode: 'off',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: 28,
    control: {
      showClaude: false,
      cta: '检查 Claude 网络环境',
      mobileTopSlot: 'residential',
    },
    variant: {
      showClaude: false,
      cta: '检查 Claude 网络环境',
      mobileTopSlot: 'residential',
    },
  };
  return runtimeExperimentsConfigSchema.parse(next);
}

function collectActiveC1SpecErrors(spec: {
  runId: string;
  enabled: boolean;
  mode: ExperimentMode;
  triggerMode?: IpsteadyTriggerMode;
  trafficPercent: number;
  variantRatio: number;
  ttlDays: number;
  control: {
    visible: boolean;
    href: string;
    headline: string;
    body: string;
    compactBody: string;
    cta: string;
    compactCta: string;
    style?: IpsteadyStyleMode;
    placement?: 'after_card' | 'after_todos';
    copyMode?: 'contextual' | 'static';
    cleanAngle?: 'price' | 'dedicated';
    priceAnchor?: string;
    scenarioOverrides?: Record<string, Record<string, unknown> | undefined>;
    onlyWhenScoreBelow: number;
  };
  variant: {
    visible: boolean;
    href: string;
    headline: string;
    body: string;
    compactBody: string;
    cta: string;
    compactCta: string;
    style?: IpsteadyStyleMode;
    placement?: 'after_card' | 'after_todos';
    copyMode?: 'contextual' | 'static';
    cleanAngle?: 'price' | 'dedicated';
    priceAnchor?: string;
    scenarioOverrides?: Record<string, Record<string, unknown> | undefined>;
    onlyWhenScoreBelow: number;
  };
}): Array<{ path: string[]; message: string }> {
  const errors: Array<{ path: string[]; message: string }> = [];
  if (spec.mode !== 'ab') {
    errors.push({ path: ['mode'], message: '活跃 C1（ai_risk_ab）启用态必须为 mode=ab' });
  }
  if (spec.triggerMode !== 'ai_risk_ab') {
    errors.push({ path: ['triggerMode'], message: '活跃 C1 必须使用 triggerMode=ai_risk_ab' });
  }
  if (spec.trafficPercent !== 100) {
    errors.push({ path: ['trafficPercent'], message: '活跃 C1 必须保持 trafficPercent=100' });
  }
  if (Math.abs(spec.variantRatio - 0.5) > 1e-9) {
    errors.push({ path: ['variantRatio'], message: '活跃 C1 必须保持 50/50（variantRatio=0.5）' });
  }
  if (spec.ttlDays !== 28) {
    errors.push({ path: ['ttlDays'], message: '活跃 C1 必须锁定 ttlDays=28（对齐预注册 672 小时）' });
  }
  if (!spec.control.visible || !spec.variant.visible) {
    errors.push({ path: ['control', 'visible'], message: '活跃 C1 两臂 visible 均必须为 true' });
  }
  if (spec.control.style !== 'responsive' || spec.variant.style !== 'responsive') {
    errors.push({ path: ['variant', 'style'], message: '活跃 C1 两臂均须固定为 style=responsive' });
  }
  if (
    (spec.control.placement ?? 'after_card') !== 'after_card' ||
    (spec.variant.placement ?? 'after_card') !== 'after_card'
  ) {
    errors.push({ path: ['control', 'placement'], message: '活跃 C1 两臂 placement 均须固定为 after_card' });
  }
  if (spec.control.copyMode === 'static' || spec.variant.copyMode === 'static') {
    errors.push({ path: ['control', 'copyMode'], message: '活跃 C1 禁止 copyMode=static' });
  }
  if (spec.control.cleanAngle !== 'price' || spec.variant.cleanAngle !== 'price') {
    errors.push({
      path: ['variant', 'cleanAngle'],
      message: '活跃 C1 两臂均须保持 cleanAngle=price（与全站 v4_price 基线一致）',
    });
  }
  if (spec.control.onlyWhenScoreBelow !== 0 || spec.variant.onlyWhenScoreBelow !== 0) {
    errors.push({ path: ['control', 'onlyWhenScoreBelow'], message: '活跃 C1 onlyWhenScoreBelow 必须为 0' });
  }
  if (spec.control.href !== DEFAULT_IPSTEADY_HREF || spec.variant.href !== DEFAULT_IPSTEADY_HREF) {
    errors.push({ path: ['control', 'href'], message: '活跃 C1 禁止通过臂级 href 覆盖 /use-cases/ai 默认落地页' });
  }
  for (const armName of ['control', 'variant'] as const) {
    const arm = spec[armName];
    for (const f of ['headline', 'body', 'compactBody', 'cta', 'compactCta'] as const) {
      if (arm[f].trim() !== '') {
        errors.push({
          path: [armName, f],
          message: `活跃 C1 禁止通过臂级静态文案 ${f} 覆盖全站文案（须仅通过 variant.scenarioOverrides.ai_risk 改按钮）`,
        });
      }
    }
    const pa = (arm.priceAnchor ?? '').trim();
    if (pa !== '' && !isValidIpsteadyPriceAnchor(pa)) {
      errors.push({
        path: [armName, 'priceAnchor'],
        message: '活跃 C1 priceAnchor 须为正数金额或加经审核渠道优惠枚举',
      });
    }
  }
  if ((spec.control.priceAnchor ?? '').trim() !== (spec.variant.priceAnchor ?? '').trim()) {
    errors.push({ path: ['variant', 'priceAnchor'], message: '活跃 C1 两臂 priceAnchor 必须一致' });
  }
  const cOv = spec.control.scenarioOverrides;
  if (cOv && Object.keys(cOv).length > 0) {
    errors.push({
      path: ['control', 'scenarioOverrides'],
      message: '活跃 C1 A 臂（control）禁止配置 scenarioOverrides（须 100% 保持现有按钮文案）',
    });
  }
  const vOv = spec.variant.scenarioOverrides;
  const vOvKeys = vOv ? Object.keys(vOv) : [];
  if (!vOv || vOvKeys.length !== 1 || vOvKeys[0] !== 'ai_risk' || !vOv.ai_risk) {
    errors.push({
      path: ['variant', 'scenarioOverrides'],
      message: '活跃 C1 B 臂（variant）必须且仅允许配置 scenarioOverrides.ai_risk',
    });
  } else {
    const aiOv = vOv.ai_risk;
    for (const disallowed of ['href', 'headline', 'body', 'compactBody'] as const) {
      if (aiOv[disallowed] !== undefined && String(aiOv[disallowed]).trim() !== '') {
        errors.push({
          path: ['variant', 'scenarioOverrides', 'ai_risk', disallowed],
          message: `活跃 C1 单变量实验禁止覆写 ai_risk.${disallowed}（仅改按钮文案）`,
        });
      }
    }
    if (aiOv.cta !== C1_AI_RISK_VARIANT_CTA) {
      errors.push({
        path: ['variant', 'scenarioOverrides', 'ai_risk', 'cta'],
        message: `活跃 C1 B 臂 cta 必须为「${C1_AI_RISK_VARIANT_CTA}」`,
      });
    }
    if (aiOv.compactCta !== C1_AI_RISK_VARIANT_COMPACT_CTA) {
      errors.push({
        path: ['variant', 'scenarioOverrides', 'ai_risk', 'compactCta'],
        message: `活跃 C1 B 臂 compactCta 必须为「${C1_AI_RISK_VARIANT_COMPACT_CTA}」`,
      });
    }
  }
  return errors;
}

/** 校验给定完整运行时配置是否为合法的活跃 C1（ipsteady_promo r006 / ai_risk_ab）发布快照，并核对全部 3 个 AI 专页按钮文案与落地页 */
export function validateActiveC1ReleaseConfig(cfg: unknown): {
  valid: boolean;
  errors: string[];
  resolvedAiPages: Array<{
    page: IpsteadyAiPromoPage;
    href: AllowedIpsteadyHref;
    controlCta: string;
    controlCompactCta: string;
    variantCta: string;
    variantCompactCta: string;
  }>;
} {
  const errors: string[] = [];
  const parsed = runtimeExperimentsConfigSchema.safeParse(cfg);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`${issue.path.join('.') || 'root'}: ${issue.message}`);
    }
    return { valid: false, errors, resolvedAiPages: [] };
  }
  const promo = parsed.data.experiments.ipsteady_promo;
  if (promo.runId !== 'r006' || !promo.enabled || promo.mode !== 'ab') {
    errors.push('ipsteady_promo 当前未处于活跃 C1（enabled=true, mode=ab, runId=r006）状态');
  } else {
    for (const e of collectActiveC1SpecErrors(promo)) {
      errors.push(`${e.path.join('.')}: ${e.message}`);
    }
  }

  const probeDcReport = {
    ip: '198.51.100.20',
    ipVersion: 4,
    isPrivate: false,
    queriedAt: '2026-12-25T01:00:00.000Z',
    ipType: 'datacenter',
    ipTypeConfidence: 'high',
    ipTypeLabel: '机房 IP',
    geo: {
      primary: { countryCode: 'US', countryName: '美国', region: 'CA', city: 'LA' },
      sources: [],
      consistent: true,
      discrepancies: [],
    },
    asn: { asn: 14061, org: 'DigitalOcean', type: 'hosting' },
    dnsbl: { checked: 0, listed: 0, listings: [], status: 'clean' },
    flags: {
      isProxy: false,
      isVpn: false,
      isTor: false,
      isDatacenter: true,
      isAbuser: false,
      isBogon: false,
      isMobile: false,
      isSatellite: false,
      blacklistHitCount: 0,
    },
    score: { value: 62, grade: 'C', label: '中等', tone: 'tier3', summary: 'dc', breakdown: [] },
    dataFreshness: { degraded: false, sources: [] },
  } as unknown as IpReport;
  const probeAiAssessment = {
    score: 62,
    tier: 'moderate',
    factors: [{ id: 'dc', category: 'ip', impact: -25, label: '机房段' }],
    checks: [],
    priorityActions: [],
  } as unknown as Parameters<typeof resolveIpsteadyPromoDecision>[0]['aiAssessment'];

  const resolvedAiPages: Array<{
    page: IpsteadyAiPromoPage;
    href: AllowedIpsteadyHref;
    controlCta: string;
    controlCompactCta: string;
    variantCta: string;
    variantCompactCta: string;
  }> = [];

  for (const page of IPSTEADY_AI_PROMO_PAGES) {
    const ctx = {
      page,
      mode: 'self' as const,
      report: probeDcReport,
      aiAssessment: probeAiAssessment,
    };
    const cDec = resolveIpsteadyPromoDecision(ctx, {
      cleanAngle: promo.control.cleanAngle ?? 'price',
      priceAnchor: promo.control.priceAnchor,
      scenarioOverrides: promo.control.scenarioOverrides,
    });
    const vDec = resolveIpsteadyPromoDecision(ctx, {
      cleanAngle: promo.variant.cleanAngle ?? 'price',
      priceAnchor: promo.variant.priceAnchor,
      scenarioOverrides: promo.variant.scenarioOverrides,
    });
    const expectedHref: AllowedIpsteadyHref = 'https://ipsteady.com/use-cases/ai?c=ipqc';
    if (cDec.scenarioId !== 'ai_risk' || vDec.scenarioId !== 'ai_risk') {
      errors.push(`${page} 探测样本未命中 ai_risk`);
    }
    if (cDec.href !== expectedHref || vDec.href !== expectedHref) {
      errors.push(`${page} 落地页不匹配预期 ${expectedHref}`);
    }
    if (cDec.headline !== vDec.headline || cDec.body !== vDec.body || cDec.compactBody !== vDec.compactBody) {
      errors.push(`${page} 两臂标题或正文不一致，违反单变量仅改按钮约束`);
    }
    if (vDec.cta !== C1_AI_RISK_VARIANT_CTA || vDec.compactCta !== C1_AI_RISK_VARIANT_COMPACT_CTA) {
      errors.push(`${page} B 臂按钮解析值不符合 C1 规格`);
    }
    resolvedAiPages.push({
      page,
      href: vDec.href,
      controlCta: cDec.cta,
      controlCompactCta: cDec.compactCta,
      variantCta: vDec.cta,
      variantCompactCta: vDec.compactCta,
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    resolvedAiPages,
  };
}

/**
 * 基于既有线上基线构建 C1（ipsteady_promo r006 / ai_risk_ab）原子激活配置：
 * - 仅 /claude、/chatgpt、/gemini 命中 ai_risk 时 50/50 对照按钮文案；
 * - 全站其余页面与非 ai_risk 场景通过 V4_PRICE_BASELINE_PROMO_PARAMS 100% 维持 v4_price 响应式常驻广告。
 */
export function buildC1ActivationConfig(
  base: RuntimeExperimentsConfig = buildDefaultRuntimeConfig(),
  options: { nowIso?: string; priceAnchor?: string; incrementVersion?: boolean } = {},
): RuntimeExperimentsConfig {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  const rawPriceAnchor = options.priceAnchor?.trim() || '';
  const priceAnchor =
    rawPriceAnchor && isValidIpsteadyPriceAnchor(rawPriceAnchor)
      ? rawPriceAnchor
      : DEFAULT_IPSTEADY_PRICE_ANCHOR;
  if (rawPriceAnchor && !isValidIpsteadyPriceAnchor(rawPriceAnchor)) {
    throw new Error('C1 priceAnchor 须为正数金额 `$X.XX/月起` 或加经审核渠道优惠枚举');
  }
  next.experiments.ipsteady_promo = {
    id: 'ipsteady_promo',
    enabled: true,
    runId: 'r006',
    mode: 'ab',
    triggerMode: 'ai_risk_ab',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: 28,
    control: {
      visible: true,
      href: DEFAULT_IPSTEADY_HREF,
      style: 'responsive',
      placement: 'after_card',
      copyMode: 'contextual',
      cleanAngle: 'price',
      priceAnchor,
      headline: '',
      body: '',
      compactBody: '',
      cta: '',
      compactCta: '',
      onlyWhenScoreBelow: 0,
    },
    variant: {
      visible: true,
      href: DEFAULT_IPSTEADY_HREF,
      style: 'responsive',
      placement: 'after_card',
      copyMode: 'contextual',
      cleanAngle: 'price',
      priceAnchor,
      scenarioOverrides: {
        ai_risk: {
          cta: C1_AI_RISK_VARIANT_CTA,
          compactCta: C1_AI_RISK_VARIANT_COMPACT_CTA,
        },
      },
      headline: '',
      body: '',
      compactBody: '',
      cta: '',
      compactCta: '',
      onlyWhenScoreBelow: 0,
    },
  };
  return runtimeExperimentsConfigSchema.parse(next);
}

/**
 * C1 胜出收口零代码永久放量配置：
 * - mode=off（停止分流与入组）、enabled=true、triggerMode='all'、runId='v5_ai_cta'；
 * - 全站保持 v4_price 响应式常驻广告，且 ai_risk 场景永久使用「查看 AI 线路选型表 / 看线路选型」。
 */
export function buildC1ShipConfig(
  base: RuntimeExperimentsConfig = buildDefaultRuntimeConfig(),
  options: { nowIso?: string; priceAnchor?: string; incrementVersion?: boolean } = {},
): RuntimeExperimentsConfig {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  const rawPriceAnchor = options.priceAnchor?.trim() || '';
  const priceAnchor =
    rawPriceAnchor && isValidIpsteadyPriceAnchor(rawPriceAnchor)
      ? rawPriceAnchor
      : DEFAULT_IPSTEADY_PRICE_ANCHOR;
  if (rawPriceAnchor && !isValidIpsteadyPriceAnchor(rawPriceAnchor)) {
    throw new Error('ship-c1 priceAnchor 须为正数金额 `$X.XX/月起` 或加经审核渠道优惠枚举');
  }
  const shippedArm: IpsteadyPromoArmParams = {
    visible: true,
    href: DEFAULT_IPSTEADY_HREF,
    style: 'responsive',
    placement: 'after_card',
    copyMode: 'contextual',
    cleanAngle: 'price',
    priceAnchor,
    scenarioOverrides: {
      ai_risk: {
        cta: C1_AI_RISK_VARIANT_CTA,
        compactCta: C1_AI_RISK_VARIANT_COMPACT_CTA,
      },
    },
    headline: '',
    body: '',
    compactBody: '',
    cta: '',
    compactCta: '',
    onlyWhenScoreBelow: 0,
  };
  next.experiments.ipsteady_promo = {
    id: 'ipsteady_promo',
    enabled: true,
    runId: 'v5_ai_cta',
    mode: 'off',
    triggerMode: 'all',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: 28,
    control: structuredClone(shippedArm),
    variant: structuredClone(shippedArm),
  };
  return runtimeExperimentsConfigSchema.parse(next);
}

/**
 * C1 未通过或止损回退原版配置：
 * - 切回全站 v4_price 清爽响应式常驻基线（mode='off', enabled=true, triggerMode='all', runId='v4_price'）；
 * - 清除 ai_risk 按钮覆写，确保 ipsteady_promo 绝不被误关。
 */
export function buildV4PriceBaselineConfig(
  base: RuntimeExperimentsConfig = buildDefaultRuntimeConfig(),
  options: { nowIso?: string; priceAnchor?: string; incrementVersion?: boolean } = {},
): RuntimeExperimentsConfig {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  const rawPriceAnchor = options.priceAnchor?.trim() || '';
  const priceAnchor =
    rawPriceAnchor && isValidIpsteadyPriceAnchor(rawPriceAnchor)
      ? rawPriceAnchor
      : DEFAULT_IPSTEADY_PRICE_ANCHOR;
  if (rawPriceAnchor && !isValidIpsteadyPriceAnchor(rawPriceAnchor)) {
    throw new Error('v4_price priceAnchor 须为正数金额 `$X.XX/月起` 或加经审核渠道优惠枚举');
  }
  const baselineArm: IpsteadyPromoArmParams = {
    visible: true,
    href: DEFAULT_IPSTEADY_HREF,
    style: 'responsive',
    placement: 'after_card',
    copyMode: 'contextual',
    cleanAngle: 'price',
    priceAnchor,
    headline: '',
    body: '',
    compactBody: '',
    cta: '',
    compactCta: '',
    onlyWhenScoreBelow: 0,
  };
  next.experiments.ipsteady_promo = {
    id: 'ipsteady_promo',
    enabled: true,
    runId: 'v4_price',
    mode: 'off',
    triggerMode: 'all',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: 28,
    control: structuredClone(baselineArm),
    variant: structuredClone(baselineArm),
  };
  return runtimeExperimentsConfigSchema.parse(next);
}

/** 构造默认关闭态 home_baseline（仅用于浏览器本地降级或初始化原生 v2 文件，严禁在服务端对 v1 盘伪补下发给管理端） */
export function buildDefaultHomeBaselineSpec(): HomeBaselineSpec {
  return {
    id: 'home_baseline',
    runId: '',
    mode: 'off',
    phase: 'recruiting',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: 30,
    control: { autoSaveBaseline: false },
    variant: { autoSaveBaseline: true },
  };
}

export function buildDefaultRuntimeV2Config(): RuntimeExperimentsV2Config {
  const base = buildDefaultRuntimeConfig();
  return runtimeExperimentsV2ConfigSchema.parse({
    ...base,
    experiments: {
      ...base.experiments,
      home_baseline: buildDefaultHomeBaselineSpec(),
    },
  });
}

/** 将 v2 配置安全投影为严格 3 项 v1 响应（供旧网页 /api/experiments 及旧服回滚垫使用） */
export function projectV2ToV1Config(
  cfg: RuntimeExperimentsConfig | RuntimeExperimentsV2Config,
): RuntimeExperimentsConfig {
  return runtimeExperimentsConfigSchema.parse({
    version: cfg.version,
    updatedAt: cfg.updatedAt,
    experiments: {
      home_mobile: structuredClone(cfg.experiments.home_mobile),
      claude_desktop: structuredClone(cfg.experiments.claude_desktop),
      ipsteady_promo: structuredClone(cfg.experiments.ipsteady_promo),
    },
  });
}

/** 浏览器展示端本地升级辅助：仅在前端收到 v1 响应时在本地补齐 home_baseline=off */
export function hydrateV2ConfigForBrowser(
  res: RuntimeExperimentsV2Response | RuntimeExperimentsConfig,
): RuntimeExperimentsV2Config {
  if ('sourceSchemaVersion' in res) {
    if (res.sourceSchemaVersion === 'v2') {
      const { sourceSchemaVersion: _ignored, ...rest } = res;
      return runtimeExperimentsV2ConfigSchema.parse(rest);
    }
    const { sourceSchemaVersion: _ignored, ...rest } = res;
    return runtimeExperimentsV2ConfigSchema.parse({
      ...rest,
      experiments: {
        ...rest.experiments,
        home_baseline: buildDefaultHomeBaselineSpec(),
      },
    });
  }
  return runtimeExperimentsV2ConfigSchema.parse({
    ...res,
    experiments: {
      ...res.experiments,
      home_baseline: buildDefaultHomeBaselineSpec(),
    },
  });
}

/** 校验 C1 与 L1 单槽双互斥，以及 C1 4 条件独立收口要求 */
export function validateCrossExperimentExclusivity(
  cfg: RuntimeExperimentsV2Config,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const promo = cfg.experiments.ipsteady_promo;
  const baseline = cfg.experiments.home_baseline;
  if (promo.mode !== 'off' && baseline.mode !== 'off') {
    errors.push('禁止 ipsteady_promo（C1）与 home_baseline（L1）同时激活（含 aa/ab/followup_only）');
  }
  if (baseline.mode !== 'off') {
    if (promo.mode !== 'off') {
      errors.push('启用 L1 前，ipsteady_promo.mode 必须为 off');
    }
    if (promo.enabled && promo.triggerMode === 'ai_risk_ab') {
      errors.push('C1 收口未完成：禁止在 triggerMode=ai_risk_ab 时启用 L1（会隐藏 AI 页广告）');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** 校验 L1（home_baseline）激活与随访发布的完整发布门禁（含 C1 4 条件收口校验与 r+数字批次规范） */
export function validateActiveL1ReleaseConfig(
  cfg: unknown,
  options: { expectedMode?: 'aa' | 'ab'; requireActivePromoBaseline?: boolean } = {},
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const parsed = runtimeExperimentsV2ConfigSchema.safeParse(cfg);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
    };
  }
  const data = parsed.data;
  const excl = validateCrossExperimentExclusivity(data);
  errors.push(...excl.errors);

  const promo = data.experiments.ipsteady_promo;
  const requirePromo = options.requireActivePromoBaseline !== false;
  if (requirePromo) {
    if (
      promo.enabled !== true ||
      promo.mode !== 'off' ||
      promo.triggerMode !== 'all' ||
      promo.control.visible !== true ||
      promo.variant.visible !== true
    ) {
      errors.push(
        '启动 L1 前必须确认 C1 已按 4 条件独立收口：ipsteady_promo 须满足 enabled=true, mode=off, triggerMode=all, visible=true',
      );
    }
  }

  const hb = data.experiments.home_baseline;
  if (hb.mode === 'off') {
    errors.push('home_baseline.mode 为 off，非活跃 L1 配置');
  }
  if (options.expectedMode && hb.mode !== options.expectedMode) {
    errors.push(`home_baseline.mode 预期为 ${options.expectedMode}，实际为 ${hb.mode}`);
  }
  if (!/^r\d+$/.test(hb.runId)) {
    errors.push(`home_baseline.runId 必须符合正式 r+数字 规范（如 r001/r002），当前为 ${hb.runId || '空'}`);
  }
  if (hb.ttlDays < 16) {
    errors.push(`home_baseline.ttlDays 至少需覆盖招募 + D8 随访 + 24h 对账（>= 16 天），当前为 ${hb.ttlDays}`);
  }
  if (hb.recruitStartDay && hb.recruitEndDay) {
    const startMs = Date.parse(`${hb.recruitStartDay}T00:00:00+08:00`);
    const endMs = Date.parse(`${hb.recruitEndDay}T00:00:00+08:00`);
    const recruitDays = Math.round((endMs - startMs) / 86_400_000) + 1;
    if (hb.mode === 'ab' && recruitDays < 7) {
      errors.push(`正式 A/B 招募至少完整覆盖 7 个上海自然日，当前仅 ${recruitDays} 天`);
    }
    const requiredTtlDays = recruitDays + 9; // 192h (8d) + 24h (1d)
    if (hb.ttlDays < requiredTtlDays) {
      errors.push(`home_baseline.ttlDays (${hb.ttlDays}) 小于 recruitDays(${recruitDays}) + 9 天安全下限`);
    }
  }
  if (hb.mode === 'aa' && (hb.control.autoSaveBaseline || hb.variant.autoSaveBaseline)) {
    errors.push('A/A 批次两臂均严禁自动保存对照快照');
  }
  if (hb.mode === 'ab' && (hb.control.autoSaveBaseline !== false || hb.variant.autoSaveBaseline !== true)) {
    errors.push('A/B 批次必须锁定 control.autoSaveBaseline=false、variant.autoSaveBaseline=true');
  }

  return { valid: errors.length === 0, errors };
}

export function buildHomeBaselineAaConfig(
  base: RuntimeExperimentsV2Config,
  options: {
    runId?: string;
    recruitStartDay?: string;
    recruitEndDay?: string;
    ttlDays?: number;
    nowIso?: string;
    incrementVersion?: boolean;
  } = {},
): RuntimeExperimentsV2Config {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  next.experiments.home_baseline = {
    id: 'home_baseline',
    runId: options.runId ?? 'r001',
    mode: 'aa',
    phase: 'recruiting',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: options.ttlDays ?? 21,
    ...(options.recruitStartDay ? { recruitStartDay: options.recruitStartDay } : {}),
    ...(options.recruitEndDay ? { recruitEndDay: options.recruitEndDay } : {}),
    control: { autoSaveBaseline: false },
    variant: { autoSaveBaseline: false },
  };
  return runtimeExperimentsV2ConfigSchema.parse(next);
}

export function buildHomeBaselineAbConfig(
  base: RuntimeExperimentsV2Config,
  options: {
    runId?: string;
    recruitStartDay?: string;
    recruitEndDay?: string;
    ttlDays?: number;
    nowIso?: string;
    incrementVersion?: boolean;
  } = {},
): RuntimeExperimentsV2Config {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  next.experiments.home_baseline = {
    id: 'home_baseline',
    runId: options.runId ?? 'r002',
    mode: 'ab',
    phase: 'recruiting',
    trafficPercent: 100,
    variantRatio: 0.5,
    ttlDays: options.ttlDays ?? 28,
    ...(options.recruitStartDay ? { recruitStartDay: options.recruitStartDay } : {}),
    ...(options.recruitEndDay ? { recruitEndDay: options.recruitEndDay } : {}),
    control: { autoSaveBaseline: false },
    variant: { autoSaveBaseline: true },
  };
  return runtimeExperimentsV2ConfigSchema.parse(next);
}

export function buildHomeBaselinePhaseConfig(
  base: RuntimeExperimentsV2Config,
  phase: HomeBaselinePhase,
  options: { nowIso?: string; incrementVersion?: boolean } = {},
): RuntimeExperimentsV2Config {
  const next = structuredClone(base);
  next.version = options.incrementVersion === false ? base.version : base.version + 1;
  next.updatedAt = options.nowIso ?? new Date().toISOString();
  next.experiments.home_baseline = {
    ...next.experiments.home_baseline,
    phase,
  };
  return runtimeExperimentsV2ConfigSchema.parse(next);
}
