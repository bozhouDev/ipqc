/**
 * 稳稳 IP 通用场景推荐引擎（纯本机判定，绝不向服务端上传任何检测明文）。
 *
 * 分层职责：
 * 1. 本模块是默认常驻的产品能力：根据页面意图与本机检测结果，经统一决策返回唯一命中场景、
 *    低基数触发原因（trigger）、问题资格（isIssueScenario）与对应买点文案；
 * 2. 运行时 AB 控制层（/api/experiments）只负责开关、批次 runId、价格锚点（priceAnchor）、
 *    样式、版位、曝光阈值或按需覆写；
 * 3. 跨站外链先经精确白名单校验基础 URL，再仅追加非隐私通用批次/样式 UTM，绝不外泄检测结论。
 */

import { hasConfirmedBlacklistHit } from '@/lib/purity/blacklist-fact';
import type {
  AiEnvironmentAssessment,
  IpReport,
  ResidentialEvaluationResult,
} from '@/types/ipqc';

export const IPSTEADY_PROMO_PAGES = [
  'home',
  'claude',
  'chatgpt',
  'gemini',
  'residential_ip_check',
  'ip_blacklist_check',
  'native_ip_check',
  'vps_ip_check',
] as const;

export type IpsteadyPromoPage = (typeof IPSTEADY_PROMO_PAGES)[number];

export const IPSTEADY_SCENARIO_IDS = [
  'ai_risk',
  'res_fail',
  'blacklist_hit',
  'broadcast_geo',
  'retest_hopping',
  'vps_clean',
  'general_risk',
  'res_pass_price',
  'clean_price',
] as const;

export type IpsteadyScenarioId = (typeof IPSTEADY_SCENARIO_IDS)[number];

/** 存在明确网络/风险/非住宅/低分痛点的 7 个问题场景（区别于高分纯净场景 clean_price / res_pass_price） */
export const IPSTEADY_ISSUE_SCENARIO_IDS = [
  'ai_risk',
  'res_fail',
  'blacklist_hit',
  'broadcast_geo',
  'retest_hopping',
  'vps_clean',
  'general_risk',
] as const;

export const IPSTEADY_PROMO_TRIGGERS = [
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
] as const;

export type IpsteadyPromoTrigger = (typeof IPSTEADY_PROMO_TRIGGERS)[number];

export const IPSTEADY_PROMO_DESTINATIONS = [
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
] as const;

export type IpsteadyPromoDestination = (typeof IPSTEADY_PROMO_DESTINATIONS)[number];

export const DEFAULT_IPSTEADY_CREATIVE = 'v3' as const;
export const DEFAULT_IPSTEADY_PRICE_ANCHOR = '$3.9/月起·首单95折';

export const ALLOWED_IPSTEADY_HREFS = [
  'https://ipsteady.com/?c=ipqc',
  'https://ipsteady.com/pricing?c=ipqc',
  'https://ipsteady.com/static-residential?c=ipqc',
  'https://ipsteady.com/static-residential?c=ipqc#fixed-exit',
  'https://ipsteady.com/quality?c=ipqc',
  'https://ipsteady.com/quality?c=ipqc#delivery-checks',
  'https://ipsteady.com/quality?c=ipqc#risk',
  'https://ipsteady.com/use-cases/ai?c=ipqc',
  'https://ipsteady.com/us-static-residential-proxy?c=ipqc',
  'https://ipsteady.com/verify-residential-ip?c=ipqc',
  'https://ipsteady.com/static-vs-rotating-proxies?c=ipqc',
  'https://ipsteady.com/use-cases/social?c=ipqc',
  'https://ipsteady.com/use-cases/ecommerce?c=ipqc',
  'https://ipsteady.com/use-cases/tiktok?c=ipqc',
] as const;

export type AllowedIpsteadyHref = (typeof ALLOWED_IPSTEADY_HREFS)[number];

const ALLOWED_IPSTEADY_HREF_SET = new Set<string>(ALLOWED_IPSTEADY_HREFS);

