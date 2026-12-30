/**
 * Umami /api/e 上报载荷清洗（纯函数，服务端与单元测试共用）。
 *
 * 硬护栏：
 * - 只允许 `type: 'event'`，丢弃多余或嵌套字段，website 始终由服务端覆盖；
 * - 拒绝明显敏感键名（ip / ptr / hostname / asn / user_agent / email / token 等）；
 * - 拒绝包含 IPv4 或 IPv6 字面量的字符串值，防止意外把用户出口 IP 送入统计库。
 */

import { isFeatureName, RETEST_ORIGINS, validFeatureData } from './feature-data';
import { probeBuckets } from './egress-fields.mjs';

export const MAX_BODY_BYTES = 4096;

const STRING_FIELDS = [
  'url',
  'referrer',
  'title',
  'hostname',
  'language',
  'screen',
  'name',
] as const;

const BLOCKED_DATA_KEYS = new Set([
  'ip',
  'client_ip',
  'target_ip',
  'browser_ip',
  'cli_ip',
  'ptr',
  'hostname',
  'asn',
  'org',
  'useragent',
  'user_agent',
  'ua',
  'email',
  'token',
  'cookie',
  'dedupe_key',
]);

const DEDUPE_KEY_RE = /^[a-zA-Z0-9_-]{12,64}$/;
const RETENTION_EVENT_NAMES = new Set([
  'retention_enroll',
  'retention_revisit',
  'retention_guardrail',
]);
const SAFE_RETENTION_EXP_RE = /^home_baseline_(?:aa|ab)_[a-zA-Z0-9][a-zA-Z0-9_-]{0,23}$/;
const RETENTION_ARMS = new Set(['control', 'variant']);
const RETENTION_BROWSER_GROUPS = new Set(['safari_ios', 'safari_mac', 'chromium', 'other']);
const RETENTION_DAY_BUCKETS = new Set(['d1', 'd2_3', 'd4_7']);
const RETENTION_COHORT_HOURS = new Set(
  Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0')),
);
const RETENTION_COMPLETE_DELTAS = new Set(['1', '2', '3', '4', '5', '6', '7']);
const RETENTION_SURFACES = new Set(['home', 'compare']);
const RETENTION_GUARDRAIL_KINDS = new Set([
  'promo_view',
  'promo_click',
  'next_scan_fail',
  'adjacent_task',
  'adjacent_network_boost',
  'adjacent_residential',
  'adjacent_outbound',
  'auto_disable',
]);
const RETENTION_GUARDRAIL_WINDOWS = new Set(['60m', '24h']);
const RETENTION_DIAG_EVENT_TYPES = new Set(['enroll', 'revisit', 'guardrail']);
const RETENTION_DIAG_OUTCOMES = new Set(['attempted', 'expired_unknown']);

const PROMO_AB_EVENT_NAMES = new Set(['promo_ab_enroll', 'promo_ab_outcome']);
const PROMO_AB_DIAG_EVENT_NAME = 'promo_ab_diag';
const SAFE_PROMO_AB_EXP_RE = /^(?:promo_big_swing|promo_cta_ui|promo_home_slot|promo_offer_non_ai|promo_offer_ai)_(?:aa|ab)_r\d{3}$/;
const PROMO_AB_OUTCOME_KINDS = new Set([
  'first_view',
  'first_any_click',
  'first_after_view_click',
  'next_scan_fail',
  'adjacent_task',
]);
const PROMO_AB_OUTCOME_WINDOWS = new Set(['60m', '24h']);
const PROMO_AB_VIEWPORTS = new Set(['mobile', 'desktop']);
const PROMO_AB_DIAG_EVENT_TYPES = new Set(['enroll', 'outcome']);
const PROMO_AB_DIAG_OUTCOMES = new Set(['attempted', 'expired_unknown']);

function isValidPromoAbOutcomeKindWindowPair(kind: unknown, win: unknown): boolean {
  if (typeof kind !== 'string' || typeof win !== 'string') return false;
  if (!PROMO_AB_OUTCOME_KINDS.has(kind) || !PROMO_AB_OUTCOME_WINDOWS.has(win)) return false;
  if (win === '24h') return kind === 'first_any_click';
  return true;
}

export function isPromoAbEventName(
  name: unknown,
): name is 'promo_ab_enroll' | 'promo_ab_outcome' {
  return typeof name === 'string' && PROMO_AB_EVENT_NAMES.has(name);
}

export function isPromoAbDiagEventName(name: unknown): name is 'promo_ab_diag' {
  return name === PROMO_AB_DIAG_EVENT_NAME;
}

