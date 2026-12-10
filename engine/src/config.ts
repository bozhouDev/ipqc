/**
 * 独立评估引擎运行时配置加载器。
 * 所有敏感凭据均仅在运行时从环境变量读取，严禁硬编码或写入日志。
 */

export interface EngineConfig {
  port: number;
  databaseUrl: string;
  sharedSecret: string;
  unboundHost: string;
  unboundPort: number;
  ipapiIsKey: string;
  cfRadarApiToken: string;
  abuseIpDbApiKey: string;
  proxyCheckApiKey: string;
  corsAllowedOrigin: string;
  limits: {
    ipapiDailyLimit: number;
    ipqueryDailyLimit: number;
    cfRadarDailyLimit: number;
    shodanDailyLimit: number;
    abuseIpDbDailyLimit: number;
    proxyCheckDailyLimit: number;
    ipwhoDailyLimit: number;
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function loadEngineConfig(
  env: Record<string, string | undefined> = process.env,
): EngineConfig {
  const ipapiIsKey = (env.IPAPI_IS_KEY || '').trim();
  return {
    port: parsePositiveInt(env.PORT, 4100),
    databaseUrl: (env.DATABASE_URL || '').trim(),
    sharedSecret: (env.ENGINE_SHARED_SECRET || '').trim(),
    unboundHost: (env.UNBOUND_HOST || 'unbound').trim() || 'unbound',
    unboundPort: parsePositiveInt(env.UNBOUND_PORT, 5335),
    ipapiIsKey,
    cfRadarApiToken: (env.CF_RADAR_API_TOKEN || '').trim(),
    abuseIpDbApiKey: (env.ABUSEIPDB_API_KEY || '').trim(),
    proxyCheckApiKey: (env.PROXYCHECK_API_KEY || '').trim(),
    corsAllowedOrigin: (env.CORS_ALLOWED_ORIGIN || 'https://ipqc.cc').trim() || 'https://ipqc.cc',
    limits: {
      ipapiDailyLimit: parsePositiveInt(
        env.IPAPI_IS_DAILY_LIMIT,
        ipapiIsKey ? 9000 : 900,
      ),
      ipqueryDailyLimit: parsePositiveInt(env.IPQUERY_DAILY_LIMIT, 2000),
      cfRadarDailyLimit: parsePositiveInt(env.CF_RADAR_DAILY_LIMIT, 5000),
      shodanDailyLimit: parsePositiveInt(env.SHODAN_DAILY_LIMIT, 2500),
      abuseIpDbDailyLimit: parsePositiveInt(env.ABUSEIPDB_DAILY_LIMIT, 900),
      proxyCheckDailyLimit: parsePositiveInt(env.PROXYCHECK_API_DAILY_LIMIT || env.PROXYCHECK_DAILY_LIMIT, 900),
      ipwhoDailyLimit: parsePositiveInt(env.IPWHO_DAILY_LIMIT, 900),
    },
  };
}