const HREF_TO_DESTINATION: Record<AllowedIpsteadyHref, IpsteadyPromoDestination> = {
  'https://ipsteady.com/?c=ipqc': 'home',
  'https://ipsteady.com/pricing?c=ipqc': 'pricing',
  'https://ipsteady.com/static-residential?c=ipqc': 'static_residential',
  'https://ipsteady.com/static-residential?c=ipqc#fixed-exit': 'static_residential_fixed_exit',
  'https://ipsteady.com/quality?c=ipqc': 'quality',
  'https://ipsteady.com/quality?c=ipqc#delivery-checks': 'quality_delivery_checks',
  'https://ipsteady.com/quality?c=ipqc#risk': 'quality_risk',
  'https://ipsteady.com/use-cases/ai?c=ipqc': 'use_cases_ai',
  'https://ipsteady.com/us-static-residential-proxy?c=ipqc': 'us_static',
  'https://ipsteady.com/verify-residential-ip?c=ipqc': 'verify_res',
  'https://ipsteady.com/static-vs-rotating-proxies?c=ipqc': 'static_vs_rotating',
  'https://ipsteady.com/use-cases/social?c=ipqc': 'social',
  'https://ipsteady.com/use-cases/ecommerce?c=ipqc': 'ecommerce',
  'https://ipsteady.com/use-cases/tiktok?c=ipqc': 'tiktok',
};

export function isAllowedIpsteadyHref(raw: unknown): raw is AllowedIpsteadyHref {
  return typeof raw === 'string' && ALLOWED_IPSTEADY_HREF_SET.has(raw);
}

export function resolveIpsteadyDestination(href: AllowedIpsteadyHref): IpsteadyPromoDestination {
  return HREF_TO_DESTINATION[href] ?? 'home';
}

const SAFE_UTM_TOKEN_RE = /^[a-zA-Z0-9_-]{1,24}$/;

/**
 * 在已通过精确白名单校验的基础 URL 上，仅追加非隐私、低基数的通用批次/素材/实验臂 UTM。
 * 严格禁止拼入 scenario、trigger、评分、IP 或任意查询串，遵守隐私页第 6 节承诺。
 */
export function appendSafePromoUtm(
  baseHref: AllowedIpsteadyHref,
  opts: {
    runId?: string;
    style?: 'card' | 'compact';
    creative?: string;
    arm?: 'control' | 'variant' | 'excluded' | 'off';
  } = {},
): string {
  const safeBase: AllowedIpsteadyHref = isAllowedIpsteadyHref(baseHref)
    ? baseHref
    : 'https://ipsteady.com/?c=ipqc';
  const url = new URL(safeBase);
  const rawRun = (opts.runId ?? '').trim();
  const cleanRun = SAFE_UTM_TOKEN_RE.test(rawRun) ? rawRun : 'default';
  const cleanStyle = opts.style === 'card' ? 'card' : 'compact';
  const rawCreative = (opts.creative ?? DEFAULT_IPSTEADY_CREATIVE).trim();
  const cleanCreative = SAFE_UTM_TOKEN_RE.test(rawCreative)
    ? rawCreative
    : DEFAULT_IPSTEADY_CREATIVE;
  const armSuffix =
    opts.arm === 'control' ? '_a' : opts.arm === 'variant' ? '_b' : '';

  url.searchParams.set('utm_source', 'ipqc');
  url.searchParams.set('utm_medium', 'referral');
  url.searchParams.set('utm_campaign', `promo_${cleanRun}`);
  url.searchParams.set('utm_content', `${cleanStyle}_${cleanCreative}${armSuffix}`);
  return url.toString();
}

export interface IpsteadyScenarioContext {
  page: IpsteadyPromoPage;
  mode?: 'self' | 'lookup';
  report?: IpReport | null;
  residentialResult?: ResidentialEvaluationResult | null;
  aiAssessment?: AiEnvironmentAssessment | null;
  /** 首页本机检测到本次会话主动重测，或最近两次自检出口 IP 发生变化 */
  hasRetestOrExitChange?: boolean;
  /** 细分：本次会话主动点击重测 */
  hasManualRetest?: boolean;
  /** 细分：最近两次本机自检出口 IP 发生变化 */
  hasExitChange?: boolean;
}

export interface IpsteadyScenarioCopy {
  scenarioId: IpsteadyScenarioId;
  href: AllowedIpsteadyHref;
  headline: string;
  body: string;
  compactBody: string;
  cta: string;
  compactCta: string;
}

export interface IpsteadyPromoDecision extends IpsteadyScenarioCopy {
  trigger: IpsteadyPromoTrigger;
  isIssueScenario: boolean;
  destination: IpsteadyPromoDestination;
  creative: typeof DEFAULT_IPSTEADY_CREATIVE;
}