/** 商业变现实验 v3 闭集载荷校验（闭环 Codex P0-1 / P0-4 / P0-7） */
export function validatePromoAbEventData(
  name: 'promo_ab_enroll' | 'promo_ab_outcome',
  data: Record<string, UmamiScalar> | null | undefined,
): boolean {
  if (!data) return false;
  if (typeof data.experiment !== 'string' || !SAFE_PROMO_AB_EXP_RE.test(data.experiment)) return false;
  if (typeof data.arm !== 'string' || !RETENTION_ARMS.has(data.arm)) return false;
  if (!isValidStrictCalendarDay(data.cohort_day)) return false;
  if (typeof data.cohort_hour !== 'string' || !RETENTION_COHORT_HOURS.has(data.cohort_hour)) {
    return false;
  }
  if (typeof data.viewport !== 'string' || !PROMO_AB_VIEWPORTS.has(data.viewport)) return false;

  if (name === 'promo_ab_enroll') {
    if (typeof data.browser_group !== 'string' || !RETENTION_BROWSER_GROUPS.has(data.browser_group)) {
      return false;
    }
    return Object.keys(data).length === 6;
  }
  if (name === 'promo_ab_outcome') {
    if (!isValidPromoAbOutcomeKindWindowPair(data.outcome_kind, data.outcome_window)) {
      return false;
    }
    return Object.keys(data).length === 7;
  }
  return false;
}

export function validatePromoAbDiagEventData(
  data: Record<string, UmamiScalar> | null | undefined,
): boolean {
  if (!data) return false;
  if (typeof data.experiment !== 'string' || !SAFE_PROMO_AB_EXP_RE.test(data.experiment)) return false;
  if (typeof data.arm !== 'string' || !RETENTION_ARMS.has(data.arm)) return false;
  if (!isValidStrictCalendarDay(data.cohort_day)) return false;
  if (typeof data.cohort_hour !== 'string' || !RETENTION_COHORT_HOURS.has(data.cohort_hour)) {
    return false;
  }
  if (typeof data.event_type !== 'string' || !PROMO_AB_DIAG_EVENT_TYPES.has(data.event_type)) {
    return false;
  }
  if (typeof data.outcome !== 'string' || !PROMO_AB_DIAG_OUTCOMES.has(data.outcome)) {
    return false;
  }
  if (data.event_type === 'outcome') {
    if (!isValidPromoAbOutcomeKindWindowPair(data.outcome_kind, data.outcome_window)) {
      return false;
    }
    return Object.keys(data).length === 8;
  }
  return Object.keys(data).length === 6;
}

/** 闭环 R7 P1-2：8 种护栏指标均支持 60m，仅 promo_click 支持 24h；业务与诊断端统一执行 */
function isValidRetentionGuardrailKindWindowPair(kind: unknown, win: unknown): boolean {
  if (typeof kind !== 'string' || typeof win !== 'string') return false;
  if (!RETENTION_GUARDRAIL_KINDS.has(kind) || !RETENTION_GUARDRAIL_WINDOWS.has(win)) return false;
  if (win === '24h') return kind === 'promo_click';
  return true;
}

