/**
 * 外置状态化小时缓存、限定范围 HMAC 不可逆会话哈希、竞争安全原子锁、事件时间保留期、
 * 严格逐键属性消毒（含完整 IPv6）与跨轮可收敛漂移修复闭环
 * （回应 P0-09 / P0-12 / P0-13 / P0-R2-10 / P0-R2-12 / P1-10 / P1-R2-03）。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { egressFields, probeBuckets } from '../../../src/lib/analytics/egress-fields.mjs';
import { QUERY_VERSION, SCHEMA_VERSION } from './config.mjs';
import { filterHalfOpen } from './stats.mjs';
import { assertPrivateFilePermissions, UmamiClientError } from './umami-client.mjs';

export const DEFAULT_CACHE_DIR = path.join(os.homedir(), '.cache', 'ipqc-ab');
export const DEFAULT_CONFIG_DIR = path.join(os.homedir(), '.config', 'ipqc-ab');
const ONE_HOUR_MS = 3_600_000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;
const SEALING_DELAY_MS = 15 * 60_000;
const RECLAIM_LOCK_STALE_MS = 5_000;
const RECLAIM_RELEASE_FENCE_MS = 4_000;

/** 仅保留归因所需的白名单字段，绝不落盘原始 sessionId */
const ALLOWED_EVENT_PROP_KEYS = new Set([
  ...Object.keys(egressFields),
  'after_report_bucket',
  'experiment',
  'arm',
  'page',
  'mode',
  'origin',
  'source',
  'result',
  'retest_from',
  'first',
  'first_home',
  'scope',
  'context',
  'surface',
  'topic',
  'entry_count_bucket',
  'first_report',
  'total_bucket',
  'last_unit',
  'failure',
  'degraded',
  'from',
  'to',
  'tool',
  'state',
  'pack',
  'added',
  'tab',
  'kind',
  'same_egress',
  'term_state',
  'viewport',
  'scenario_group',
  'region_group',
  'lang',
  'input_kind',
  'has_match',
  'action',
  'panel',
  'promo',
  'placement',
  'style',
  'scenario',
  'trigger',
  'creative',
  'destination',
  'after_view',
  'restored_cache',
  'stage',
  'reason',
  'code',
  'first_paint_bucket',
  'revisit_bucket',
  'format',
  'mask_ip',
  'platform',
  'outcome',
  'ft_utm_source',
  'ft_ref',
  'ft_utm_medium',
  'ft_landing',
  'cohort_day',
  'cohort_hour',
  'day_bucket',
  'complete_day_delta',
  'revisit_surface',
  'browser_group',
  'guardrail_kind',
  'guardrail_window',
  'outcome_kind',
  'outcome_window',
  'event_type',
]);

const BOOLEAN_PROP_KEYS = new Set([
  'degraded',
  'has_match',
  'same_egress',
  'after_view',
  'restored_cache',
  'mask_ip',
  'first_report',
]);
const INTEGER_PROP_KEYS = new Set(['added', 'code']);
const BUCKET_PROP_KEYS = new Set(['total_bucket', 'first_paint_bucket', 'revisit_bucket']);