export interface IpsteadyScenarioOverride {
  href?: AllowedIpsteadyHref;
  headline?: string;
  body?: string;
  compactBody?: string;
  cta?: string;
  compactCta?: string;
}

export interface ResolveIpsteadyCopyOptions {
  priceAnchor?: string;
  scenarioOverrides?: Partial<Record<IpsteadyScenarioId, IpsteadyScenarioOverride>>;
}

const TOOL_SLUG_TO_PROMO_PAGE: Record<string, IpsteadyPromoPage> = {
  'residential-ip-check': 'residential_ip_check',
  'ip-blacklist-check': 'ip_blacklist_check',
  'native-ip-check': 'native_ip_check',
  'vps-ip-check': 'vps_ip_check',
};

export function toolIdToPromoPage(toolId: string): IpsteadyPromoPage | null {
  return TOOL_SLUG_TO_PROMO_PAGE[toolId] ?? null;
}

function isAiPage(page: IpsteadyPromoPage): page is 'claude' | 'chatgpt' | 'gemini' {
  return page === 'claude' || page === 'chatgpt' || page === 'gemini';
}

function aiPlatformDisplayName(page: 'claude' | 'chatgpt' | 'gemini'): string {
  if (page === 'claude') return 'Claude';
  if (page === 'chatgpt') return 'ChatGPT';
  return 'Gemini';
}

function getFiniteScore(report: IpReport | null | undefined): number | null {
  const s = report?.score?.value;
  return typeof s === 'number' && Number.isFinite(s) ? s : null;
}

function hasSubleasedOrFakeResSignal(report: IpReport | null | undefined): boolean {
  if (!report) return false;
  return (
    report.subleaseInfo?.status === 'subleased_hosting' ||
    report.ipTypeReasonCode === 'curated_isp_proxy_asn'
  );
}

function isDatacenterSignal(report: IpReport | null | undefined): boolean {
  if (!report) return false;
  return report.ipType === 'datacenter' || Boolean(report.flags?.isDatacenter);
}

function isLowScore(report: IpReport | null | undefined, threshold = 80): boolean {
  const score = getFiniteScore(report);
  return score !== null && score < threshold;
}

function hasGeoCountrySplit(report: IpReport | null | undefined): boolean {
  return report?.geo?.discrepancyLevel === 'country';
}

function hasBroadcastStatus(report: IpReport | null | undefined): boolean {
  return report?.nativeCheck?.status === 'broadcast';
}

/**
 * AI 专页风险细分（独立于首页黑名单事实判断）：
 * - 'ai_network'：明确的出口 IP / 机房 / 代理 / 正式黑名单 / 稳定性网络扣分；
 * - 'ai_other'：仅存在其他非网络环境扣分或低分，文案保持中性不臆断“共享出口”。
 */
function resolveAiRiskTrigger(
  report: IpReport | null | undefined,
  aiAssessment: AiEnvironmentAssessment | null | undefined,
): 'ai_network' | 'ai_other' | null {
  const f = report?.flags;
  const hasReportNetworkRisk = Boolean(
    isDatacenterSignal(report) ||
      hasSubleasedOrFakeResSignal(report) ||
      hasConfirmedBlacklistHit(report) ||
      f?.isProxy ||
      f?.isVpn ||
      f?.isBotProxy ||
      f?.isTor,
  );

  if (aiAssessment) {
    const hasIpOrStabilityDeduction = aiAssessment.factors.some(
      (factor) => factor.impact < 0 && (factor.category === 'ip' || factor.category === 'stability'),
    );
    const hasAnyDeduction = aiAssessment.factors.some((factor) => factor.impact < 0);
    if (hasIpOrStabilityDeduction || hasReportNetworkRisk) {
      return 'ai_network';
    }
    if (
      (aiAssessment.tier !== 'minimal' && aiAssessment.tier !== 'low') ||
      (aiAssessment.tier === 'low' && aiAssessment.score < 85 && hasAnyDeduction)
    ) {
      return 'ai_other';
    }
  }

  if (!report) return null;
  if (hasReportNetworkRisk) return 'ai_network';
  if ((report.externalConsensus?.abuserVotes ?? 0) > 0 || isLowScore(report, 80)) {
    return 'ai_other';
  }
  return null;
}

