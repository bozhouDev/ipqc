/**
 * 商业变现实验独立 v3 配置 Schema（promo-ab-v3）。
 *
 * 设计约束（闭环 Codex P0-5 / P0-7 / P0-8 / P1-1 / P1-3）：
 * - 与既有 v1（3 项）与 v2（含 home_baseline L1）完全物理隔离，绝不污染旧盘或旧 API；
 * - 统一 6 字段 armSpec，强约束 `aa` 必须两臂 6 项全基线，`ab` 必须按 experimentId 严格互斥精确匹配；
 * - 杜绝复用 `scannable_terms` 当位置开关，杜绝混搭与同错。
 */

import { z } from 'zod';

export const PROMO_AB_SCHEMA_VERSION = 'promo-ab-v3' as const;
export const MAX_PROMO_AB_CONFIG_BYTES = 16_384;

export const PROMO_AB_EXPERIMENT_IDS = [
  'promo_big_swing',
  'promo_cta_ui',
  'promo_home_slot',
  'promo_offer_non_ai',
  'promo_offer_ai',
] as const;

export type PromoAbExperimentId = (typeof PROMO_AB_EXPERIMENT_IDS)[number];
export type PromoAbMode = 'off' | 'aa' | 'ab';
export type PromoAbPhase = 'recruiting' | 'followup_only' | 'reconciling';
export type PromoAbCtaEmphasis = 'default' | 'solid_accent';
export type PromoAbPriceBadge = 'off' | 'usd_pill';
export type PromoAbCopyLayout = 'legacy' | 'scannable_terms' | 'offer_receipt';
export type PromoAbIssueOfferMode = 'legacy' | 'pricing_direct_non_ai' | 'contextual_non_ai';
export type PromoAbAiOfferMode = 'legacy' | 'ai_selection';
export type PromoAbHomeSlotMode = 'legacy' | 'after_todos_minimal';

const SAFE_RUN_ID_RE = /^r\d{3}$/;
const STRICT_DAY_RE = /^20\d{2}-\d{2}-\d{2}$/;