/** P0-R2-12：逐键闭集白名单，杜绝任意标识符/数字穿透进入缓存 */
const CLOSED_ENUM_BY_KEY = {
  ...Object.fromEntries(Object.entries(egressFields).map(([key, values]) => [key, new Set(values)])),
  after_report_bucket: new Set(probeBuckets),
  first: new Set(['yes', 'no', 'unknown']),
  first_home: new Set(['yes', 'no']),
  scope: new Set(['first_saved', 'first_hint']),
  context: new Set(['live', 'archived']),
  surface: new Set(['notice', 'drawer', 'compare']),
  topic: new Set(['purity', 'residential', 'outbound', 'claude']),
  entry_count_bucket: new Set(['0', '1-3', '4-10', '10+']),
  retest_from: new Set(['toolbar', 'home_task', 'guide', 'compare', 'retry']),
  arm: new Set(['control', 'variant', 'excluded']),
  page: new Set([
    'home',
    'en_home',
    'en_claude',
    'tools',
    'compare',
    'benchmarks',
    'residential_ip_check',
    'native_ip_check',
    'ip_blacklist_check',
    'vps_ip_check',
    'tiktok_ip_check',
    'muse',
    'ip_outbound_test',
    'webrtc_leak_test',
    'dns_leak_test',
    'ipv6_test',
    'network_boost',
    'browser_fingerprint_test',
    'en_residential_ip_check',
    'en_ip_blacklist_check',
    'en_ip_fraud_score',
    'en_ip_leak_test',
    'en_ipv6_test',
    'en_tiktok_ip_check',
    'en_browser_fingerprint_test',
    'en_benchmarks',
    'claude',
    'chatgpt',
    'gemini',
    'cli',
    'codex',
    'card',
    'guide',
    'methodology',
    'changelog',
    'corrections',
    'about',
    'privacy',
    'terms',
    'other',
  ]),
  from: new Set([
    'home',
    'en_home',
    'claude',
    'chatgpt',
    'gemini',
    'tools',
    'cli',
    'codex',
    'residential_ip_check',
    'native_ip_check',
    'ip_blacklist_check',
    'vps_ip_check',
    'tiktok_ip_check',
    'en_tiktok_ip_check',
    'muse',
    'ip_outbound_test',
    'webrtc_leak_test',
    'dns_leak_test',
    'ipv6_test',
    'network_boost',
    'browser_fingerprint_test',
    'en_browser_fingerprint_test',
    'compare',
    'benchmarks',
    'other',
  ]),
  to: new Set(['home', 'claude', 'chatgpt', 'gemini', 'muse', 'tools', 'cli', 'residential_ip_check', 'other']),
  mode: new Set(['self', 'lookup', 'back_to_self']),
  origin: new Set(['live', 'preset']),
  source: new Set([
    'notice', 'drawer', 'compare',
    'live',
    'cache',
    'home_result',
    'header',
    'home_dedicated_bar',
    'quick_task',
    'exit_column',
    'triage_cli',
    'recheck',
    'workbench',
    'click',
    'jump',
    'hash',
    'footer',
    'unknown',
  ]),
  result: new Set(['complete', 'display', 'failed', 'retest', 'navigation', 'pagehide', 'replaced']),
  state: new Set([
    'ready', 'partial', 'error', 'finished', 'saved', 'paused', 'unavailable', 'incomplete',
    'changed', 'unchanged', 'unknown', 'no_previous',
  ]),
  tab: new Set(['check', 'paths', 'err', 'watch', 'checklist', 'sync', 'errors']),
  kind: new Set(['simple', 'deep']),
  lang: new Set(['zh', 'en']),
  input_kind: new Set(['manual', 'preset']),
  action: new Set([
    'copy_invite', 'copy_link', 'copy_markdown', 'copy_md', 'copy_reply', 'copy_fallback', 'landing', 'complete', 'pause', 'resume',
    'phone_qr_open', 'scan_complete', 'proof_click', 'rescan', 'share_open', 'vs_open', 'vs_copy', 'poster_save', 'poster_copy',
    'open',
    'close',
    'auto_open',
    'retest',
    'lookup',
    'self',
    'header',
    'tools_menu',
    'platform_tabs',
    'related',
    'pin',
    'unpin',
    'dismiss',
    'expand_advanced',
    'collapse_advanced',
  ]),
  panel: new Set(['availability']),
  promo: new Set(['ipsteady']),
  placement: new Set(['default', 'after_card', 'after_todos', 'after_availability', 'after_env', 'after_result']),
  style: new Set(['card', 'compact']),
  scenario: new Set([
    'ai_risk',
    'res_fail',
    'blacklist_hit',
    'broadcast_geo',
    'retest_hopping',
    'vps_clean',
    'general_risk',
    'res_pass_price',
    'clean_price',
  ]),
  trigger: new Set([
    'res_sublease',
    'res_not_res',
    'res_unconfirmed',
    'blacklist_confirmed',
    'manual_retest',
    'exit_changed',
    'geo_country',
    'broadcast_low_score',
    'broadcast_native_page',
    'datacenter',
    'risk_score',
    'ai_network',
    'ai_other',
    'res_pass',
    'clean_default',
  ]),
  creative: new Set(['v1', 'v2', 'v3', 'v4']),
  destination: new Set([
    'home',
    'pricing',
    'static_residential',
    'static_residential_fixed_exit',
    'quality',
    'quality_delivery_checks',
    'quality_risk',
    'use_cases_ai',
    'us_static',
    'verify_res',
    'static_vs_rotating',
    'social',
    'ecommerce',
    'tiktok',
    'muse_guide',
  ]),
  tool: new Set([
    'outbound',
    'tools',
    'compare',
    'pin',
    'ip-outbound-test',
    'residential-ip-check',
    'native-ip-check',
    'ip-blacklist-check',
    'vps-ip-check',
    'tiktok-ip-check',
    'en/tiktok-ip-check',
    'muse',
    'webrtc-leak-test',
    'dns-leak-test',
    'ipv6-test',
    'network-boost',
    'browser-fingerprint-test',
    'en-browser-fingerprint-test',
    'en/browser-fingerprint-test',
  ]),
  day_bucket: new Set(['d1', 'd2_3', 'd4_7']),
  complete_day_delta: new Set(['1', '2', '3', '4', '5', '6', '7']),
  revisit_surface: new Set(['home', 'compare']),
  browser_group: new Set(['safari_ios', 'safari_mac', 'chromium', 'other']),
  guardrail_kind: new Set([
    'promo_view',
    'promo_click',
    'next_scan_fail',
    'adjacent_task',
    'adjacent_network_boost',
    'adjacent_residential',
    'adjacent_outbound',
    'auto_disable',
  ]),
  guardrail_window: new Set(['60m', '24h']),
  outcome_kind: new Set([
    'first_view',
    'first_any_click',
    'first_after_view_click',
    'next_scan_fail',
    'adjacent_task',
  ]),
  outcome_window: new Set(['60m', '24h']),
  event_type: new Set(['enroll', 'revisit', 'guardrail', 'outcome']),
  platform: new Set(['claude', 'chatgpt', 'gemini', 'general']),
  viewport: new Set(['mobile', 'desktop', 'tablet']),
  scenario_group: new Set(['issue', 'clean']),
  region_group: new Set(['cn', 'non_cn', 'unknown']),
  term_state: new Set(['matched', 'mismatch', 'pending', 'unknown', 'unchecked']),
  last_unit: new Set(['ip_report', 'report', 'dns', 'webrtc', 'ipv6', 'connectivity', 'geo', 'rdap', 'latency', 'blacklist', 'unknown',
    'whoami', 'environment', 'browser_signals', 'egress', 'extra_egress', 'claude', 'chatgpt', 'gemini']),
};

/** 允许与 schema.ts SAFE_RUN_ID_RE 一致的实验键（支持 home_baseline 与 promo-ab-v3，回应 P0-R2-12 / L1 P1-3 / P0-4） */
const SAFE_EXPERIMENT_KEY_RE = /^(?:home_mobile|claude_desktop|ipsteady_promo|home_baseline|promo_big_swing|promo_cta_ui|promo_home_slot|promo_offer_non_ai|promo_offer_ai)_(?:aa|ab)(?:_[a-zA-Z0-9][a-zA-Z0-9_-]{0,23})?$/;