function resolveRetestTrigger(ctx: IpsteadyScenarioContext): 'manual_retest' | 'exit_changed' | null {
  if (ctx.mode === 'lookup') return null;
  if (ctx.hasManualRetest) return 'manual_retest';
  if (ctx.hasExitChange) return 'exit_changed';
  if (ctx.hasRetestOrExitChange) return 'manual_retest';
  return null;
}

/**
 * 判定唯一命中的场景与低基数触发原因（单次决策，供父组件、渲染组件与埋点共同消费）。
 */
function resolveScenarioAndTrigger(
  ctx: IpsteadyScenarioContext,
): { scenarioId: IpsteadyScenarioId; trigger: IpsteadyPromoTrigger } {
  const { page, report, residentialResult, aiAssessment } = ctx;

  // 1. AI 专页（/claude /chatgpt /gemini）
  if (isAiPage(page)) {
    const aiTrigger = resolveAiRiskTrigger(report, aiAssessment);
    if (aiTrigger) return { scenarioId: 'ai_risk', trigger: aiTrigger };
    return { scenarioId: 'clean_price', trigger: 'clean_default' };
  }

  // 2. 住宅 IP 检测页（/residential-ip-check）
  if (page === 'residential_ip_check') {
    if (hasSubleasedOrFakeResSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'res_sublease' };
    }
    if (isDatacenterSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'datacenter' };
    }
    if (residentialResult?.verdict === '不是住宅') {
      return { scenarioId: 'res_fail', trigger: 'res_not_res' };
    }
    if (residentialResult?.verdict === '无法确认') {
      return { scenarioId: 'res_fail', trigger: 'res_unconfirmed' };
    }
    if (residentialResult?.verdict === '真住宅' || report?.ipType === 'residential') {
      return { scenarioId: 'res_pass_price', trigger: 'res_pass' };
    }
    return { scenarioId: 'res_fail', trigger: 'res_unconfirmed' };
  }

  // 3. 黑名单检测页（/ip-blacklist-check）：仅正式黑名单命中才宣称黑名单
  if (page === 'ip_blacklist_check') {
    if (hasConfirmedBlacklistHit(report)) {
      return { scenarioId: 'blacklist_hit', trigger: 'blacklist_confirmed' };
    }
    if (hasSubleasedOrFakeResSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'res_sublease' };
    }
    if (isDatacenterSignal(report)) {
      return { scenarioId: 'vps_clean', trigger: 'datacenter' };
    }
    if (isLowScore(report, 80)) {
      return { scenarioId: 'general_risk', trigger: 'risk_score' };
    }
    return { scenarioId: 'clean_price', trigger: 'clean_default' };
  }

  // 4. 原生 IP 检测页（/native-ip-check）：专项页保留广播段与国家分歧触发
  if (page === 'native_ip_check') {
    if (hasGeoCountrySplit(report)) {
      return { scenarioId: 'broadcast_geo', trigger: 'geo_country' };
    }
    if (hasBroadcastStatus(report)) {
      return { scenarioId: 'broadcast_geo', trigger: 'broadcast_native_page' };
    }
    if (hasSubleasedOrFakeResSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'res_sublease' };
    }
    if (isDatacenterSignal(report)) {
      return { scenarioId: 'vps_clean', trigger: 'datacenter' };
    }
    if (isLowScore(report, 80)) {
      return { scenarioId: 'general_risk', trigger: 'risk_score' };
    }
    return { scenarioId: 'clean_price', trigger: 'clean_default' };
  }

  // 5. VPS IP 检测页（/vps-ip-check）
  if (page === 'vps_ip_check') {
    if (hasConfirmedBlacklistHit(report)) {
      return { scenarioId: 'blacklist_hit', trigger: 'blacklist_confirmed' };
    }
    if (isDatacenterSignal(report)) {
      return { scenarioId: 'vps_clean', trigger: 'datacenter' };
    }
    if (hasSubleasedOrFakeResSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'res_sublease' };
    }
    if (isLowScore(report, 80)) {
      return { scenarioId: 'general_risk', trigger: 'risk_score' };
    }
    return { scenarioId: 'clean_price', trigger: 'clean_default' };
  }

  // 6. 首页（/）：r002 新优先级
  // 1) 外租/假住宅 -> 2) 主卡正式黑名单命中 -> 3) 主动重测/出口变化 -> 4) 国家分歧或低分广播 -> 5) 机房 -> 6) 低分兜底
  if (hasSubleasedOrFakeResSignal(report)) {
    return { scenarioId: 'res_fail', trigger: 'res_sublease' };
  }
  if (hasConfirmedBlacklistHit(report)) {
    return { scenarioId: 'blacklist_hit', trigger: 'blacklist_confirmed' };
  }
  const retestTrigger = resolveRetestTrigger(ctx);
  if (retestTrigger) {
    return { scenarioId: 'retest_hopping', trigger: retestTrigger };
  }
  if (hasGeoCountrySplit(report)) {
    return { scenarioId: 'broadcast_geo', trigger: 'geo_country' };
  }
  if (hasBroadcastStatus(report) && isLowScore(report, 80)) {
    return { scenarioId: 'broadcast_geo', trigger: 'broadcast_low_score' };
  }
  if (isDatacenterSignal(report)) {
    return { scenarioId: 'vps_clean', trigger: 'datacenter' };
  }
  if (isLowScore(report, 80)) {
    return { scenarioId: 'general_risk', trigger: 'risk_score' };
  }
  if (
    ctx.mode === 'lookup' &&
    report?.ipType === 'residential' &&
    report.geo?.primary?.countryCode &&
    report.geo.primary.countryCode !== 'CN'
  ) {
    return { scenarioId: 'res_pass_price', trigger: 'res_pass' };
  }
  return { scenarioId: 'clean_price', trigger: 'clean_default' };
}

