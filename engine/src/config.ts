/**
 * 独立评估引擎运行时配置加载器。
 * 所有敏感凭据均仅在运行时从环境变量读取，严禁硬编码或写入日志。
 */

import type { InspectCallClass } from './types';

export const DEFAULT_TRUSTED_PROXIES: readonly string[] = [
  '127.0.0.1/8',
  '::1/128',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  'fc00::/7',
  'fe80::/10',
];

export interface QuotaPriorityThresholds {
  self_check: number;
  ip_lookup: number;
  tools_api: number;
}

export interface EngineEnvStatus {
  proxyCheckApiKeyConfigured: boolean;
  proxyCheckDailyLimit: number;
  proxyCheckDailyLimitFromEnv: boolean;
  proxyCheckShadowMode: boolean;
  proxyCheckShadowModeFromEnv: boolean;
  trustedProxiesCount: number;
  trustedProxiesFromEnv: boolean;
}

export interface EngineConfig {
  port: number;
  databaseUrl: string;
  sharedSecret: string;
  unboundHost: string;
  unboundPort: number;
  cfRadarApiToken: string;
  abuseIpDbApiKey: string;
  proxyCheckApiKey: string;
  /** 影子计数模式：无 Key 或显式开启 PROXYCHECK_SHADOW_MODE 时激活，只记需求/峰值/跳过数，不真调上游 */
  proxyCheckShadowMode: boolean;
  /** 环境变量是否显式配置了 PROXYCHECK_SHADOW_MODE */
  proxyCheckShadowModeExplicit: boolean;
  /** proxycheck 按调用类别（self_check > ip_lookup > tools_api）的日额度分级阈值（0..1） */
  proxyCheckPriorityThresholds: QuotaPriorityThresholds;
  /** 无 Postgres 时的本地额度持久化 JSON 文件路径（为空则退回内存） */
  quotaStateFile: string;
  /** /v1/whoami 采信转发头的受信任代理 IP/CIDR 白名单 */
  trustedProxies: string[];
  corsAllowedOrigin: string;
  limits: {
    ipqueryDailyLimit: number;
    cfRadarDailyLimit: number;
    shodanDailyLimit: number;
    abuseIpDbDailyLimit: number;
    proxyCheckDailyLimit: number;
    ipwhoDailyLimit: number;
  };
  /** 面向 /health 展示的脱敏环境变量生效状态（严禁包含任何密钥原文） */
  envStatus: EngineEnvStatus;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): { value: number; fromEnv: boolean } {
  if (raw === undefined || raw.trim() === '') {
    return { value: fallback, fromEnv: false };
  }
  const n = Number(raw.trim());
  if (Number.isInteger(n) && n >= 0) {
    return { value: n, fromEnv: true };
  }
  return { value: fallback, fromEnv: false };
}

function parseOptionalBoolean(raw: string | undefined): boolean | null {
  if (raw === undefined) return null;
  const norm = raw.trim().toLowerCase();
  if (!norm) return null;
  if (norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on') return true;
  if (norm === '0' || norm === 'false' || norm === 'no' || norm === 'off') return false;
  return null;
}

/**
 * 解析 0..1 额度阈值（同时兼容 0.6 或 60 两种写法）。
 */
function parseRatioThreshold(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n < 0) return fallback;
  const normalized = n > 1 && n <= 100 ? n / 100 : n;
  if (normalized > 1) return fallback;
  return Number(normalized.toFixed(4));
}

function parseTrustedProxies(raw: string | undefined): { list: string[]; fromEnv: boolean } {
  if (raw === undefined || raw.trim() === '') {
    return { list: [...DEFAULT_TRUSTED_PROXIES], fromEnv: false };
  }
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'none' || lower === 'off' || lower === 'false') {
    return { list: [], fromEnv: true };
  }
  const list = trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return { list, fromEnv: true };
}