function isValidStrictCalendarDay(raw) {
  if (typeof raw !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** 闭集路由白名单（回应 P0-13） */
const ALLOWED_URL_PATHS = new Set([
  '/',
  '/claude',
  '/chatgpt',
  '/gemini',
  '/cli',
  '/codex',
  '/tools',
  '/compare',
  '/benchmarks',
  '/residential-ip-check',
  '/native-ip-check',
  '/ip-blacklist-check',
  '/vps-ip-check',
  '/tiktok-ip-check',
  '/muse',
  '/ip-outbound-test',
  '/webrtc-leak-test',
  '/dns-leak-test',
  '/ipv6-test',
  '/network-boost',
  '/browser-fingerprint-test',
  '/en',
  '/en/claude',
  '/en/residential-ip-check',
  '/en/ip-blacklist-check',
  '/en/ip-fraud-score',
  '/en/ip-leak-test',
  '/en/ipv6-test',
  '/en/tiktok-ip-check',
  '/en/browser-fingerprint-test',
  '/en/benchmarks',
  '/card',
  '/methodology',
  '/changelog',
  '/corrections',
  '/about',
  '/privacy',
  '/terms',
]);

const IPV4_EMBEDDED_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const IPV6_FULL_OR_COMPACT_RE =
  /(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}/i;
const SAFE_ENUM_TOKEN_RE = /^[a-zA-Z0-9_,-]{1,32}$/;
const SAFE_BUCKET_TOKEN_RE = /^(?:<\d+[a-z]{1,2}|\d+-\d+[a-z]{0,2}|\d+[a-z]{0,2}\+|first|unknown)$/i;
const SAFE_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function containsIpAddress(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim().replace(/^\[|\]$/g, '');
  if (!trimmed) return false;
  if (net.isIP(trimmed) !== 0) return true;
  if (IPV4_EMBEDDED_RE.test(trimmed)) return true;
  // 任何包含至少两个冒号且匹配完整/压缩 IPv6 模式的串一律视为潜在 IPv6 字面量（回应 P0-R2-12）
  const colonCount = (trimmed.match(/:/g) ?? []).length;
  if (colonCount >= 2 && IPV6_FULL_OR_COMPACT_RE.test(trimmed)) return true;
  return false;
}

export function normalizeCachedUrlPath(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 'other';
  const stripped = raw.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  if (ALLOWED_URL_PATHS.has(stripped)) return stripped;
  if (stripped.startsWith('/guides/')) return '/guides/*';
  return 'other';
}

/**
 * 严格逐键属性消毒（回应 P0-R2-12）：
 * - 先按具体键类型和闭集值域校验（不再让通用数字/布尔分支绕过枚举校验，例如 arm=123456789012 必被拦截）
 * - 完整 IPv6（如 2001:0db8:0000:0000:0000:0000:0000:0001）与 IPv4 一律脱敏
 */
export function sanitizeCachedPropValue(val, key = '') {
  if (BOOLEAN_PROP_KEYS.has(key)) {
    if (typeof val === 'boolean') return val;
    if (val === 'true') return true;
    if (val === 'false') return false;
    return '[redacted]';
  }
  if (INTEGER_PROP_KEYS.has(key)) {
    const n =
      typeof val === 'number'
        ? val
        : typeof val === 'string' && /^\d+$/.test(val.trim())
          ? Number(val.trim())
          : NaN;
    return Number.isInteger(n) && n >= 0 && n <= 10_000 ? n : '[redacted]';
  }
  if (key === 'complete_day_delta') {
    // 闭环 B07：Umami Pivot 的 parseTypedValue 会将 '1'..'7' 转为 number 1..7，此处专用规范化为统一单字符字符串 '1'..'7'，绝不放宽其他字符串枚举
    if (typeof val === 'number') {
      return Number.isInteger(val) && val >= 1 && val <= 7 ? String(val) : '[redacted]';
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return /^[1-7]$/.test(trimmed) ? trimmed : '[redacted]';
    }
    return '[redacted]';
  }
  if (key === 'cohort_hour') {
    // 闭环 B02/B08：粗粒度非个人上海小时桶 '00'..'23'（同步兼容 Pivot parseTypedValue 转出的整数 0..23）
    if (typeof val === 'number') {
      return Number.isInteger(val) && val >= 0 && val <= 23
        ? String(val).padStart(2, '0')
        : '[redacted]';
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (/^(?:[01]\d|2[0-3])$/.test(trimmed)) return trimmed;
      if (/^\d$/.test(trimmed)) return `0${trimmed}`;
      return '[redacted]';
    }
    return '[redacted]';
  }
  if (key && Object.prototype.hasOwnProperty.call(CLOSED_ENUM_BY_KEY, key)) {
    if (typeof val !== 'string') return '[redacted]';
    const trimmed = val.trim();
    return CLOSED_ENUM_BY_KEY[key].has(trimmed) ? trimmed : '[redacted]';
  }
  if (key === 'experiment') {
    if (typeof val !== 'string') return '[redacted]';
    const trimmed = val.trim();
    return SAFE_EXPERIMENT_KEY_RE.test(trimmed) ? trimmed : '[redacted]';
  }
  if (key === 'cohort_day') {
    if (typeof val !== 'string') return '[redacted]';
    const trimmed = val.trim();
    return isValidStrictCalendarDay(trimmed) ? trimmed : '[redacted]';
  }
  if (key === 'ft_landing') {
    return typeof val === 'string' ? normalizeCachedUrlPath(val) : 'other';
  }
  if (key === 'ft_ref') {
    if (typeof val !== 'string') return '[redacted]';
    const trimmed = val.trim().slice(0, 80);
    if (!trimmed || containsIpAddress(trimmed)) return '[redacted]';
    try {
      const u = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
      const host = u.hostname.toLowerCase();
      if (!host || containsIpAddress(host) || !SAFE_HOST_RE.test(host)) return '[redacted]';
      return host;
    } catch {
      return '[redacted]';
    }
  }
  if (BUCKET_PROP_KEYS.has(key)) {
    if (typeof val !== 'string') return '[redacted]';
    const trimmed = val.trim();
    return SAFE_BUCKET_TOKEN_RE.test(trimmed) ? trimmed : '[redacted]';
  }

  // 其余可选文本属性（如 reason / stage / failure / pack / ft_utm_source / ft_utm_medium）
  if (typeof val !== 'string') return '[redacted]';
  const trimmed = val.trim().slice(0, 64);
  if (!trimmed) return '';
  if (containsIpAddress(trimmed)) return '[redacted]';
  if (SAFE_ENUM_TOKEN_RE.test(trimmed)) return trimmed;
  if (!key && SAFE_BUCKET_TOKEN_RE.test(trimmed)) return trimmed;
  return '[redacted]';
}

export function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // ignore on platforms without POSIX chmod
  }
}

