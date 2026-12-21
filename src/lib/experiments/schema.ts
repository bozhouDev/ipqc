import { z } from 'zod';
import {
  ALLOWED_IPSTEADY_HREFS,
  DEFAULT_IPSTEADY_PRICE_ANCHOR,
} from '@/lib/promo/ipsteady-scenarios';

export const EXPERIMENT_TEST_IDS = [
  'home_mobile',
  'claude_desktop',
  'ipsteady_promo',
] as const;

export type ExperimentTestId = (typeof EXPERIMENT_TEST_IDS)[number];
export type ExperimentMode = 'off' | 'aa' | 'ab';
export type ExperimentParamScalar = string | number | boolean;
export type ExperimentArmParams = Record<string, unknown>;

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

const ipsteadyPromoArmSchema = z
  .object({
    visible: z.boolean(),
    href: ipsteadyHrefSchema,
    headline: safeTextSchema,
    body: safeTextSchema,
    compactBody: safeTextSchema,
    cta: safeTextSchema,
    compactCta: safeTextSchema,
    style: z.enum(['card', 'compact']).optional(),
    placement: z.enum(['after_card', 'after_todos']).optional(),
    copyMode: z.enum(['contextual', 'static']).optional(),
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
    triggerMode: z.enum(['issue_only', 'all']).optional(),
  })
  .strict();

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

export type HomeMobileArmParams = z.infer<typeof homeMobileArmSchema>;
export type ClaudeDesktopArmParams = z.infer<typeof claudeDesktopArmSchema>;
export type IpsteadyPromoArmParams = z.infer<typeof ipsteadyPromoArmSchema>;
export type RuntimeExperimentsConfig = z.infer<typeof runtimeExperimentsConfigSchema>;
export type RuntimeExperimentSpec =
  | z.infer<typeof homeMobileSpecSchema>
  | z.infer<typeof claudeDesktopSpecSchema>
  | z.infer<typeof ipsteadyPromoSpecSchema>;

function parseEnvMode(raw: string | undefined): ExperimentMode {
  return raw === 'aa' || raw === 'ab' ? raw : 'off';
}

/**
 * 构建内置默认实验配置：
 * - 必须使用静态字面量引用 process.env.NEXT_PUBLIC_* 与 *_BUILD，确保 Next.js 客户端与服务端产物都能在构建期正确内联（回应 P0-06）
 * - 将稳稳 IP 总开关 enabled 与实验分流 mode 分离，支持秒级关闭推广或独立开测 AB
 */
export function buildDefaultRuntimeConfig(): RuntimeExperimentsConfig {
  const homeRaw =
    process.env.NEXT_PUBLIC_HOME_ENTRY_TRIAL || process.env.HOME_ENTRY_TRIAL_BUILD;
  const claudeRaw =
    process.env.NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL || process.env.CLAUDE_ENTRY_TRIAL_BUILD;

  return {
    version: 1,
    updatedAt: '2026-12-20T00:00:00Z',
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
        enabled: true,
        runId: 'r002',
        mode: 'ab',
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
          visible: true,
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