/** 判断是否命中问题/低分触发门槛（90+ 分纯净或仅高分广播段返回 false，不打扰纯净用户） */
export function isIpsteadyIssueScenario(
  scenarioId: IpsteadyScenarioId,
  score?: number | null,
): boolean {
  if ((IPSTEADY_ISSUE_SCENARIO_IDS as readonly string[]).includes(scenarioId)) {
    return true;
  }
  return typeof score === 'number' && Number.isFinite(score) && score < 80;
}

/** 根据当前页面与本机检测结论，判定唯一命中的高意图场景 ID。 */
export function resolveIpsteadyScenario(ctx: IpsteadyScenarioContext): IpsteadyScenarioId {
  return resolveScenarioAndTrigger(ctx).scenarioId;
}

function buildDefaultCopyForScenario(
  scenarioId: IpsteadyScenarioId,
  trigger: IpsteadyPromoTrigger,
  ctx: IpsteadyScenarioContext,
  priceAnchor: string,
): IpsteadyScenarioCopy {
  const price = priceAnchor.trim() || DEFAULT_IPSTEADY_PRICE_ANCHOR;

  switch (scenarioId) {
    case 'ai_risk': {
      const platform = isAiPage(ctx.page) ? aiPlatformDisplayName(ctx.page) : 'AI';
      if (trigger === 'ai_other') {
        return {
          scenarioId,
          href: 'https://ipsteady.com/use-cases/ai?c=ipqc',
          headline: `想给常用 ${platform} 账号配一条长期固定出口？`,
          body: `稳稳 IP 提供美区独享静态住宅 IP ${price}，一人独享、续费保留原 IP，支持通过常用代理客户端接入网页或终端（需自备境外网络）。`,
          compactBody: `想给常用 ${platform} 账号配一条固定出口？稳稳 IP 美区独享静态家宽 ${price}，续费不换 IP，支持网页与终端接入（需自备境外网络）。`,
          cta: '了解独享家宽',
          compactCta: '了解独享家宽',
        };
      }
      return {
        scenarioId,
        href: 'https://ipsteady.com/use-cases/ai?c=ipqc',
        headline: `主力 ${platform} 账号，还在用共享/机房出口凑合？`,
        body: `别拿几十美金的订阅和工作流去赌公共节点。稳稳 IP 美区独享静态家宽 ${price}，一人独享、续费保留原 IP，支持通过常用代理客户端接入网页或终端（需自备境外网络）。`,
        compactBody: `主力 ${platform} 账号别拿共享出口凑合：稳稳 IP 美区独享静态家宽 ${price}，续费不换 IP，支持网页与终端链式接入（需自备境外网络）。`,
        cta: '配一条独享家宽',
        compactCta: '配独享家宽',
      };
    }

    case 'res_fail': {
      const isUnconfirmedOnly = trigger === 'res_unconfirmed';
      const isNonHostingNonRes = trigger === 'res_not_res';

      const headline = isUnconfirmedOnly
        ? '住宅属性还无法确认？买住宅 IP 别再开盲盒'
        : isNonHostingNonRes
          ? '未通过住宅核验？买住宅 IP 别再开盲盒'
          : '测出机房或外租段？买住宅 IP 别再开盲盒';

      return {
        scenarioId,
        href: 'https://ipsteady.com/quality?c=ipqc#delivery-checks',
        headline,
        body: `与其买完再回来踩坑验货，稳稳 IP 交付前自动体检类型、地区一致率与风险分，不达标自动换。美区真实原生家宽 ${price}（需自备境外网络）。`,
        compactBody: `${headline} 稳稳 IP 交付前自动体检类型、地区与风险分，不达标自动换，美区 ${price}（需自备境外网络）。`,
        cta: '看先验再交的家宽',
        compactCta: '看先验家宽',
      };
    }

    case 'blacklist_hit':
      return {
        scenarioId,
        href: 'https://ipsteady.com/quality?c=ipqc#risk',
        headline: '这条 IP 命中了风险名单？换一条长期固定独享出口',
        body: `如果需要长期固定出口，可以了解稳稳 IP 独享静态家宽：租期内一人独享、交付前自动核验风险分、续费保留原 IP。美区 ${price}（需自备境外网络）。`,
        compactBody: `这条 IP 命中了风险名单？如果需要长期固定出口，可以了解稳稳 IP 独享静态家宽，美区 ${price}（需自备境外网络）。`,
        cta: '换干净独享家宽',
        compactCta: '换独享家宽',
      };

    case 'broadcast_geo':
      return {
        scenarioId,
        href: 'https://ipsteady.com/pricing?c=ipqc',
        headline: '希望不同平台识别出的地区更一致？按国家选固定家宽',
        body: `稳稳 IP 支持按国家和运营商选择固定住宅 IP，交付前核验多库地区信息，按月续费保留原 IP。美区 ${price}（需自备境外网络）。`,
        compactBody: `希望不同平台识别出的地区更一致？可以按国家和运营商选择固定住宅 IP，交付前核验地区信息，美区 ${price}（需自备境外网络）。`,
        cta: '按地区挑选家宽',
        compactCta: '按地区挑选',
      };

    case 'retest_hopping':
      return {
        scenarioId,
        href: 'https://ipsteady.com/static-residential?c=ipqc#fixed-exit',
        headline: '还在反复切节点、每次换网都要重新测？',
        body: `与其每周花精力赌干净节点，不如固定一条一人独享、续费保留原 IP 的静态家宽，美区 ${price}，省心用到期（需自备境外网络）。`,
        compactBody: `还在反复切节点重测？不如固定一条一人独享、续费保留原 IP 的静态家宽，美区 ${price}（需自备境外网络）。`,
        cta: '固定一条省心出口',
        compactCta: '固定独享出口',
      };

    case 'vps_clean':
      if (ctx.page === 'vps_ip_check') {
        return {
          scenarioId,
          href: 'https://ipsteady.com/static-residential?c=ipqc#fixed-exit',
          headline: '已有境外 VPS？可以通过 SOCKS5 接入独享静态住宅 IP',
          body: `不用推倒重搭现有线路——稳稳 IP 提供 SOCKS5 独享静态住宅 IP，可保留现有 VPS 线路并叠加住宅出口，美区 ${price}。`,
          compactBody: `已有境外 VPS？可以通过 SOCKS5 接入稳稳 IP 独享静态住宅 IP，保留现有线路并增加住宅出口，美区 ${price}。`,
          cta: '了解链式家宽落地',
          compactCta: '了解家宽落地',
        };
      }
      return {
        scenarioId,
        href: 'https://ipsteady.com/static-residential?c=ipqc#fixed-exit',
        headline: '想给常用账号固定一个独享出口？',
        body: `当前识别为数据中心/机房段。稳稳 IP 提供美区独享静态住宅 IP，${price}，续费保留原 IP，可接入现有境外网络。`,
        compactBody: `想给常用账号固定一个独享出口？稳稳 IP 提供美区静态住宅 IP，${price}，可接入现有境外网络。`,
        cta: '了解美区静态家宽',
        compactCta: '了解静态家宽',
      };

    case 'general_risk':
      return {
        scenarioId,
        href: 'https://ipsteady.com/static-residential?c=ipqc',
        headline: '当前出口风险分偏低？给重要账号备一条独享出口',
        body: `稳稳 IP 提供美区独享静态住宅 IP，租期内一人独享、续费保留原 IP，交付前自动核验类型与地区信息，${price}（需自备境外网络）。`,
        compactBody: `当前出口风险分偏低？如果想换一条长期固定的独享出口，可以看看稳稳 IP 静态住宅 IP，美区 ${price}（需自备境外网络）。`,
        cta: '了解独享静态家宽',
        compactCta: '了解静态家宽',
      };

    case 'res_pass_price':
      return {
        scenarioId,
        href: 'https://ipsteady.com/pricing?c=ipqc',
        headline: `美国独享静态住宅 IP 只要 ${price}，比价或批量维护可以直接对照`,
        body: `交付前自动体检、一人独享、续费不换原 IP；3 条起享阶梯折扣，支持自定义备注与 AdsPower / 比特浏览器一键导出，微信/支付宝 2 分钟开通（需自备境外网络）。`,
        compactBody: `美国独享静态家宽只要 ${price}，交付前自动体检、3 条起阶梯折扣，支持指纹浏览器一键导出（需自备境外网络）。`,
        cta: '查看价格与阶梯折扣',
        compactCta: '看价格与折扣',
      };

    case 'clean_price':
    default:
      return {
        scenarioId: 'clean_price',
        href: 'https://ipsteady.com/static-residential?c=ipqc',
        headline: `美国独享静态住宅 IP 只要 ${price}，给重要账号备一条独立固定出口`,
        body: `不必等现有线路出问题或多账号关联才临时找——一人独享、续费保留原 IP，支持多国运营商自选与指纹浏览器导出（需自备境外网络）。`,
        compactBody: `美国独享静态家宽只要 ${price}，一人独享、续费保留原 IP，适合给重要账号备一条独立固定出口（需自备境外网络）。`,
        cta: `看看 ${price} 家宽`,
        compactCta: price === DEFAULT_IPSTEADY_PRICE_ANCHOR ? '看 $3.9·95折' : `看 ${price}`,
      };
  }
}