/** 原子写 JSON（同目录 tmp + rename，权限 0600） */
export function atomicWriteJson(filePath, data) {
  ensurePrivateDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  const content = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

/** 原子写文本（报告 Markdown 等） */
export function atomicWriteText(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, text, { encoding: 'utf8' });
  fs.renameSync(tmpPath, filePath);
}

function shannonEntropyBitsPerChar(str) {
  if (!str) return 0;
  const freq = new Map();
  for (const ch of str) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** 获取或创建本机 HMAC 密钥（严格 0600 普通文件、固定 64 位十六进制 = 32 字节、Shannon 熵 >= 3.4 bits/char，回应 P0-R2-12） */
export function loadOrCreateHmacKey(configDir = DEFAULT_CONFIG_DIR) {
  ensurePrivateDir(configDir);
  const keyPath = path.join(configDir, 'hmac.key');
  if (fs.existsSync(keyPath)) {
    assertPrivateFilePermissions(keyPath);
    const key = fs.readFileSync(keyPath, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/i.test(key)) {
      throw new UmamiClientError('INVALID_HMAC_KEY', '外置 HMAC 密钥必须为精确 64 位十六进制（32 字节）');
    }
    const entropy = shannonEntropyBitsPerChar(key.toLowerCase());
    if (entropy < 3.4) {
      throw new UmamiClientError('INVALID_HMAC_KEY', '外置 HMAC 密钥随机分布熵过低，请重新生成 32 字节随机密钥');
    }
    return key;
  }
  const key = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyPath, `${key}\n`, { encoding: 'utf8', mode: 0o600 });
  return key;
}

/**
 * 限定范围不可逆会话哈希：
 * HMAC_SHA256(key, `${websiteId}|${cohortScope}|${sessionId}`)
 */
