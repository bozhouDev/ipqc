import { egressFields } from './egress-fields.mjs';

/** 功能观测的全部业务字段。只收短枚举，禁止把报告、记录 ID、地址或剪贴板传给统计。 */
export const RETEST_ORIGINS = ['toolbar', 'home_task', 'guide', 'compare', 'retry'] as const;

export const featureFields = {
  home_egress_timing: egressFields,
  guide_action: { action: ['open', 'retest'] },
  residential_evidence_view: { mode: ['self'] },
  geo_reference_view: { lang: ['zh', 'en'] },
  check_invite_action: {
    topic: ['purity', 'residential', 'outbound', 'claude'],
    action: ['open', 'copy_invite', 'copy_link', 'copy_reply', 'copy_fallback', 'landing', 'complete'],
  },
  history_save_result: {
    state: ['saved', 'paused', 'unavailable', 'incomplete'],
    first: ['yes', 'no', 'unknown'],
    first_home: ['yes', 'no'],
  },
  history_status_view: { scope: ['first_saved', 'first_hint'] },
  history_setting_change: { source: ['drawer', 'compare'], action: ['pause', 'resume'] },
  comparison_view: {
    surface: ['notice', 'drawer', 'compare'],
    state: ['changed', 'unchanged', 'unknown', 'no_previous'],
    context: ['live', 'archived'],
  },
} as const;

export type FeatureName = keyof typeof featureFields;
export type FeatureData<N extends FeatureName> = {
  [K in keyof (typeof featureFields)[N]]: (typeof featureFields)[N][K] extends readonly (infer T)[]
    ? T
    : never;
};

export function isFeatureName(name: unknown): name is FeatureName {
  return typeof name === 'string' && Object.hasOwn(featureFields, name);
}

export function validFeatureData<N extends FeatureName>(name: N, data: unknown): data is FeatureData<N> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const fields: Record<string, readonly string[]> = featureFields[name];
  const entries = Object.entries(data);
  if (entries.length !== Object.keys(fields).length) return false;
  return entries.every(([key, value]) =>
    Object.hasOwn(fields, key) && typeof value === 'string' && fields[key].includes(value),
  );
}
