/**
 * ipsteady 推广位严格准入与四态展示判据（统一供首页、AI 专页、中文工具页与组件本体复用，回应 P0-04 / P0-05 / r004 P0-5）。
 */

import type { IpReport } from '@/types/ipqc';
import {
  isAiRiskPromoTarget,
  toolIdToPromoPage,
  type IpsteadyEligibilityGroup,
  type IpsteadyPromoPage,
  type IpsteadyScenarioId,
} from '@/lib/promo/ipsteady-scenarios';
import type {
  ExperimentArmParams,
  IpsteadyPromoArmParams,
  IpsteadyTriggerMode,
} from './schema';

export type PromoPresentationMode = 'hidden' | 'baseline' | 'experiment' | 'preview';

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
  /** 允许首页指定 IP 查验完成后展示场景推广（默认 false，保持 AI 专页严禁 lookup 展示） */
  allowLookup?: boolean;
}

/**
 * 首页与 AI 专页统一推广资格：
 * 允许本次实时评分检测完成后及 10 分钟会话缓存恢复（已完整完检且未降级/非私网/有有效分数）展示；
 * 严格排除 SSR、检测中/重测中、域名解析中、待跳转查 IP、离线报错兜底、部分降级结果与空分。
 */
export function isScanEligibleForPromo(input: ScanPromoEligibilityInput): boolean {
  if (!input.mounted) return false;
  if (input.pendingLookupIp || input.resolvingDomain) {
    return false;
  }
  if (!input.allowLookup && (input.isLookup || input.initialLookupIp)) {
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
  /** 住宅页手动补查 RDAP 期间暂时隐藏，完成后按最新四关结论展示 */
  checkingRdap?: boolean;
}

/**
 * 中文地址工具页（住宅 / 黑名单 / 原生 / VPS）推广资格：
 * 仅允许这 4 个中文专项页在当前查询轮次（含自检与指定 IP 验货）正常完成、未降级、非私网且评分有效时展示；
 * 严格排除英文工具页、跨轮次旧结果、RDAP 补查中、加载/报错/降级与空分。
 */
export function isAddressToolEligibleForPromo(input: AddressToolPromoEligibilityInput): boolean {
  if (!input.mounted) return false;
  if (!toolIdToPromoPage(input.toolId)) return false;
  if (input.busy || input.error || input.checkingRdap) return false;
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
  /** 允许无数字评分的网络专项页（查分流 / DNS / WebRTC）凭有效实测信号放行 */
  allowWithoutScore?: boolean;
  compact: boolean;
  /** 当前视口是否为移动端（<768px），供 style='responsive' 解析真实物理样式 */
  isMobileViewport?: boolean;
  expReady: boolean;
  expFailed: boolean;
  specEnabled: boolean;
  /** 显式四态呈现模式：hidden 强制阻断渲染（防未入组/拒绝统计/excluded 漏展 A 臂） */
  presentationMode?: PromoPresentationMode;
  triggerMode?: IpsteadyTriggerMode;
  eligibilityGroup?: IpsteadyEligibilityGroup;
  isIssueScenario?: boolean;
  /** 可选页面与场景标识（供 ai_risk_ab 等单场景实验执行对称分层门控） */
  page?: IpsteadyPromoPage;
  scenarioId?: IpsteadyScenarioId;
  params: ExperimentArmParams | IpsteadyPromoArmParams;
}

/**
 * 推广位最终渲染决策（fail-closed）：
 * - 运行时实验配置未就绪、请求失败或 presentationMode === 'hidden' 时一律不渲染（P0-05 / r004 P0-5）
 * - 严格布尔校验 specEnabled === true 且 params.visible === true（拒绝字符串 "false"）
 * - excluded_or_unknown 资格强制不渲染
 * - 当 triggerMode === 'issue_only' 且未命中问题/低分场景时，不打扰高分纯净用户
 * - style === 'responsive' 按视口宽度解析为真实物理样式（移动端 compact / 桌面端 card）
 */
export function evaluatePromoPresentation(input: PromoPresentationInput): {
  shouldRender: boolean;
  effectiveCompact: boolean;
  effectiveStyle: 'card' | 'compact';
} {
  const hasFiniteScore = typeof input.score === 'number' && Number.isFinite(input.score);
  const hasScoreOrAllowed = hasFiniteScore || Boolean(input.allowWithoutScore);
  const scoreThreshold =
    typeof input.params.onlyWhenScoreBelow === 'number' &&
    Number.isFinite(input.params.onlyWhenScoreBelow)
      ? input.params.onlyWhenScoreBelow
      : 0;
  const passesScoreGate =
    scoreThreshold <= 0 || (hasFiniteScore && (input.score as number) < scoreThreshold);
  const isUnknownEligibility = input.eligibilityGroup === 'excluded_or_unknown';
  const passesTriggerGate =
    !isUnknownEligibility &&
    (input.triggerMode !== 'issue_only' || input.isIssueScenario !== false);

  // r004 / r005 / C1 分层保护：
  // - all_clean_ab：baseline 仅配 issue，experiment 仅配 clean_eligible；
  // - mobile_clean_ab：baseline 允许配 issue（全端问题常驻）与 clean_eligible（电脑端高分常驻），experiment 仅配 clean_eligible（手机高分 AB）；
  // - ai_risk_ab（C1）：仅 AI 专页命中 ai_risk（issue）走 experiment，全站其余页面与非 ai_risk 场景一律走 baseline（v4_price 常驻）。
  let passesPresentationMode = input.presentationMode !== 'hidden';
  if (
    passesPresentationMode &&
    (input.triggerMode === 'all_clean_ab' ||
      input.triggerMode === 'mobile_clean_ab' ||
      input.triggerMode === 'ai_risk_ab')
  ) {
    if (!input.presentationMode) {
      passesPresentationMode = false;
    } else if (input.triggerMode === 'ai_risk_ab') {
      const isAiRiskTarget = isAiRiskPromoTarget(
        input.page,
        input.scenarioId,
        input.eligibilityGroup,
      );
      if (input.presentationMode === 'baseline' && isAiRiskTarget) {
        passesPresentationMode = false;
      } else if (input.presentationMode === 'experiment' && !isAiRiskTarget) {
        passesPresentationMode = false;
      }
    } else if (
      input.triggerMode === 'all_clean_ab' &&
      input.presentationMode === 'baseline' &&
      input.eligibilityGroup !== 'issue'
    ) {
      passesPresentationMode = false;
    } else if (
      input.presentationMode === 'experiment' &&
      input.eligibilityGroup !== 'clean_eligible'
    ) {
      passesPresentationMode = false;
    }
  }

  const effectiveCompact =
    input.params.style === 'responsive'
      ? Boolean(input.isMobileViewport)
      : input.params.style === 'compact'
        ? true
        : input.params.style === 'card'
          ? false
          : input.compact;

  const shouldRender =
    input.ready &&
    hasScoreOrAllowed &&
    input.expReady &&
    !input.expFailed &&
    input.specEnabled === true &&
    input.params.visible === true &&
    passesScoreGate &&
    passesTriggerGate &&
    passesPresentationMode;

  return {
    shouldRender,
    effectiveCompact,
    effectiveStyle: effectiveCompact ? 'compact' : 'card',
  };
}