export function hashSessionScoped(hmacKey, websiteId, cohortScope, rawSessionId) {
  if (!rawSessionId) return '';
  return crypto
    .createHmac('sha256', hmacKey)
    .update(`${websiteId}|${cohortScope}|${rawSessionId}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * 清洗单条事件以便缓存（回应 P0-09、P0-13、P0-R2-12）：
 * - 在白名单裁剪前记录 rawOwnKeyCount（除 experiment/arm 外的原始键数），确保附着率 <=10 资格精确还原
 * - 替换 sessionId 为不可逆 sessionKey，urlPath 规范到闭集白名单，属性值逐键严格消毒
 */
export function sanitizeEventForCache(ev, hmacKey, websiteId, cohortScope) {
  const rawProps = ev.props && typeof ev.props === 'object' ? ev.props : {};
  const rawOwnKeyCount = Object.keys(rawProps).filter(
    (k) => k !== 'experiment' && k !== 'arm',
  ).length;
  /** @type {Record<string, unknown>} */
  const cleanProps = {};
  for (const [k, v] of Object.entries(rawProps)) {
    if (ALLOWED_EVENT_PROP_KEYS.has(k)) {
      const sanitizedVal = sanitizeCachedPropValue(v, k);
      if (sanitizedVal !== null) cleanProps[k] = sanitizedVal;
    }
  }
  return {
    eventId: String(ev.eventId ?? ''),
    sessionKey: hashSessionScoped(hmacKey, websiteId, cohortScope, ev.sessionKey),
    eventName: String(ev.eventName ?? ''),
    urlPath: normalizeCachedUrlPath(ev.urlPath),
    ts: Number(ev.ts),
    rawOwnKeyCount,
    props: cleanProps,
  };
}

/** 构建整点小时桶列表，首桶精确采用有效起点 max(T0, H)。 */
export function buildHourlyBuckets(t0Ms, cutoffExclusiveMs) {
  if (cutoffExclusiveMs <= t0Ms) return [];
  const buckets = [];
  const firstHourStart = Math.floor(t0Ms / ONE_HOUR_MS) * ONE_HOUR_MS;
  for (let h = firstHourStart; h < cutoffExclusiveMs; h += ONE_HOUR_MS) {
    const fullBucketEndMs = h + ONE_HOUR_MS;
    const effectiveStartMs = Math.max(t0Ms, h);
    const queryEndExclusiveMs = Math.min(cutoffExclusiveMs, fullBucketEndMs);
    buckets.push({
      hourStartMs: h,
      effectiveStartMs,
      fullBucketEndMs,
      queryEndExclusiveMs,
      coversFullEffectiveRange: queryEndExclusiveMs === fullBucketEndMs,
    });
  }
  return buckets;
}

/** 缓存键包含 websiteId、cohortScope、eventName、effectiveStartMs、fullBucketEndMs、版本 */
export function bucketCacheFilePath(
  cacheDir,
  { websiteId, cohortScope, eventName, effectiveStartMs, fullBucketEndMs },
) {
  const safeScope = String(cohortScope).replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeEvent = String(eventName).replace(/[^a-zA-Z0-9._-]/g, '_');
  const rawKey = `${websiteId}|${safeScope}|${safeEvent}|${effectiveStartMs}|${fullBucketEndMs}|${QUERY_VERSION}|${SCHEMA_VERSION}`;
  const hash = crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 16);
  return path.join(
    cacheDir,
    'buckets',
    safeScope,
    safeEvent,
    `${effectiveStartMs}-${fullBucketEndMs}-${hash}.json`,
  );
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // 仅明确 ESRCH 才认定进程已退出；EPERM 表示无权限但进程仍存活
    return err?.code !== 'ESRCH';
  }
}

/**
 * 带时间租约围栏（Lease Fence）的串行化过期锁清理（回应 P1-R2-03）：
 * .reclaim 持锁者超过 4s（< 5s 过期线）安全窗口后立即放弃操作，杜绝暂停恢复后误删新竞争者的锁。
 */
function tryReclaimStaleLock(lockPath, expectedStaleToken, staleTtlMs, nowFn) {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = crypto.randomBytes(8).toString('hex');
  const reclaimStart = nowFn();
  const reclaimTmp = `${reclaimPath}.tmp.${process.pid}.${reclaimToken}`;
  let guardAcquired = false;
  try {
    fs.writeFileSync(
      reclaimTmp,
      JSON.stringify({ pid: process.pid, token: reclaimToken, startedAt: reclaimStart }),
      { encoding: 'utf8', mode: 0o600 },
    );
    try {
      fs.linkSync(reclaimTmp, reclaimPath);
      guardAcquired = true;
    } catch (err) {
      if (err?.code === 'EEXIST') {
        try {
          let parsed = null;
          let mtimeAge = Infinity;
          try {
            mtimeAge = Math.max(0, Date.now() - fs.statSync(reclaimPath).mtimeMs);
            parsed = JSON.parse(fs.readFileSync(reclaimPath, 'utf8'));
          } catch {
            parsed = null;
          }
          const alive = parsed?.pid ? isPidAlive(Number(parsed.pid)) : false;
          // P1-R2-03：.reclaim 为亚毫秒纯同步临界区，绝不从存活进程手中抢夺，仅清理已死进程或损坏文件，彻底消除双竞争者同时 acquired=true
          const canCleanReclaim = parsed ? !alive : mtimeAge > RECLAIM_LOCK_STALE_MS;
          if (canCleanReclaim) {
            fs.unlinkSync(reclaimPath);
            fs.linkSync(reclaimTmp, reclaimPath);
            guardAcquired = true;
          }
        } catch {
          return false;
        }
      }
    }
  } finally {
    try {
      if (fs.existsSync(reclaimTmp)) fs.unlinkSync(reclaimTmp);
    } catch {
      // ignore
    }
  }
  if (!guardAcquired) return false;

  try {
    if (nowFn() - reclaimStart >= RECLAIM_RELEASE_FENCE_MS) return false;
    if (!fs.existsSync(lockPath)) return true;
    let current = null;
    try {
      current = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch {
      current = null;
    }
    const curToken = typeof current?.token === 'string' ? current.token : null;
    if (expectedStaleToken !== null && curToken !== expectedStaleToken) {
      return false;
    }
    const curAge = current?.startedAt ? nowFn() - Number(current.startedAt) : Infinity;
    const curAlive = current?.pid ? isPidAlive(Number(current.pid)) : false;
    if (curAge <= staleTtlMs && curAlive) {
      return false;
    }
    if (nowFn() - reclaimStart >= RECLAIM_RELEASE_FENCE_MS) return false;
    fs.unlinkSync(lockPath);
    return true;
  } catch {
    return false;
  } finally {
    if (nowFn() - reclaimStart < RECLAIM_RELEASE_FENCE_MS) {
      try {
        const cur = JSON.parse(fs.readFileSync(reclaimPath, 'utf8'));
        if (cur?.token === reclaimToken) fs.unlinkSync(reclaimPath);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 带时间租约围栏（Lease Fence）与 inode 校验的原子文件锁（回应 P1-10 / P1-R2-03）：
 * - linkSync 原子发布，消除空文件窗口
 * - 释放前同时校验 ownership token、inode 与租约围栏（逻辑时钟与墙钟均 < releaseFenceMs），
 *   超时暂停后的旧持锁者绝不执行 unlink 误删竞争者的新锁
 *
 * @param {string} lockPath
 * @param {{ staleTtlMs?: number; createGraceMs?: number; nowMs?: number; nowFn?: () => number }} [options]
 */
export function acquireAtomicLock(
  lockPath,
  {
    staleTtlMs = 15 * 60_000,
    createGraceMs = 2_000,
    nowMs = undefined,
    nowFn = nowMs !== undefined ? () => nowMs : () => Date.now(),
  } = {},
) {
  ensurePrivateDir(path.dirname(lockPath));
  const releaseFenceMs = Math.max(1_000, Math.floor(staleTtlMs * 0.85));
  const token = crypto.randomBytes(12).toString('hex');
  const acquiredAt = nowFn();
  const wallAcquiredAt = Date.now();
  const payload = JSON.stringify({ pid: process.pid, token, startedAt: acquiredAt });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const tmpPath = `${lockPath}.tmp.${process.pid}.${token}.${attempt}`;
    try {
      fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
      fs.linkSync(tmpPath, lockPath);
      let acquiredIno = null;
      try {
        acquiredIno = fs.lstatSync(lockPath).ino ?? null;
      } catch {
        acquiredIno = null;
      }
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      return {
        acquired: true,
        token,
        release() {
          // 时间租约围栏（逻辑时钟 + 真实墙钟双检查）：超过安全释放窗口直接放弃删除
          if (nowFn() - acquiredAt >= releaseFenceMs || Date.now() - wallAcquiredAt >= releaseFenceMs) {
            return;
          }
          try {
            if (!fs.existsSync(lockPath)) return;
            const st = fs.lstatSync(lockPath);
            const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
            const sameIno = acquiredIno === null || st.ino === acquiredIno;
            if (
              sameIno &&
              current?.token === token &&
              nowFn() - acquiredAt < releaseFenceMs &&
              Date.now() - wallAcquiredAt < releaseFenceMs
            ) {
              fs.unlinkSync(lockPath);
            }
          } catch {
            // ignore
          }
        },
      };
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      if (err?.code !== 'EEXIST') throw err;

      let existing = null;
      let fileAgeFromMtime = Infinity;
      try {
        const stat = fs.statSync(lockPath);
        fileAgeFromMtime = Math.max(0, Date.now() - stat.mtimeMs);
        existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      } catch {
        existing = null;
      }

      if (!existing && fileAgeFromMtime < createGraceMs) {
        return { acquired: false, holder: null };
      }

      const age = existing?.startedAt ? nowFn() - Number(existing.startedAt) : Infinity;
      const alive = existing?.pid ? isPidAlive(Number(existing.pid)) : false;
      if (age > staleTtlMs || !alive) {
        const expectedStaleToken = typeof existing?.token === 'string' ? existing.token : null;
        if (tryReclaimStaleLock(lockPath, expectedStaleToken, staleTtlMs, nowFn)) {
          continue;
        }
      }
      return { acquired: false, holder: existing };
    }
  }
  return { acquired: false, holder: null };
}

function extractBucketEndMs(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (Number.isFinite(Number(parsed?.fullBucketEndMs))) {
      return Number(parsed.fullBucketEndMs);
    }
  } catch {
    // fallback to filename
  }
  const base = path.basename(filePath);
  const m = base.match(/^(\d+)-(\d+)-[0-9a-f]+\.json$/);
  return m ? Number(m[2]) : null;
}

/** 按实际事件桶时间 fullBucketEndMs 清理超过 retentionDays 的过期缓存（回应 P0-13） */
export function purgeExpiredCache(cacheDir, retentionDays = 35, nowMs = Date.now()) {
  const bucketsRoot = path.join(cacheDir, 'buckets');
  if (!fs.existsSync(bucketsRoot)) return 0;
  const retentionCutoffMs = nowMs - retentionDays * ONE_DAY_MS;
  let removed = 0;
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.json')) {
        try {
          const endMs = extractBucketEndMs(full);
          if (endMs != null && endMs <= retentionCutoffMs) {
            fs.unlinkSync(full);
            removed += 1;
          }
        } catch {
          // ignore
        }
      }
    }
  }
  walk(bucketsRoot);
  return removed;
}

function driftStateFilePath(cacheDir, cohortScope) {
  const safeScope = String(cohortScope).replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(cacheDir, `drift-state-${safeScope}.json`);
}

function loadDriftState(filePath) {
  if (!fs.existsSync(filePath)) {
    return {
      lastDriftCheckAt: null,
      driftInvalidated: false,
      invalidatedEvents: [],
      repairEpochs: {},
      lastDriftAlerts: [],
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return {
      lastDriftCheckAt: Number.isFinite(Number(parsed?.lastDriftCheckAt))
        ? Number(parsed.lastDriftCheckAt)
        : null,
      driftInvalidated: Boolean(parsed?.driftInvalidated),
      invalidatedEvents: Array.isArray(parsed?.invalidatedEvents) ? parsed.invalidatedEvents : [],
      repairEpochs:
        parsed?.repairEpochs && typeof parsed.repairEpochs === 'object'
          ? { ...parsed.repairEpochs }
          : {},
      lastDriftAlerts: Array.isArray(parsed?.lastDriftAlerts) ? parsed.lastDriftAlerts : [],
    };
  } catch {
    return {
      lastDriftCheckAt: null,
      driftInvalidated: false,
      invalidatedEvents: [],
      repairEpochs: {},
      lastDriftAlerts: [],
    };
  }
}

function invalidateSealedBucketsForEvent(cacheDir, cohortScope, eventName) {
  const safeScope = String(cohortScope).replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeEvent = String(eventName).replace(/[^a-zA-Z0-9._-]/g, '_');
  const dir = path.join(cacheDir, 'buckets', safeScope, safeEvent);
  if (!fs.existsSync(dir)) return 0;
  let invalidated = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const full = path.join(dir, entry.name);
    try {
      const cached = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (cached?.state === 'sealed') {
        atomicWriteJson(full, { ...cached, state: 'invalid', driftInvalidatedAt: Date.now() });
        invalidated += 1;
      }
    } catch {
      // ignore
    }
  }
  return invalidated;
}

/**
 * 增量拉取/回填全部目标事件桶：
 * - 支持跨轮收敛的漂移修复（回应 P0-R2-10）：按 eventName 维护递增 repairEpoch，
 *   每一轮已成功重拉并封口的桶记入 repairedEpoch，下轮直接复用不再重复从 0 重拉，直至全部修复并通过全期对账后清除失效态
 */
export async function syncEventsWithStatefulCache({
  client,
  websiteId,
  cohortScope,
  eventNames,
  t0Ms,
  cutoffExclusiveMs,
  cacheDir = DEFAULT_CACHE_DIR,
  hmacKey,
  nowMs = Date.now(),
  sealingDelayMs = SEALING_DELAY_MS,
  retentionDays = 35,
  autoDriftIntervalMs = ONE_DAY_MS,
  forceFullDriftCheck = false,
  skipDriftCheck = false,
}) {
  ensurePrivateDir(cacheDir);
  const safeScope = String(cohortScope).replace(/[^a-zA-Z0-9._-]/g, '_');
  const cursorPath = path.join(cacheDir, `backfill-cursor-${safeScope}.json`);
  const driftPath = driftStateFilePath(cacheDir, cohortScope);
  const driftState = loadDriftState(driftPath);

  const retentionCutoffMs = nowMs - retentionDays * ONE_DAY_MS;
  const effectiveT0Ms = Math.max(t0Ms, retentionCutoffMs);
  const expiredHistoryOmitted = t0Ms < retentionCutoffMs;

  const buckets = buildHourlyBuckets(effectiveT0Ms, cutoffExclusiveMs);

  let backfillPending = false;
  const reconciliationErrors = [];
  const driftAlerts = [];
  if (expiredHistoryOmitted) {
    reconciliationErrors.push(
      `起始时间早于 ${retentionDays} 天保留期上限（已停止回填过期历史桶，请新建批次或先冻结历史快照）`,
    );
  }

  let bucketsFetched = 0;
  let bucketsSealedFromCache = 0;
  const bucketsTotal = buckets.length * eventNames.length;
  let bucketsComplete = 0;

  const mergedByEvent = {};
  for (const evName of eventNames) mergedByEvent[evName] = new Map();

  for (const bucket of buckets) {
    for (const eventName of eventNames) {
      const filePath = bucketCacheFilePath(cacheDir, {
        websiteId,
        cohortScope,
        eventName,
        effectiveStartMs: bucket.effectiveStartMs,
        fullBucketEndMs: bucket.fullBucketEndMs,
      });

      let cached = null;
      if (fs.existsSync(filePath)) {
        try {
          cached = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        } catch {
          cached = null;
        }
      }

      // P0-R2-10：按 per-event repairEpoch 判定已修复封口桶是否可跨轮复用，彻底解决超预算漂移永久死循环
      const requiredEpoch = Number(driftState.repairEpochs?.[eventName] ?? 0);
      const cachedEpoch = Number(cached?.repairedEpoch ?? 0);
      const isSealedHit =
        cached &&
        cached.state === 'sealed' &&
        cachedEpoch >= requiredEpoch &&
        cached.queryVersion === QUERY_VERSION &&
        cached.schemaVersion === SCHEMA_VERSION &&
        cached.effectiveStartMs === bucket.effectiveStartMs &&
        cached.fullBucketEndMs === bucket.fullBucketEndMs &&
        cached.cohortScope === cohortScope &&
        Array.isArray(cached.events) &&
        Number.isFinite(Number(cached.reconciledCount)) &&
        cached.events.length === Number(cached.reconciledCount);

      if (isSealedHit) {
        bucketsSealedFromCache += 1;
        bucketsComplete += 1;
        for (const ev of cached.events) {
          if (
            ev.ts >= effectiveT0Ms &&
            ev.ts < cutoffExclusiveMs &&
            !mergedByEvent[eventName].has(ev.eventId)
          ) {
            mergedByEvent[eventName].set(ev.eventId, ev);
          }
        }
        continue;
      }

      let res;
      try {
        res = await client.fetchReconciledEventsRange(
          eventName,
          bucket.effectiveStartMs,
          bucket.queryEndExclusiveMs,
        );
      } catch (err) {
        if (err?.code === 'BUDGET_EXHAUSTED' || err?.code === 'GLOBAL_TIMEOUT') {
          backfillPending = true;
          atomicWriteJson(cursorPath, {
            cohortScope,
            t0Ms: effectiveT0Ms,
            cutoffExclusiveMs,
            lastCompletedBucketStartMs: bucket.hourStartMs - ONE_HOUR_MS,
            pausedAtBucketStartMs: bucket.hourStartMs,
            pausedAtEventName: eventName,
            updatedAt: nowMs,
            status: 'BACKFILL_PENDING',
          });
          break;
        }
        throw err;
      }

      bucketsFetched += 1;

      if (!res.ok) {
        reconciliationErrors.push(
          `${eventName} [${new Date(bucket.effectiveStartMs).toISOString()}, ${new Date(bucket.queryEndExclusiveMs).toISOString()}) 对账失败：${res.reason}`,
        );
        atomicWriteJson(filePath, {
          state: 'invalid',
          websiteId,
          cohortScope,
          eventName,
          effectiveStartMs: bucket.effectiveStartMs,
          fullBucketEndMs: bucket.fullBucketEndMs,
          fetchedThroughExclusive: bucket.queryEndExclusiveMs,
          repairedEpoch: requiredEpoch,
          queryVersion: QUERY_VERSION,
          schemaVersion: SCHEMA_VERSION,
          error: res.reason,
          updatedAt: nowMs,
          events: [],
        });
        continue;
      }

      let nextState = 'open';
      if (bucket.coversFullEffectiveRange) {
        nextState = nowMs >= bucket.fullBucketEndMs + sealingDelayMs ? 'sealed' : 'provisional';
      }

      const sanitized = res.events.map((ev) =>
        sanitizeEventForCache(ev, hmacKey, websiteId, cohortScope),
      );

      atomicWriteJson(filePath, {
        state: nextState,
        websiteId,
        cohortScope,
        eventName,
        effectiveStartMs: bucket.effectiveStartMs,
        fullBucketEndMs: bucket.fullBucketEndMs,
        fetchedThroughExclusive: bucket.queryEndExclusiveMs,
        reconciledCount: res.reconciledCount,
        repairedEpoch: requiredEpoch,
        queryVersion: QUERY_VERSION,
        schemaVersion: SCHEMA_VERSION,
        updatedAt: nowMs,
        events: sanitized,
      });

      bucketsComplete += 1;
      for (const ev of sanitized) {
        if (
          ev.ts >= effectiveT0Ms &&
          ev.ts < cutoffExclusiveMs &&
          !mergedByEvent[eventName].has(ev.eventId)
        ) {
          mergedByEvent[eventName].set(ev.eventId, ev);
        }
      }
    }

    if (backfillPending) break;

    atomicWriteJson(cursorPath, {
      cohortScope,
      t0Ms: effectiveT0Ms,
      cutoffExclusiveMs,
      lastCompletedBucketStartMs: bucket.hourStartMs,
      updatedAt: nowMs,
      status: 'IN_PROGRESS',
    });
  }

  // P0-12 / P0-R2-10：全部桶无缺口后执行全期迟到漂移核查；发现漂移时推进 repairEpoch 并作废旧封口桶，
  // 已修复的桶在后续轮次可复用直到全期核对通过后才清除 driftInvalidated
  const autoDriftDue =
    bucketsSealedFromCache > 0 &&
    Number.isFinite(autoDriftIntervalMs) &&
    autoDriftIntervalMs > 0 &&
    (driftState.lastDriftCheckAt === null || nowMs - driftState.lastDriftCheckAt >= autoDriftIntervalMs);
  const shouldRunFullDriftCheck =
    !backfillPending &&
    reconciliationErrors.length === 0 &&
    cutoffExclusiveMs > effectiveT0Ms &&
    (driftState.driftInvalidated || (!skipDriftCheck && (forceFullDriftCheck || autoDriftDue)));

  let driftCheckExecuted = false;
  if (shouldRunFullDriftCheck) {
    driftCheckExecuted = true;
    const driftedEvents = [];
    const nextRepairEpochs = { ...(driftState.repairEpochs ?? {}) };
    for (const eventName of eventNames) {
      try {
        const wholeExact = await client.getExactEventCount(
          eventName,
          effectiveT0Ms,
          cutoffExclusiveMs,
        );
        const cachedUnique = mergedByEvent[eventName].size;
        if (!wholeExact.ok || wholeExact.count !== cachedUnique) {
          driftedEvents.push(eventName);
          nextRepairEpochs[eventName] = Math.max(
            Number(nextRepairEpochs[eventName] ?? 0) + 1,
            nowMs,
          );
          driftAlerts.push(
            `${eventName} 全期迟到漂移：线上精确总数=${wholeExact.count} vs 缓存合并=${cachedUnique}（已推进修复批次并作废旧封口桶，后续轮次将断点续修）`,
          );
          invalidateSealedBucketsForEvent(cacheDir, cohortScope, eventName);
        }
      } catch (err) {
        if (err?.code === 'BUDGET_EXHAUSTED' || err?.code === 'GLOBAL_TIMEOUT') {
          backfillPending = true;
          break;
        }
        throw err;
      }
    }

    if (!backfillPending) {
      if (driftedEvents.length > 0) {
        atomicWriteJson(driftPath, {
          lastDriftCheckAt: nowMs,
          driftInvalidated: true,
          invalidatedEvents: [...new Set([...(driftState.invalidatedEvents ?? []), ...driftedEvents])],
          repairEpochs: nextRepairEpochs,
          lastDriftAlerts: driftAlerts,
          updatedAt: nowMs,
        });
      } else {
        atomicWriteJson(driftPath, {
          lastDriftCheckAt: nowMs,
          driftInvalidated: false,
          invalidatedEvents: [],
          repairEpochs: nextRepairEpochs,
          lastDriftAlerts: [],
          updatedAt: nowMs,
        });
      }
    }
  } else if (
    !backfillPending &&
    reconciliationErrors.length === 0 &&
    !driftState.driftInvalidated &&
    driftState.lastDriftCheckAt === null &&
    bucketsSealedFromCache === 0 &&
    bucketsFetched > 0
  ) {
    atomicWriteJson(driftPath, {
      lastDriftCheckAt: nowMs,
      driftInvalidated: false,
      invalidatedEvents: [],
      repairEpochs: driftState.repairEpochs ?? {},
      lastDriftAlerts: [],
      updatedAt: nowMs,
    });
  } else if (driftState.driftInvalidated && !driftCheckExecuted) {
    driftAlerts.push(
      ...(driftState.lastDriftAlerts.length > 0
        ? driftState.lastDriftAlerts
        : ['存在未完成修复对账的历史漂移失效状态']),
    );
  }

  if (!backfillPending && reconciliationErrors.length === 0 && driftAlerts.length === 0) {
    atomicWriteJson(cursorPath, {
      cohortScope,
      t0Ms: effectiveT0Ms,
      cutoffExclusiveMs,
      lastCompletedBucketStartMs:
        buckets.length > 0 ? buckets[buckets.length - 1].hourStartMs : null,
      updatedAt: nowMs,
      status: 'COMPLETE',
    });
  }

  const eventsByName = {};
  for (const eventName of eventNames) {
    eventsByName[eventName] = filterHalfOpen(
      [...mergedByEvent[eventName].values()],
      effectiveT0Ms,
      cutoffExclusiveMs,
    );
  }

  const allErrors = [...reconciliationErrors, ...driftAlerts];
  return {
    eventsByName,
    backfillPending,
    dataIntegrityOk: !backfillPending && allErrors.length === 0,
    reconciliationErrors,
    driftAlerts,
    driftCheckExecuted,
    expiredHistoryOmitted,
    errors: allErrors,
    stats: {
      bucketsTotal,
      bucketsComplete,
      bucketsFetched,
      bucketsSealedFromCache,
    },
  };
}