export function isValidStrictPromoAbDay(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !STRICT_DAY_RE.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const promoAbArmSpecSchema = z
  .object({
    ctaEmphasis: z.enum(['default', 'solid_accent']),
    priceBadge: z.enum(['off', 'usd_pill']).default('off'),
    copyLayout: z.enum(['legacy', 'scannable_terms', 'offer_receipt']).default('legacy'),
    issueOfferMode: z
      .enum(['legacy', 'pricing_direct_non_ai', 'contextual_non_ai'])
      .default('legacy'),
    aiOfferMode: z.enum(['legacy', 'ai_selection']).default('legacy'),
    homeSlotMode: z.enum(['legacy', 'after_todos_minimal']).default('legacy'),
  })
  .strict();

export type PromoAbArmSpec = z.infer<typeof promoAbArmSpecSchema>;

export const DEFAULT_PROMO_AB_ARM_SPEC: PromoAbArmSpec = Object.freeze({
  ctaEmphasis: 'default',
  priceBadge: 'off',
  copyLayout: 'legacy',
  issueOfferMode: 'legacy',
  aiOfferMode: 'legacy',
  homeSlotMode: 'legacy',
});

export const CTA_UI_VARIANT_ARM_SPEC: PromoAbArmSpec = Object.freeze({
  ...DEFAULT_PROMO_AB_ARM_SPEC,
  ctaEmphasis: 'solid_accent',
});

export const BIG_SWING_VARIANT_ARM_SPEC: PromoAbArmSpec = Object.freeze({
  ctaEmphasis: 'solid_accent',
  priceBadge: 'usd_pill',
  copyLayout: 'scannable_terms',
  issueOfferMode: 'pricing_direct_non_ai',
  aiOfferMode: 'legacy',
  homeSlotMode: 'legacy',
});

export const HOME_SLOT_VARIANT_ARM_SPEC: PromoAbArmSpec = Object.freeze({
  ...DEFAULT_PROMO_AB_ARM_SPEC,
  homeSlotMode: 'after_todos_minimal',
});

export const OFFER_AI_VARIANT_ARM_SPEC: PromoAbArmSpec = Object.freeze({
  ...DEFAULT_PROMO_AB_ARM_SPEC,
  aiOfferMode: 'ai_selection',
});

export const OFFER_NON_AI_VARIANT_ARM_SPEC: PromoAbArmSpec = Object.freeze({
  ctaEmphasis: 'solid_accent',
  priceBadge: 'usd_pill',
  copyLayout: 'offer_receipt',
  issueOfferMode: 'contextual_non_ai',
  aiOfferMode: 'legacy',
  homeSlotMode: 'legacy',
});

const AB_VARIANT_SPEC_BY_EXPERIMENT: Record<PromoAbExperimentId, PromoAbArmSpec> = {
  promo_cta_ui: CTA_UI_VARIANT_ARM_SPEC,
  promo_big_swing: BIG_SWING_VARIANT_ARM_SPEC,
  promo_home_slot: HOME_SLOT_VARIANT_ARM_SPEC,
  promo_offer_ai: OFFER_AI_VARIANT_ARM_SPEC,
  promo_offer_non_ai: OFFER_NON_AI_VARIANT_ARM_SPEC,
};

function exactMatchArmSpec(arm: PromoAbArmSpec, expected: PromoAbArmSpec): boolean {
  return (
    arm.ctaEmphasis === expected.ctaEmphasis &&
    arm.priceBadge === expected.priceBadge &&
    arm.copyLayout === expected.copyLayout &&
    arm.issueOfferMode === expected.issueOfferMode &&
    arm.aiOfferMode === expected.aiOfferMode &&
    arm.homeSlotMode === expected.homeSlotMode
  );
}

export const promoAbActiveExperimentSchema = z
  .object({
    experimentId: z.enum(PROMO_AB_EXPERIMENT_IDS),
    runId: z.string().regex(SAFE_RUN_ID_RE, 'runId 必须符合 r+三位数字 规范（如 r001）'),
    mode: z.enum(['off', 'aa', 'ab']),
    phase: z.enum(['recruiting', 'followup_only', 'reconciling']),
    recruitStartDay: z
      .string()
      .refine(isValidStrictPromoAbDay, 'recruitStartDay 必须为合法 YYYY-MM-DD 日期'),
    recruitEndDay: z
      .string()
      .refine(isValidStrictPromoAbDay, 'recruitEndDay 必须为合法 YYYY-MM-DD 日期'),
    attributionWindowMinutes: z.literal(60),
    variantRatio: z.number().gt(0).lt(1).default(0.5),
    ttlDays: z.number().int().min(1).max(30).default(14),
    excludeActiveL1Cohort: z.boolean().default(true),
    control: promoAbArmSpecSchema,
    variant: promoAbArmSpecSchema,
  })
  .strict()
  .superRefine((exp, ctx) => {
    if (exp.recruitEndDay < exp.recruitStartDay) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recruitEndDay'],
        message: 'recruitEndDay 必须 >= recruitStartDay',
      });
    }
    if (exp.mode === 'aa') {
      if (
        !exactMatchArmSpec(exp.control, DEFAULT_PROMO_AB_ARM_SPEC) ||
        !exactMatchArmSpec(exp.variant, DEFAULT_PROMO_AB_ARM_SPEC)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variant'],
          message:
            '同构 A/A 模式要求两臂 6 项开关均严格为基线默认（default/off/legacy/legacy/legacy/legacy）',
        });
      }
      return;
    }
    if (exp.mode === 'ab') {
      const expectedVariant = AB_VARIANT_SPEC_BY_EXPERIMENT[exp.experimentId];
      if (!exactMatchArmSpec(exp.control, DEFAULT_PROMO_AB_ARM_SPEC)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['control'],
          message: `${exp.experimentId} 在 ab 模式要求 control 6 项开关全部为基线默认`,
        });
      }
      if (!exactMatchArmSpec(exp.variant, expectedVariant)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variant'],
          message: `${exp.experimentId} 在 ab 模式要求 variant 严格匹配该实验唯一允许的 6 字段组合`,
        });
      }
    }
  });

export type PromoAbActiveExperiment = z.infer<typeof promoAbActiveExperimentSchema>;

