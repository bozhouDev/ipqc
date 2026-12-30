/**
 * 独立商业变现实验 v3 磁盘存储（与 v1/v2 物理分离，共用全局写锁）。
 *
 * 保护原则（闭环 Codex P0-8 & P1-1）：
 * - v3 缺失时返回安全待机 default（enabled=false, active=null）；
 * - v3 损坏、超限、Schema 非法或声明的 baseV2Version 与磁盘 v2 不一致时，
 *   仅返回 v3 的 corrupt_fallback（HTTP 503），绝不破坏 /api/experiments（v1/v2）或 L1；
 * - 若底层 v2 的 ipsteady_promo 不满足常驻 4 条件，有效视图自动降级为 inactive；
 * - 若底层 v2 的 home_baseline 仍在活跃期（mode !== 'off'），强制要求 excludeActiveL1Cohort === true。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  buildDefaultPromoAbV3Config,
  MAX_PROMO_AB_CONFIG_BYTES,
  promoAbV3ConfigSchema,
  type PromoAbV3Config,
} from './promo-ab-schema';
import {
  ConfigVersionConflictError,
  getRuntimeExperimentsV2Config,
  resolvePromoAbV3ConfigPath,
  withGlobalExperimentsLock,
} from './store';

const RECHECK_INTERVAL_MS = 5_000;

export type PromoAbConfigSource = 'default' | 'override' | 'corrupt_fallback';

export interface PromoAbV3StoreState {
  source: PromoAbConfigSource;
  baseV2Version: number | null;
  config: PromoAbV3Config | null;
  error: string | null;
}

interface CachedPromoAbState {
  v3Path: string;
  checkedAtMs: number;
  state: PromoAbV3StoreState;
}

let cachedPromoAbState: CachedPromoAbState | null = null;

export function resetPromoAbV3StoreCache(): void {
  cachedPromoAbState = null;
}

function isV2PromoStandingBaseline(
  v2: ReturnType<typeof getRuntimeExperimentsV2Config>,
): boolean {
  const promo = v2.rawV2?.experiments.ipsteady_promo ?? v2.rawV1?.experiments.ipsteady_promo;
  if (!promo) return false;
  return (
    promo.enabled === true &&
    promo.mode === 'off' &&
    promo.triggerMode === 'all' &&
    promo.control.visible === true &&
    promo.variant.visible === true
  );
}

function resolveV2CurrentVersion(
  v2: ReturnType<typeof getRuntimeExperimentsV2Config>,
): number | null {
  if (v2.source === 'corrupt_fallback') return null;
  if (v2.rawV2) return v2.rawV2.version;
  if (v2.rawV1) return v2.rawV1.version;
  return null;
}

export function getPromoAbV3Config(options?: {
  forceReload?: boolean;
  env?: Record<string, string | undefined>;
  nowMs?: number;
}): PromoAbV3StoreState {
  const env = options?.env ?? process.env;
  const nowMs = options?.nowMs ?? Date.now();
  const v3Path = resolvePromoAbV3ConfigPath(env);

  if (
    !options?.forceReload &&
    cachedPromoAbState &&
    cachedPromoAbState.v3Path === v3Path &&
    nowMs - cachedPromoAbState.checkedAtMs < RECHECK_INTERVAL_MS
  ) {
    return cachedPromoAbState.state;
  }

  const v2 = getRuntimeExperimentsV2Config({ forceReload: Boolean(options?.forceReload), env, nowMs });
  const baseV2Version = resolveV2CurrentVersion(v2);

  let state: PromoAbV3StoreState;
  if (!fs.existsSync(v3Path)) {
    state = {
      source: 'default',
      baseV2Version,
      config: buildDefaultPromoAbV3Config(),
      error: null,
    };
  } else {
    try {
      const stat = fs.lstatSync(v3Path);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error('PROMO_AB_V3_INVALID_FILE_TYPE');
      }
      if (stat.size > MAX_PROMO_AB_CONFIG_BYTES) {
        throw new Error(`PROMO_AB_V3_TOO_LARGE:${stat.size}`);
      }
      const rawText = fs.readFileSync(v3Path, 'utf8');
      const parsedJson = JSON.parse(rawText);
      const parsed = promoAbV3ConfigSchema.safeParse(parsedJson);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        throw new Error(
          `PROMO_AB_V3_SCHEMA_INVALID:${firstIssue?.path.join('.') ?? 'root'}:${firstIssue?.message ?? 'invalid'}`,
        );
      }

      const cfg = parsed.data;
      if (cfg.baseV2Version !== undefined && cfg.baseV2Version !== null) {
        if (baseV2Version === null || cfg.baseV2Version !== baseV2Version) {
          throw new Error(
            `PROMO_AB_V3_BASE_V2_MISMATCH:expected=${cfg.baseV2Version},actual=${String(baseV2Version)}`,
          );
        }
      }

      // 若底层 v2 异常或广告未处于常驻基线（mode=off, enabled=true），有效视图自动停用新层
      const standingOk = v2.source !== 'corrupt_fallback' && isV2PromoStandingBaseline(v2);
      const effectiveConfig: PromoAbV3Config =
        !standingOk && cfg.enabled
          ? {
              ...cfg,
              enabled: false,
            }
          : cfg;

      state = {
        source: 'override',
        baseV2Version,
        config: effectiveConfig,
        error: null,
      };
    } catch (err) {
      state = {
        source: 'corrupt_fallback',
        baseV2Version,
        config: null,
        error: err instanceof Error ? err.message : 'PROMO_AB_V3_READ_FAILED',
      };
    }
  }

  cachedPromoAbState = {
    v3Path,
    checkedAtMs: nowMs,
    state,
  };
  return state;
}

export function writePromoAbV3Config(
  nextConfig: PromoAbV3Config,
  options: {
    expectedVersion: number;
    env?: Record<string, string | undefined>;
    nowMs?: number;
  },
): PromoAbV3Config {
  if (!Number.isInteger(options.expectedVersion) || options.expectedVersion < 0) {
    throw new ConfigVersionConflictError('写入 promo-ab-v3 必须提供合法 expectedVersion');
  }
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const v3Path = resolvePromoAbV3ConfigPath(env);

  return withGlobalExperimentsLock(
    () => {
      const v2 = getRuntimeExperimentsV2Config({ forceReload: true, env, nowMs });
      if (v2.source === 'corrupt_fallback') {
        throw new Error(`底层 v2 配置损坏（${v2.error ?? 'corrupt'}），拒绝写入 promo-ab-v3`);
      }

      const activating =
        nextConfig.enabled === true &&
        nextConfig.active !== null &&
        nextConfig.active.mode !== 'off';

      if (activating && !isV2PromoStandingBaseline(v2)) {
        throw new Error(
          '启用 promo-ab-v3 前，底层 ipsteady_promo 必须满足常驻 4 条件：enabled=true, mode=off, triggerMode=all, control/variant.visible=true',
        );
      }

      const l1Active = Boolean(v2.rawV2 && v2.rawV2.experiments.home_baseline.mode !== 'off');
      if (activating && l1Active && nextConfig.active?.excludeActiveL1Cohort !== true) {
        throw new Error(
          '底层 home_baseline（L1）仍在活跃/随访期时，promo-ab-v3 必须设置 excludeActiveL1Cohort=true',
        );
      }

      const exists = fs.existsSync(v3Path);
      const curState = getPromoAbV3Config({ forceReload: true, env, nowMs });
      if (curState.source === 'corrupt_fallback') {
        throw new ConfigVersionConflictError(
          `当前 promo-ab-v3 文件损坏（${curState.error}），请先人工核查备份再写入`,
        );
      }
      const curVersion = exists ? (curState.config?.version ?? 0) : 0;
      if (curVersion !== options.expectedVersion) {
        throw new ConfigVersionConflictError(
          `promo-ab-v3 版本冲突：预期 version=${options.expectedVersion}，当前磁盘 version=${curVersion}`,
        );
      }

      const validated = promoAbV3ConfigSchema.parse({
        ...nextConfig,
        baseV2Version:
          nextConfig.baseV2Version !== undefined
            ? nextConfig.baseV2Version
            : resolveV2CurrentVersion(v2),
      });

      const body = `${JSON.stringify(validated, null, 2)}\n`;
      if (Buffer.byteLength(body, 'utf8') > MAX_PROMO_AB_CONFIG_BYTES) {
        throw new Error('promo-ab-v3 配置超过体积上限 16KB');
      }

      fs.mkdirSync(path.dirname(v3Path), { recursive: true });
      const tmpPath = `${v3Path}.tmp.${process.pid}.${nowMs}`;
      fs.writeFileSync(tmpPath, body, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, v3Path);

      resetPromoAbV3StoreCache();
      const verified = getPromoAbV3Config({ forceReload: true, env, nowMs });
      if (verified.source === 'corrupt_fallback' || !verified.config) {
        throw new Error(`写入后回读校验 promo-ab-v3 失败：${verified.error}`);
      }
      return verified.config;
    },
    { env, nowFn: () => nowMs },
  );
}