export function getEffectiveLimitForCallClass(
  dailyLimit: number,
  callClass: InspectCallClass | undefined,
  thresholds: QuotaPriorityThresholds,
): number {
  if (dailyLimit <= 0) return 0;
  const effectiveClass: InspectCallClass = callClass ?? 'self_check';
  const ratio = thresholds[effectiveClass] ?? 1;
  if (ratio <= 0) return 0;
  if (ratio >= 1) return dailyLimit;
  return Math.floor(dailyLimit * ratio);
}

export function loadEngineConfig(
  env: Record<string, string | undefined> = process.env,
): EngineConfig {
  const proxyCheckApiKey = (env.PROXYCHECK_API_KEY || '').trim();
  const shadowParsed = parseOptionalBoolean(env.PROXYCHECK_SHADOW_MODE);
  const proxyCheckShadowModeExplicit = shadowParsed !== null;
  // 无 Key 或显式开启 PROXYCHECK_SHADOW_MODE 时默认激活影子模式
  const proxyCheckShadowMode = shadowParsed !== null ? shadowParsed : !proxyCheckApiKey;

  const proxyCheckDailyRaw = env.PROXYCHECK_API_DAILY_LIMIT ?? env.PROXYCHECK_DAILY_LIMIT;
  const proxyCheckDaily = parseNonNegativeInt(proxyCheckDailyRaw, 900);
  const trustedProxiesParsed = parseTrustedProxies(env.TRUSTED_PROXIES);

  const proxyCheckPriorityThresholds: QuotaPriorityThresholds = {
    self_check: parseRatioThreshold(env.PROXYCHECK_SELF_CHECK_THRESHOLD, 1.0),
    ip_lookup: parseRatioThreshold(env.PROXYCHECK_IP_LOOKUP_THRESHOLD, 0.85),
    tools_api: parseRatioThreshold(env.PROXYCHECK_TOOLS_API_THRESHOLD, 0.6),
  };

  return {
    port: parsePositiveInt(env.PORT, 4100),
    databaseUrl: (env.DATABASE_URL || '').trim(),
    sharedSecret: (env.ENGINE_SHARED_SECRET || '').trim(),
    unboundHost: (env.UNBOUND_HOST || 'unbound').trim() || 'unbound',
    unboundPort: parsePositiveInt(env.UNBOUND_PORT, 5335),
    cfRadarApiToken: (env.CF_RADAR_API_TOKEN || '').trim(),
    abuseIpDbApiKey: (env.ABUSEIPDB_API_KEY || '').trim(),
    proxyCheckApiKey,
    proxyCheckShadowMode,
    proxyCheckShadowModeExplicit,
    proxyCheckPriorityThresholds,
    quotaStateFile: (env.ENGINE_QUOTA_STATE_FILE || '').trim(),
    trustedProxies: trustedProxiesParsed.list,
    corsAllowedOrigin: (env.CORS_ALLOWED_ORIGIN || 'https://ipqc.cc').trim() || 'https://ipqc.cc',
    limits: {
      ipqueryDailyLimit: parseNonNegativeInt(env.IPQUERY_DAILY_LIMIT, 2000).value,
      cfRadarDailyLimit: parseNonNegativeInt(env.CF_RADAR_DAILY_LIMIT, 5000).value,
      shodanDailyLimit: parseNonNegativeInt(env.SHODAN_DAILY_LIMIT, 2500).value,
      abuseIpDbDailyLimit: parseNonNegativeInt(env.ABUSEIPDB_DAILY_LIMIT, 900).value,
      proxyCheckDailyLimit: proxyCheckDaily.value,
      ipwhoDailyLimit: parseNonNegativeInt(env.IPWHO_DAILY_LIMIT, 900).value,
    },
    envStatus: {
      proxyCheckApiKeyConfigured: Boolean(proxyCheckApiKey),
      proxyCheckDailyLimit: proxyCheckDaily.value,
      proxyCheckDailyLimitFromEnv: proxyCheckDaily.fromEnv,
      proxyCheckShadowMode,
      proxyCheckShadowModeFromEnv: proxyCheckShadowModeExplicit,
      trustedProxiesCount: trustedProxiesParsed.list.length,
      trustedProxiesFromEnv: trustedProxiesParsed.fromEnv,
    },
  };
}
