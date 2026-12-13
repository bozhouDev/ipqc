/**
 * 纯埋点辅助函数（零副作用）：
 * - 统一中英文工作台页签、命令 Shell、心跳分桶、报错规则枚举、scan_timing 防重判定与服务端同步事件载荷；
 * - 强制隐私护栏：严禁传入或拼装 IP、token、ASN、PTR 或用户粘贴原文。
 */

import type { CliEgressRelation } from '@/types/ipqc';
import { containsIpLiteral, type UmamiScalar } from './payload';

export type WorkbenchAnalyticsTab = 'check' | 'paths' | 'err' | 'watch';
export type EnRawWorkbenchTab = 'checklist' | 'sync' | 'errors' | 'watch';
export type PathsCmdShell = 'posix' | 'powershell' | 'curl' | 'npx';
export type ExitWatchAction = 'start' | 'stop' | 'export_json';

const SAFE_ENUM_TOKEN_RE = /^[a-z0-9_-]{1,48}$/i;

export function normalizeWorkbenchTab(
  tab: WorkbenchAnalyticsTab | EnRawWorkbenchTab,
): WorkbenchAnalyticsTab {
  switch (tab) {
    case 'checklist':
    case 'check':
      return 'check';
    case 'sync':
    case 'paths':
      return 'paths';
    case 'errors':
    case 'err':
      return 'err';
    case 'watch':
      return 'watch';
  }
}

export function resolvePathsShell(
  cmdMode: 'deep' | 'simple' | 'ipqc-cli',
  os: 'unix' | 'powershell',
): PathsCmdShell {
  if (cmdMode === 'ipqc-cli') return 'npx';
  if (cmdMode === 'simple') return 'curl';
  return os === 'powershell' ? 'powershell' : 'posix';
}

export function bucketWatchBeats(beats: number): '0' | '1-3' | '4-10' | '10+' {
  if (!Number.isFinite(beats) || beats <= 0) return '0';
  if (beats <= 3) return '1-3';
  if (beats <= 10) return '4-10';
  return '10+';
}

export function sanitizeEnumToken(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_ENUM_TOKEN_RE.test(trimmed) || containsIpLiteral(trimmed)) return null;
  return trimmed;
}

/**
 * 构建报错对照器事件载荷：仅允许规则枚举 ID / 预设枚举 ID 与 has_match，绝不接收或回传用户粘贴原文。
 */
export function buildErrorMatcherPayload(input: {
  page: 'claude' | 'en_claude';
  lang: 'zh' | 'en';
  matchedRuleIds: readonly string[];
  preset?: string | null;
}): Record<string, UmamiScalar> {
  const safeIds: string[] = [];
  for (const id of input.matchedRuleIds) {
    const clean = sanitizeEnumToken(id);
    if (clean && !safeIds.includes(clean)) {
      safeIds.push(clean);
    }
    if (safeIds.length >= 4) break;
  }
  const safePreset = sanitizeEnumToken(input.preset);
  const hasMatch = safeIds.length > 0;

  return {
    page: input.page,
    lang: input.lang,
    rule_id: hasMatch ? safeIds.join(',') : 'none',
    ...(safePreset ? { preset: safePreset } : {}),
    has_match: hasMatch,
  };
}

/**
 * 构建出口值守动作载荷。
 */
export function buildExitWatchPayload(input: {
  page: 'claude' | 'en_claude';
  lang: 'zh' | 'en';
  action: ExitWatchAction;
  driftDetected: boolean;
  beats: number;
}): Record<string, UmamiScalar> {
  return {
    page: input.page,
    lang: input.lang,
    action: input.action,
    drift_detected: Boolean(input.driftDetected),
    beats_bucket: bucketWatchBeats(input.beats),
  };
}

/**
 * 判断一轮自检是否应上报 `scan_timing`：
 * 仅当本次会话亲眼观测到 initializing/probing 且完成（排除 10 分钟缓存恢复）并按 startedAt 去重。
 */
export function shouldEmitScanTiming(input: {
  isSelfMode: boolean;
  isComplete: boolean;
  hasReport: boolean;
  startedAt: string | null | undefined;
  hasScanTiming: boolean;
  sawLiveScanStartedAt: string | null;
  lastTrackedStartedAt: string | null;
}): boolean {
  if (
    !input.isSelfMode ||
    !input.isComplete ||
    !input.hasReport ||
    !input.startedAt ||
    !input.hasScanTiming
  ) {
    return false;
  }
  if (input.sawLiveScanStartedAt !== input.startedAt) {
    return false;
  }
  if (input.lastTrackedStartedAt === input.startedAt) {
    return false;
  }
  return true;
}

/**
 * 构建服务端 `cli_session_sync` 零隐私事件载荷。
 */
export function buildCliSessionSyncPayload(input: {
  channel: 'cli_deep' | 'mobile';
  egressRelation?: CliEgressRelation | null;
}): Record<string, UmamiScalar> {
  const relation = input.egressRelation;
  const includeRelation =
    relation === 'exact' ||
    relation === 'dual_stack_same_asn' ||
    relation === 'different';
  return {
    channel: input.channel,
    ok: true,
    ...(includeRelation ? { egress_relation: relation } : {}),
  };
}