function isValidStrictCalendarDay(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isRetentionEventName(name: unknown): name is 'retention_enroll' | 'retention_revisit' | 'retention_guardrail' {
  return typeof name === 'string' && RETENTION_EVENT_NAMES.has(name);
}

export function isRetentionDiagEventName(name: unknown): name is 'retention_diag' {
  return name === 'retention_diag';
}

export function validateRetentionDiagEventData(
  data: Record<string, UmamiScalar> | null | undefined,
): boolean {
  if (!data) return false;
  if (typeof data.experiment !== 'string' || !SAFE_RETENTION_EXP_RE.test(data.experiment)) return false;
  if (typeof data.arm !== 'string' || !RETENTION_ARMS.has(data.arm)) return false;
  if (!isValidStrictCalendarDay(data.cohort_day)) return false;
  if (typeof data.event_type !== 'string' || !RETENTION_DIAG_EVENT_TYPES.has(data.event_type)) return false;
  if (typeof data.outcome !== 'string' || !RETENTION_DIAG_OUTCOMES.has(data.outcome)) return false;
  if (data.event_type === 'guardrail') {
    if (!isValidRetentionGuardrailKindWindowPair(data.guardrail_kind, data.guardrail_window)) {
      return false;
    }
    return Object.keys(data).length === 7;
  }
  return Object.keys(data).length === 5;
}

/**
 * 留存一次性事件专用闭集载荷校验（闭环 B05）：缺键或非法枚举直接 400 拒收，绝不落入普通事件路径。
 */
export function validateRetentionEventData(
  name: 'retention_enroll' | 'retention_revisit' | 'retention_guardrail',
  data: Record<string, UmamiScalar> | null | undefined,
): boolean {
  if (!data) return false;
  if (typeof data.experiment !== 'string' || !SAFE_RETENTION_EXP_RE.test(data.experiment)) return false;
  if (typeof data.arm !== 'string' || !RETENTION_ARMS.has(data.arm)) return false;
  if (!isValidStrictCalendarDay(data.cohort_day)) return false;
  if (typeof data.browser_group !== 'string' || !RETENTION_BROWSER_GROUPS.has(data.browser_group)) return false;

  if (name === 'retention_enroll') {
    if (typeof data.cohort_hour !== 'string' || !RETENTION_COHORT_HOURS.has(data.cohort_hour)) {
      return false;
    }
    return Object.keys(data).length === 5;
  }
  if (name === 'retention_revisit') {
    if (typeof data.day_bucket !== 'string' || !RETENTION_DAY_BUCKETS.has(data.day_bucket)) return false;
    const deltaStr = String(data.complete_day_delta ?? '');
    if (!RETENTION_COMPLETE_DELTAS.has(deltaStr)) return false;
    if (typeof data.revisit_surface !== 'string' || !RETENTION_SURFACES.has(data.revisit_surface)) return false;
    return Object.keys(data).length === 7;
  }
  if (name === 'retention_guardrail') {
    if (typeof data.cohort_hour !== 'string' || !RETENTION_COHORT_HOURS.has(data.cohort_hour)) {
      return false;
    }
    if (!isValidRetentionGuardrailKindWindowPair(data.guardrail_kind, data.guardrail_window)) {
      return false;
    }
    return Object.keys(data).length === 7;
  }
  return false;
}

/**
 * 提取并校验顶层短期单事件幂等键（仅用于服务端 10m 去重，绝不写入 Umami payload 或长期日志）。
 */
export function extractDedupeKey(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = (input as Record<string, unknown>).dedupe_key;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return DEDUPE_KEY_RE.test(trimmed) ? trimmed : null;
}

const IPV4_LITERAL_RE = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/;
const IPV6_LITERAL_RE =
  /(?:^|[\s[\]/])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:$|[\s[\]/])/i;

export type UmamiScalar = string | number | boolean;

export interface UmamiSendBody {
  type: 'event';
  payload: Record<string, unknown>;
}

export function containsIpLiteral(value: string): boolean {
  if (IPV4_LITERAL_RE.test(value)) return true;
  if (value.includes(':') && IPV6_LITERAL_RE.test(value) && /[0-9a-f]:/i.test(value)) {
    return true;
  }
  return false;
}

export function cleanData(value: unknown): Record<string, UmamiScalar> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, UmamiScalar> = {};
  let count = 0;

  for (const [rawKey, v] of Object.entries(value)) {
    if (count >= 12) break;
    const key = rawKey.trim().slice(0, 50);
    if (!key || BLOCKED_DATA_KEYS.has(key.toLowerCase())) continue;

    if (key === 'retest_from' && !RETEST_ORIGINS.some((origin) => origin === v)) continue;
    if (key === 'after_report_bucket' && !probeBuckets.some((bucket) => bucket === v)) continue;
    if (typeof v === 'string') {
      const trimmed = v.slice(0, 200);
      if (containsIpLiteral(trimmed)) continue;
      out[key] = trimmed;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) continue;
      out[key] = v;
    } else if (typeof v === 'boolean') {
      out[key] = v;
    } else {
      continue;
    }
    count += 1;
  }

  return Object.keys(out).length > 0 ? out : null;
}

export function cleanUmamiBody(
  input: unknown,
  website: string,
): UmamiSendBody | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;

  const type = raw.type === undefined ? 'event' : raw.type;
  if (type !== 'event') return null;

  const payload: Record<string, unknown> = { website };
  for (const key of STRING_FIELDS) {
    const val = raw[key];
    if (typeof val !== 'string') continue;
    const sliced = val.slice(0, 500);
    if ((key === 'url' || key === 'referrer' || key === 'title') && containsIpLiteral(sliced)) {
      payload[key] = '/';
      continue;
    }
    payload[key] = sliced;
  }

  // 新功能事件在清洗、截断前核验完整字段，拒收多余键和自由文本。
  if (payload.name === 'home_egress_timing' && raw.url !== '/') return null;
  if (isFeatureName(payload.name) && !validFeatureData(payload.name, raw.data)) return null;
  const data = cleanData(raw.data);
  if (data) payload.data = data;

  return { type: 'event', payload };
}