export const promoAbV3ConfigSchema = z
  .object({
    schemaVersion: z.literal(PROMO_AB_SCHEMA_VERSION),
    version: z.number().int().min(1),
    updatedAt: z.string().min(1).max(64),
    enabled: z.boolean(),
    baseV2Version: z.number().int().min(1).nullable().optional(),
    active: promoAbActiveExperimentSchema.nullable(),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    if (cfg.enabled && cfg.active && cfg.active.mode === 'ab') {
      if (exactMatchArmSpec(cfg.active.control, cfg.active.variant)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['active', 'variant'],
          message: 'enabled=true 且 mode=ab 时两臂配置必须互异',
        });
      }
    }
  });

export type PromoAbV3Config = z.infer<typeof promoAbV3ConfigSchema>;

export const promoAbV3ApiResponseSchema = z
  .object({
    ok: z.literal(true),
    protocolVersion: z.literal(PROMO_AB_SCHEMA_VERSION),
    source: z.enum(['default', 'override']),
    baseV2Version: z.number().int().min(1).nullable(),
    config: promoAbV3ConfigSchema,
  })
  .strict();

export type PromoAbV3ApiResponse = z.infer<typeof promoAbV3ApiResponseSchema>;

export function formatPromoAbExperimentKey(
  experimentId: PromoAbExperimentId,
  mode: Exclude<PromoAbMode, 'off'>,
  runId: string,
): string {
  return `${experimentId}_${mode}_${runId.trim()}`;
}

export function buildDefaultPromoAbV3Config(): PromoAbV3Config {
  return {
    schemaVersion: PROMO_AB_SCHEMA_VERSION,
    version: 1,
    updatedAt: '2026-12-30T00:00:00.000Z',
    enabled: false,
    baseV2Version: null,
    active: null,
  };
}

export interface BuildPromoAbConfigOptions {
  mode: 'aa' | 'ab';
  runId: string;
  recruitStartDay: string;
  recruitEndDay: string;
  phase?: PromoAbPhase;
  excludeActiveL1Cohort?: boolean;
  version?: number;
  baseV2Version?: number | null;
  ttlDays?: number;
  variantRatio?: number;
  updatedAt?: string;
}

function buildPromoAbExperimentConfig(
  experimentId: PromoAbExperimentId,
  options: BuildPromoAbConfigOptions,
): PromoAbV3Config {
  const isAb = options.mode === 'ab';
  return promoAbV3ConfigSchema.parse({
    schemaVersion: PROMO_AB_SCHEMA_VERSION,
    version: options.version ?? 1,
    updatedAt: options.updatedAt ?? new Date().toISOString(),
    enabled: true,
    baseV2Version: options.baseV2Version ?? null,
    active: {
      experimentId,
      runId: options.runId,
      mode: options.mode,
      phase: options.phase ?? 'recruiting',
      recruitStartDay: options.recruitStartDay,
      recruitEndDay: options.recruitEndDay,
      attributionWindowMinutes: 60,
      variantRatio: options.variantRatio ?? 0.5,
      ttlDays: options.ttlDays ?? 14,
      excludeActiveL1Cohort: options.excludeActiveL1Cohort ?? true,
      control: { ...DEFAULT_PROMO_AB_ARM_SPEC },
      variant: isAb
        ? { ...AB_VARIANT_SPEC_BY_EXPERIMENT[experimentId] }
        : { ...DEFAULT_PROMO_AB_ARM_SPEC },
    },
  });
}

export function buildPromoCtaUiConfig(options: BuildPromoAbConfigOptions): PromoAbV3Config {
  return buildPromoAbExperimentConfig('promo_cta_ui', options);
}

export function buildPromoBigSwingConfig(options: BuildPromoAbConfigOptions): PromoAbV3Config {
  return buildPromoAbExperimentConfig('promo_big_swing', options);
}

export function buildPromoHomeSlotConfig(options: BuildPromoAbConfigOptions): PromoAbV3Config {
  return buildPromoAbExperimentConfig('promo_home_slot', options);
}

export function buildPromoOfferAiConfig(options: BuildPromoAbConfigOptions): PromoAbV3Config {
  return buildPromoAbExperimentConfig('promo_offer_ai', options);
}

