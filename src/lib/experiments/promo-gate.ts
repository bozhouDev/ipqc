/**
 * 稳稳 IP 推广位严格准入与展示判据（统一供首页、/claude、/residential-ip-check 与组件本体复用，回应 P0-04 / P0-05）。
 */

import type { IpReport } from '@/types/ipqc';
import type { ExperimentArmParams, IpsteadyPromoArmParams } from './schema';

export interface ScanPromoEligibilityInput {
  mounted: boolean;
  restoredFromCache: boolean;
  isLookup: boolean;
  initialLookupIp: string | null | undefined;
  pendingLookupIp: string | null | undefined;
  resolvingDomain: boolean;
  phase: string;
  isScanning: boolean;
  hasRealIpReport: boolean;
  report: IpReport | null;
  error: string | null | undefined;
  reportFailure: string | null | undefined;
}

/**
 * 首页与 AI 专页统一推广资格：
 * 仅当本次实时自检评分全部正常结束后返回 true；
 * 严格排除 SSR、10 分钟会话缓存恢复、指定 IP/域名查询、检测中/重测中、离线报错兜底、部分降级结果与空分。
 */
export function isScanEligibleForPromo(input: ScanPromoEligibilityInput): boolean {
  if (!input.mounted) return false;
  if (input.restoredFromCache) return false;
  if (input.isLookup || input.initialLookupIp || input.pendingLookupIp || input.resolvingDomain) {
    return false;
  }
  if (input.phase !== 'complete' || input.isScanning) return false;
  if (!input.hasRealIpReport || !input.report) return false;
  if (input.error || input.reportFailure) return false;
  if (input.report.isPrivate) return false;
  if (input.report.dataFreshness.degraded) return false;
  const score = input.report.score?.value;
  return typeof score === 'number' && Number.isFinite(score);
}

export interface AddressToolPromoEligibilityInput {
  mounted: boolean;
  toolId: string;
  target: string | null;
  round: number;
  resultForTarget: string | null | undefined;
  resultForRound: number | undefined;
  busy: boolean;
  error: string;
  report: IpReport | null | undefined;
}

/**
 * 住宅 IP 专项页严格推广资格（P0-04）：
 * 仅允许 /residential-ip-check 本机自检当前轮次正常完成、未降级、非私网且评分有效。
 */
export function isAddressToolEligibleForPromo(input: AddressToolPromoEligibilityInput): boolean {
  if (!input.mounted) return false;
  if (input.toolId !== 'residential-ip-check') return false;
  if (input.target) return false;
  if (input.busy || input.error) return false;
  if (input.resultForTarget !== input.target || input.resultForRound !== input.round) return false;
  if (!input.report) return false;
  if (input.report.isPrivate) return false;
  if (input.report.dataFreshness.degraded) return false;
  const score = input.report.score?.value;
  return typeof score === 'number' && Number.isFinite(score);
}

export interface PromoPresentationInput {
  ready: boolean;
  score: number | null;
  compact: boolean;
  expReady: boolean;
  expFailed: boolean;
  specEnabled: boolean;
  params: ExperimentArmParams | IpsteadyPromoArmParams;
}

/**
 * 推广位最终渲染决策（fail-closed）：
 * - 运行时实验配置未就绪或请求失败时一律不渲染，杜绝先闪默认文案再异步隐藏（P0-05）
 * - 严格布尔校验 specEnabled === true 且 params.visible === true（拒绝字符串 "false"）
 */
export function evaluatePromoPresentation(input: PromoPresentationInput): {
  shouldRender: boolean;
  effectiveCompact: boolean;
  effectiveStyle: 'card' | 'compact';
} {
  const hasFiniteScore = typeof input.score === 'number' && Number.isFinite(input.score);
  const scoreThreshold =
    typeof input.params.onlyWhenScoreBelow === 'number' &&
    Number.isFinite(input.params.onlyWhenScoreBelow)
      ? input.params.onlyWhenScoreBelow
      : 0;
  const passesScoreGate =
    scoreThreshold <= 0 || (hasFiniteScore && (input.score as number) < scoreThreshold);
  const effectiveCompact =
    input.params.style === 'compact'
      ? true
      : input.params.style === 'card'
        ? false
        : input.compact;
  const shouldRender =
    input.ready &&
    hasFiniteScore &&
    input.expReady &&
    !input.expFailed &&
    input.specEnabled === true &&
    input.params.visible === true &&
    passesScoreGate;
  return {
    shouldRender,
    effectiveCompact,
    effectiveStyle: effectiveCompact ? 'compact' : 'card',
  };
}