/**
 * 统一场景决策（单次计算，返回完整展示与埋点元数据）：
 * 1. 先按本机上下文算出默认场景、触发原因与文案（自动注入 priceAnchor）；
 * 2. 如运行时 AB 配置为该场景提供了 scenarioOverrides，则按字段精确覆写；
 * 3. `isIssueScenario` 与最终 `scenarioId` 严格一致，消除父组件/子组件重复判断。
 */
export function resolveIpsteadyPromoDecision(
  ctx: IpsteadyScenarioContext,
  options: ResolveIpsteadyCopyOptions = {},
): IpsteadyPromoDecision {
  const { scenarioId, trigger } = resolveScenarioAndTrigger(ctx);
  const priceAnchor = options.priceAnchor?.trim() || DEFAULT_IPSTEADY_PRICE_ANCHOR;
  const base = buildDefaultCopyForScenario(scenarioId, trigger, ctx, priceAnchor);
  const override = options.scenarioOverrides?.[scenarioId];

  const pick = (candidate: string | undefined, fallback: string) =>
    typeof candidate === 'string' && candidate.trim() ? candidate.trim() : fallback;

  const finalHref: AllowedIpsteadyHref =
    override && isAllowedIpsteadyHref(override.href) ? override.href : base.href;

  return {
    scenarioId,
    trigger,
    isIssueScenario: (IPSTEADY_ISSUE_SCENARIO_IDS as readonly string[]).includes(scenarioId),
    destination: resolveIpsteadyDestination(finalHref),
    creative: DEFAULT_IPSTEADY_CREATIVE,
    href: finalHref,
    headline: pick(override?.headline, base.headline),
    body: pick(override?.body, base.body),
    compactBody: pick(override?.compactBody, base.compactBody),
    cta: pick(override?.cta, base.cta),
    compactCta: pick(override?.compactCta, base.compactCta),
  };
}

/**
 * 兼容旧导出：返回场景文案字段。
 */
export function resolveIpsteadyScenarioCopy(
  ctx: IpsteadyScenarioContext,
  options: ResolveIpsteadyCopyOptions = {},
): IpsteadyScenarioCopy {
  const d = resolveIpsteadyPromoDecision(ctx, options);
  return {
    scenarioId: d.scenarioId,
    href: d.href,
    headline: d.headline,
    body: d.body,
    compactBody: d.compactBody,
    cta: d.cta,
    compactCta: d.compactCta,
  };
}