export function buildPromoOfferNonAiConfig(options: BuildPromoAbConfigOptions): PromoAbV3Config {
  return buildPromoAbExperimentConfig('promo_offer_non_ai', options);
}

export function buildDisabledPromoAbV3Config(options: {
  version: number;
  baseV2Version?: number | null;
  updatedAt?: string;
}): PromoAbV3Config {
  return promoAbV3ConfigSchema.parse({
    schemaVersion: PROMO_AB_SCHEMA_VERSION,
    version: options.version,
    updatedAt: options.updatedAt ?? new Date().toISOString(),
    enabled: false,
    baseV2Version: options.baseV2Version ?? null,
    active: null,
  });
}

export type LocalPromoAbPreviewToken =
  | 'control'
  | 'variant'
  | 'big_swing_a'
  | 'big_swing_b'
  | 'home_slot_a'
  | 'home_slot_b'
  | 'offer_ai_a'
  | 'offer_ai_b'
  | 'offer_non_ai_a'
  | 'offer_non_ai_b';

export interface ParsedLocalPromoAbPreview {
  token: LocalPromoAbPreviewToken;
  experimentId: PromoAbExperimentId;
  arm: 'control' | 'variant';
  armSpec: PromoAbArmSpec;
}

const LOCAL_PREVIEW_MAP: Record<
  LocalPromoAbPreviewToken,
  Omit<ParsedLocalPromoAbPreview, 'token'>
> = {
  control: {
    experimentId: 'promo_big_swing',
    arm: 'control',
    armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
  },
  variant: {
    experimentId: 'promo_big_swing',
    arm: 'variant',
    armSpec: BIG_SWING_VARIANT_ARM_SPEC,
  },
  big_swing_a: {
    experimentId: 'promo_big_swing',
    arm: 'control',
    armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
  },
  big_swing_b: {
    experimentId: 'promo_big_swing',
    arm: 'variant',
    armSpec: BIG_SWING_VARIANT_ARM_SPEC,
  },
  home_slot_a: {
    experimentId: 'promo_home_slot',
    arm: 'control',
    armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
  },
  home_slot_b: {
    experimentId: 'promo_home_slot',
    arm: 'variant',
    armSpec: HOME_SLOT_VARIANT_ARM_SPEC,
  },
  offer_ai_a: {
    experimentId: 'promo_offer_ai',
    arm: 'control',
    armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
  },
  offer_ai_b: {
    experimentId: 'promo_offer_ai',
    arm: 'variant',
    armSpec: OFFER_AI_VARIANT_ARM_SPEC,
  },
  offer_non_ai_a: {
    experimentId: 'promo_offer_non_ai',
    arm: 'control',
    armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
  },
  offer_non_ai_b: {
    experimentId: 'promo_offer_non_ai',
    arm: 'variant',
    armSpec: OFFER_NON_AI_VARIANT_ARM_SPEC,
  },
};

/**
 * 纯函数解析 URL 查询串中的 `preview_promo_ab` 本地开发预览参数：
 * - 严格拒绝重复或未知参数，防止歧义；
 * - 调用方必须额外验证 `NODE_ENV === 'development'` 与 `localhost`/`127.0.0.1`。
 */
export function parseLocalPromoAbPreview(search: string): ParsedLocalPromoAbPreview | null {
  try {
    const params = new URLSearchParams(search);
    const values = params.getAll('preview_promo_ab');
    if (values.length !== 1) return null;
    const token = values[0]?.trim() as LocalPromoAbPreviewToken;
    if (!Object.prototype.hasOwnProperty.call(LOCAL_PREVIEW_MAP, token)) return null;
    return { token, ...LOCAL_PREVIEW_MAP[token] };
  } catch {
    return null;
  }
}

/** 仅在本地开发环境（development + localhost/127.0.0.1）读取 `preview_promo_ab` */
export function readLocalDevPromoAbPreview(): ParsedLocalPromoAbPreview | null {
  if (process.env.NODE_ENV !== 'development' || typeof window === 'undefined') {
    return null;
  }
  if (!['localhost', '127.0.0.1'].includes(window.location.hostname)) {
    return null;
  }
  return parseLocalPromoAbPreview(window.location.search);
}
