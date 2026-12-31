/**
 * ipsteady 通用场景推荐引擎（纯本机判定，绝不向服务端上传任何检测明文）。
 *
 * 分层职责：
 * 1. 本模块是默认常驻的产品能力：根据页面意图与本机检测结果，经统一决策返回唯一命中场景、
 *    严格互斥的三态资格（issue / clean_eligible / excluded_or_unknown）、低基数触发原因（trigger）与合规文案；
 * 2. 运行时 AB 控制层（/api/experiments）负责总开关、批次 runId、触发模式、价格锚点、样式、高分角度（cleanAngle）或按需覆写；
 * 3. 跨站外链先经精确白名单校验基础 URL，再仅追加通用批次/样式/匿名实验臂 UTM，绝不外泄 IP、分数或明细检测结论。
 */

import { hasDirectBlacklistHit } from '@/lib/purity/blacklist-fact';
import { isMuseOpenRegion, normalizeCountryCode } from '@/lib/muse/regions';
import type { MuseAssessment, MuseCode } from '@/lib/muse/rules';
import {
  BASE_RULES,
  type Assessment as TikTokAssessment,
  type Code as TikTokCode,
} from '@/lib/tiktok/rules';
import type {
  AiEnvironmentAssessment,
  EgressReport,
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
  'tiktok_ip_check',
  'muse',
] as const;

export const IPSTEADY_AI_PROMO_PAGES = ['claude', 'chatgpt', 'gemini'] as const;

export type IpsteadyAiPromoPage = (typeof IPSTEADY_AI_PROMO_PAGES)[number];

/** C1 实验组（B 臂）单变量按钮文案常量：严格保留推广标识、不承诺保活/不封、不出现第三方代理客户端名 */
export const C1_AI_RISK_VARIANT_CTA = '查看 AI 线路选型表' as const;
export const C1_AI_RISK_VARIANT_COMPACT_CTA = '看线路选型' as const;

export const IPSTEADY_NETWORK_PROMO_PAGES = [
  'ip_outbound_test',
  'dns_leak_test',
  'webrtc_leak_test',
] as const;

export type IpsteadyNetworkPromoPage = (typeof IPSTEADY_NETWORK_PROMO_PAGES)[number];

export type IpsteadyPromoPage =
  | (typeof IPSTEADY_PROMO_PAGES)[number]
  | IpsteadyNetworkPromoPage;

export interface IpsteadyNetworkSignal {
  kind: 'outbound_split' | 'outbound_clean' | 'leak_risk' | 'leak_clean';
}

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

/** 存在明确网络/风险/非住宅/低分痛点的 7 个问题场景 */
export const IPSTEADY_ISSUE_SCENARIO_IDS = [
  'ai_risk',
  'res_fail',
  'blacklist_hit',
  'broadcast_geo',
  'retest_hopping',
  'vps_clean',
  'general_risk',
] as const;

export const IPSTEADY_CLEAN_SCENARIO_IDS = ['res_pass_price', 'clean_price'] as const;

/** 严格互斥三态资格：问题常驻基线 / 明确合格高分 / 未知或不符合 */
export type IpsteadyEligibilityGroup = 'issue' | 'clean_eligible' | 'excluded_or_unknown';

/** 高分合格人群策略包角度：价格锚点比价 vs 主力号独享备线 */
export type IpsteadyCleanAngle = 'price' | 'dedicated';

/** 自检被测出口归属（低基数枚举；lookup 模式或缺失国家码一律记 unknown） */
export type IpsteadyTargetRegionGroup = 'cn' | 'non_cn' | 'unknown';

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
  'muse_guide',
] as const;

export type IpsteadyPromoDestination = (typeof IPSTEADY_PROMO_DESTINATIONS)[number];

export const DEFAULT_IPSTEADY_CREATIVE = 'v4' as const;
export const DEFAULT_IPSTEADY_MONTHLY_PRICE = '$3.90' as const;
export const DEFAULT_IPSTEADY_DISCOUNT_CLAUSE = '本渠道注册新客首单月付首条可享95折' as const;
export const DEFAULT_IPSTEADY_PRICE_ANCHOR =
  `${DEFAULT_IPSTEADY_MONTHLY_PRICE}/月起·${DEFAULT_IPSTEADY_DISCOUNT_CLAUSE}` as const;

/** 经合规审核允许的渠道优惠白名单枚举（禁止热配注入任意未审核促销文案绕过新客/渠道/首条条件） */
export const APPROVED_IPSTEADY_DISCOUNT_CLAUSES = [
  DEFAULT_IPSTEADY_DISCOUNT_CLAUSE,
] as const;

const APPROVED_IPSTEADY_DISCOUNT_CLAUSE_SET = new Set<string>(APPROVED_IPSTEADY_DISCOUNT_CLAUSES);

/** 结构化价格锚点格式：正数金额 `$X.XX/月起` 或 `$X.XX/月起·<经审核优惠白名单枚举>` */
export const STRUCTURED_IPSTEADY_PRICE_ANCHOR_RE =
  /^\$(\d{1,3}(?:\.\d{1,2})?)\/月起(?:·([^<>]{1,40}))?$/;

const MIN_VALID_MONTHLY_PRICE_USD = 0.5;
const MAX_VALID_MONTHLY_PRICE_USD = 999;

export interface ParsedIpsteadyPriceAnchor {
  monthlyPrice: string;
  monthlyRateLabel: string;
  discountClause: string;
  isValidInput: boolean;
}

export function isValidIpsteadyPriceAnchor(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const match = STRUCTURED_IPSTEADY_PRICE_ANCHOR_RE.exec(trimmed);
  if (!match) return false;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < MIN_VALID_MONTHLY_PRICE_USD || num > MAX_VALID_MONTHLY_PRICE_USD) {
    return false;
  }
  const clause = (match[2] ?? '').trim();
  if (clause && !APPROVED_IPSTEADY_DISCOUNT_CLAUSE_SET.has(clause)) {
    return false;
  }
  return true;
}

/**
 * 结构化解析价格与渠道优惠（回应 Codex R2 §3.1 & R3 P0-5）：
 * - 金额严格要求正数（>= $0.50 且 <= $999），优惠短句仅允许经审核枚举；
 * - 统一生成 headline、body、compactBody 与 compactCta，杜绝 $4.50 正文配 $3.90 按钮或任意促销文案绕过条件；
 * - 遇到历史旧锚点或非法值时，金额无效则回退默认金额，优惠短句一律规范为标准渠道新客限定条款。
 */
export function parseIpsteadyPriceAnchor(raw?: string): ParsedIpsteadyPriceAnchor {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const match = STRUCTURED_IPSTEADY_PRICE_ANCHOR_RE.exec(trimmed);
  if (!match) {
    return {
      monthlyPrice: DEFAULT_IPSTEADY_MONTHLY_PRICE,
      monthlyRateLabel: `${DEFAULT_IPSTEADY_MONTHLY_PRICE}/月起`,
      discountClause: DEFAULT_IPSTEADY_DISCOUNT_CLAUSE,
      isValidInput: trimmed === '',
    };
  }
  const num = Number(match[1]);
  const validNum =
    Number.isFinite(num) && num >= MIN_VALID_MONTHLY_PRICE_USD && num <= MAX_VALID_MONTHLY_PRICE_USD;
  const monthlyPrice = validNum ? `$${match[1]}` : DEFAULT_IPSTEADY_MONTHLY_PRICE;
  const rawClause = (match[2] ?? '').trim();
  const validClause = !rawClause || APPROVED_IPSTEADY_DISCOUNT_CLAUSE_SET.has(rawClause);
  const discountClause =
    rawClause && APPROVED_IPSTEADY_DISCOUNT_CLAUSE_SET.has(rawClause)
      ? rawClause
      : DEFAULT_IPSTEADY_DISCOUNT_CLAUSE;
  return {
    monthlyPrice,
    monthlyRateLabel: `${monthlyPrice}/月起`,
    discountClause,
    isValidInput: validNum && validClause,
  };
}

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
  'https://ipsteady.com/muse-static-residential-ip?c=ipqc',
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
  'https://ipsteady.com/muse-static-residential-ip?c=ipqc': 'muse_guide',
};

export function isAllowedIpsteadyHref(raw: unknown): raw is AllowedIpsteadyHref {
  return typeof raw === 'string' && ALLOWED_IPSTEADY_HREF_SET.has(raw);
}

export function resolveIpsteadyDestination(href: AllowedIpsteadyHref): IpsteadyPromoDestination {
  return HREF_TO_DESTINATION[href] ?? 'home';
}

/** 未知/保留哨兵地区码（严禁把 XX/ZZ/T1/A1 等归类为 non_cn 境外出口） */
const UNKNOWN_REGION_SENTINEL_CODES = new Set([
  'XX',
  'ZZ',
  'T1',
  'A1',
  'A2',
  'O1',
  'EU',
  'AP',
  'UN',
]);

/**
 * 派生自检被测出口归属枚举（绝不上传真实 IP 或城市）：
 * - 仅在自检模式（mode === 'self'）且存在有效非哨兵 2 字母国家码时区分 cn / non_cn；
 * - lookup 模式（查询他人 IP）、国家码缺失或哨兵值（XX/ZZ/T1/A1 等）一律返回 unknown。
 */
export function resolveTargetRegionGroup(
  report: IpReport | null | undefined,
  mode: 'self' | 'lookup' = 'self',
): IpsteadyTargetRegionGroup {
  if (mode === 'lookup' || !report || report.isPrivate) return 'unknown';
  const raw = report.geo?.primary?.countryCode;
  if (typeof raw !== 'string') return 'unknown';
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || UNKNOWN_REGION_SENTINEL_CODES.has(code)) return 'unknown';
  return code === 'CN' ? 'cn' : 'non_cn';
}

const SAFE_UTM_TOKEN_RE = /^[a-zA-Z0-9_-]{1,24}$/;

/**
 * 在已通过精确白名单校验的基础 URL 上，仅追加通用批次、物理样式与匿名实验臂 UTM。
 * 问题基线与高分实验共用同一 utm_campaign，高分实验位附通用 _a/_b 后缀；
 * 严格禁止拼入 scenario、trigger、评分、地区、IP 或任何明细查询串（见隐私页第 6 节）。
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
  /** 兼容测试：当未传完整 report 时可显式传分数（无 report 时绝不判 clean_eligible） */
  score?: number | null;
  report?: IpReport | null;
  residentialResult?: ResidentialEvaluationResult | null;
  tiktokAssessment?: TikTokAssessment | null;
  museAssessment?: MuseAssessment | null;
  egress?: EgressReport | null;
  hasLiveOverseasEgress?: boolean;
  aiAssessment?: AiEnvironmentAssessment | null;
  /** 首页本机检测到本次主动重测，或最近两次自检出口 IP 发生变化 */
  hasRetestOrExitChange?: boolean;
  /** 细分：本轮为本机主动点击重测 */
  hasManualRetest?: boolean;
  /** 细分：最近两次本机自检出口 IP 发生变化 */
  hasExitChange?: boolean;
  /** 网络类工具页（查分流 / DNS / WebRTC）完成后的本机低基数结论信号 */
  networkSignal?: IpsteadyNetworkSignal | null;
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
  eligibilityGroup: IpsteadyEligibilityGroup;
  isIssueScenario: boolean;
  isCleanEligible: boolean;
  regionGroup: IpsteadyTargetRegionGroup;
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
  cleanAngle?: IpsteadyCleanAngle;
  scenarioOverrides?: Partial<Record<IpsteadyScenarioId, IpsteadyScenarioOverride>>;
}

const TOOL_SLUG_TO_PROMO_PAGE: Record<string, IpsteadyPromoPage> = {
  'residential-ip-check': 'residential_ip_check',
  'ip-blacklist-check': 'ip_blacklist_check',
  'native-ip-check': 'native_ip_check',
  'vps-ip-check': 'vps_ip_check',
  'tiktok-ip-check': 'tiktok_ip_check',
  muse: 'muse',
};

export function toolIdToPromoPage(toolId: string): IpsteadyPromoPage | null {
  return TOOL_SLUG_TO_PROMO_PAGE[toolId] ?? null;
}

const NETWORK_TOOL_SLUG_TO_PROMO_PAGE: Record<string, IpsteadyNetworkPromoPage> = {
  'ip-outbound-test': 'ip_outbound_test',
  'dns-leak-test': 'dns_leak_test',
  'webrtc-leak-test': 'webrtc_leak_test',
};

export function networkToolIdToPromoPage(toolId: string): IpsteadyNetworkPromoPage | null {
  return NETWORK_TOOL_SLUG_TO_PROMO_PAGE[toolId] ?? null;
}

export function isNetworkPromoPage(page: IpsteadyPromoPage): page is IpsteadyNetworkPromoPage {
  return (
    page === 'ip_outbound_test' ||
    page === 'dns_leak_test' ||
    page === 'webrtc_leak_test'
  );
}

function isAiPage(page: IpsteadyPromoPage): page is 'claude' | 'chatgpt' | 'gemini' {
  return page === 'claude' || page === 'chatgpt' || page === 'gemini';
}

/**
 * 判定是否属于 C1（ai_risk_ab）实验入组目标：
 * 仅中文 /claude、/chatgpt、/gemini 三个 AI 专页命中 ai_risk 且资格为 issue 的报告。
 */
export function isAiRiskPromoTarget(
  page: IpsteadyPromoPage | undefined,
  scenarioId: IpsteadyScenarioId | undefined,
  eligibilityGroup: IpsteadyEligibilityGroup | undefined,
): boolean {
  return (
    page !== undefined &&
    isAiPage(page) &&
    scenarioId === 'ai_risk' &&
    eligibilityGroup === 'issue'
  );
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

function isEligibleReport(report: IpReport | null | undefined): report is IpReport {
  if (!report) return false;
  if (report.isPrivate) return false;
  if (report.dataFreshness?.degraded) return false;
  return getFiniteScore(report) !== null;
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

function hasTkCode(
  assessment: TikTokAssessment | null | undefined,
  ...codes: TikTokCode[]
): boolean {
  if (!assessment) return false;
  return assessment.lines.some(
    (l) => codes.includes(l.code) && (l.disposition === 'counted' || l.disposition === 'note'),
  );
}

export function hasVerifiedOverseasEgress(egress: EgressReport | null | undefined): boolean {
  if (!egress?.endpoints?.length) return false;
  return egress.endpoints.some((ep) => {
    if (ep.category !== 'global' || ep.reachable !== true || ep.status !== 'ok') {
      return false;
    }
    const code = typeof ep.country === 'string' ? ep.country.trim().toUpperCase() : '';
    return (
      /^[A-Z]{2}$/.test(code) &&
      code !== 'CN' &&
      !UNKNOWN_REGION_SENTINEL_CODES.has(code)
    );
  });
}

function hasMuseCode(
  assessment: MuseAssessment | null | undefined,
  ...codes: MuseCode[]
): boolean {
  if (!assessment) return false;
  return assessment.lines.some(
    (l) => codes.includes(l.code) && (l.disposition === 'counted' || l.disposition === 'note'),
  );
}

function isExplicitNonUsMuseTarget(ctx: IpsteadyScenarioContext): boolean {
  const sel = ctx.museAssessment?.selection;
  if (!sel || sel.kind !== 'manual') return false;
  const code = normalizeCountryCode(sel.country);
  return code !== null && code !== 'US';
}

function isMuseTargetDiff(ctx: IpsteadyScenarioContext): boolean {
  return (
    ctx.museAssessment?.country.comparison === 'target_diff' ||
    hasMuseCode(ctx.museAssessment, 'targetDiff')
  );
}

const MUSE_GUIDE_HREF: AllowedIpsteadyHref =
  'https://ipsteady.com/muse-static-residential-ip?c=ipqc';
const PRICING_HREF: AllowedIpsteadyHref = 'https://ipsteady.com/pricing?c=ipqc';

/**
 * AI 专页风险细分（独立于首页黑名单事实判断）：
 * - 'ai_network'：明确的出口 IP / 机房 / 代理 / 正式黑名单 / 稳定性网络扣分；
 * - 'ai_other'：仅存在其他非网络环境扣分或低分，文案保持中性不臆断出口属性。
 */
function resolveAiRiskTrigger(
  report: IpReport | null | undefined,
  aiAssessment: AiEnvironmentAssessment | null | undefined,
): 'ai_network' | 'ai_other' | null {
  const f = report?.flags;
  const hasReportNetworkRisk = Boolean(
    isDatacenterSignal(report) ||
      hasSubleasedOrFakeResSignal(report) ||
      hasDirectBlacklistHit(report) ||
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

interface ScenarioAndEligibility {
  scenarioId: IpsteadyScenarioId;
  trigger: IpsteadyPromoTrigger;
  eligibilityGroup: IpsteadyEligibilityGroup;
}

/**
 * 判定唯一命中的场景、低基数触发原因与严格互斥三态资格（单次决策，供父组件、渲染组件与埋点共用）。
 */
function resolveScenarioAndTrigger(ctx: IpsteadyScenarioContext): ScenarioAndEligibility {
  const { page, report, residentialResult, aiAssessment } = ctx;

  // 0. 网络类工具页（/ip-outbound-test /dns-leak-test /webrtc-leak-test）无数字评分，仅凭本机实测信号决策
  if (isNetworkPromoPage(page)) {
    const kind = ctx.networkSignal?.kind;
    if (!kind) {
      return {
        scenarioId: 'clean_price',
        trigger: 'clean_default',
        eligibilityGroup: 'excluded_or_unknown',
      };
    }
    if (kind === 'outbound_split') {
      return {
        scenarioId: 'retest_hopping',
        trigger: 'exit_changed',
        eligibilityGroup: 'issue',
      };
    }
    if (kind === 'leak_risk') {
      return {
        scenarioId: 'general_risk',
        trigger: 'risk_score',
        eligibilityGroup: 'issue',
      };
    }
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'clean_eligible',
    };
  }

  // 无有效非降级非私网完整报告时：一律 excluded_or_unknown，严禁仅凭裸分数兜底放行（回应 Codex R2 §3.2）
  if (!isEligibleReport(report)) {
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'excluded_or_unknown',
    };
  }

  // 1. AI 专页（/claude /chatgpt /gemini）
  if (isAiPage(page)) {
    const aiTrigger = resolveAiRiskTrigger(report, aiAssessment);
    if (aiTrigger) {
      return { scenarioId: 'ai_risk', trigger: aiTrigger, eligibilityGroup: 'issue' };
    }
    if (isLowScore(report, 80)) {
      return { scenarioId: 'general_risk', trigger: 'risk_score', eligibilityGroup: 'issue' };
    }
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'clean_eligible',
    };
  }

  // 2. 住宅 IP 检测页（/residential-ip-check）：仅四关明确判「真住宅」且分数 >= 80 且无正式黑名单才进入 clean_eligible
  if (page === 'residential_ip_check') {
    if (hasSubleasedOrFakeResSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'res_sublease', eligibilityGroup: 'issue' };
    }
    if (isDatacenterSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'datacenter', eligibilityGroup: 'issue' };
    }
    if (residentialResult?.verdict === '不是住宅') {
      return { scenarioId: 'res_fail', trigger: 'res_not_res', eligibilityGroup: 'issue' };
    }
    if (residentialResult?.verdict === '无法确认') {
      return { scenarioId: 'res_fail', trigger: 'res_unconfirmed', eligibilityGroup: 'issue' };
    }
    if (residentialResult?.verdict === '真住宅') {
      if (hasDirectBlacklistHit(report)) {
        return {
          scenarioId: 'blacklist_hit',
          trigger: 'blacklist_confirmed',
          eligibilityGroup: 'issue',
        };
      }
      if (isLowScore(report, 80)) {
        return { scenarioId: 'general_risk', trigger: 'risk_score', eligibilityGroup: 'issue' };
      }
      return {
        scenarioId: 'res_pass_price',
        trigger: 'res_pass',
        eligibilityGroup: 'clean_eligible',
      };
    }
    // 缺少四关住宅核验结论时不臆断真住宅，标记未知阻止误入高分实验
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'excluded_or_unknown',
    };
  }

  // 3. 黑名单检测页（/ip-blacklist-check）：仅正式黑名单命中才宣称黑名单
  if (page === 'ip_blacklist_check') {
    if (hasDirectBlacklistHit(report)) {
      return {
        scenarioId: 'blacklist_hit',
        trigger: 'blacklist_confirmed',
        eligibilityGroup: 'issue',
      };
    }
    if (hasSubleasedOrFakeResSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'res_sublease', eligibilityGroup: 'issue' };
    }
    if (isDatacenterSignal(report)) {
      return { scenarioId: 'vps_clean', trigger: 'datacenter', eligibilityGroup: 'issue' };
    }
    if (isLowScore(report, 80)) {
      return { scenarioId: 'general_risk', trigger: 'risk_score', eligibilityGroup: 'issue' };
    }
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'clean_eligible',
    };
  }

  // 4. 原生 IP 检测页（/native-ip-check）：专项页保留广播段与国家分歧触发，同时统一拦住正式黑名单命中
  if (page === 'native_ip_check') {
    if (hasDirectBlacklistHit(report)) {
      return {
        scenarioId: 'blacklist_hit',
        trigger: 'blacklist_confirmed',
        eligibilityGroup: 'issue',
      };
    }
    if (hasGeoCountrySplit(report)) {
      return { scenarioId: 'broadcast_geo', trigger: 'geo_country', eligibilityGroup: 'issue' };
    }
    if (hasBroadcastStatus(report)) {
      return {
        scenarioId: 'broadcast_geo',
        trigger: 'broadcast_native_page',
        eligibilityGroup: 'issue',
      };
    }
    if (hasSubleasedOrFakeResSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'res_sublease', eligibilityGroup: 'issue' };
    }
    if (isDatacenterSignal(report)) {
      return { scenarioId: 'vps_clean', trigger: 'datacenter', eligibilityGroup: 'issue' };
    }
    if (isLowScore(report, 80)) {
      return { scenarioId: 'general_risk', trigger: 'risk_score', eligibilityGroup: 'issue' };
    }
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'clean_eligible',
    };
  }

  // 5. VPS IP 检测页（/vps-ip-check）
  if (page === 'vps_ip_check') {
    if (hasDirectBlacklistHit(report)) {
      return {
        scenarioId: 'blacklist_hit',
        trigger: 'blacklist_confirmed',
        eligibilityGroup: 'issue',
      };
    }
    if (isDatacenterSignal(report)) {
      return { scenarioId: 'vps_clean', trigger: 'datacenter', eligibilityGroup: 'issue' };
    }
    if (hasSubleasedOrFakeResSignal(report)) {
      return { scenarioId: 'res_fail', trigger: 'res_sublease', eligibilityGroup: 'issue' };
    }
    if (isLowScore(report, 80)) {
      return { scenarioId: 'general_risk', trigger: 'risk_score', eligibilityGroup: 'issue' };
    }
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'clean_eligible',
    };
  }

  // 5b. TikTok IP 检测页（/tiktok-ip-check）：与 tiktokAssessment 对齐的「红鼻子」4 场景 + 1 禁区判定
  if (page === 'tiktok_ip_check') {
    const tk = ctx.tiktokAssessment;

    // 禁区：评估未完成/证据不足，或跨境店后台且无 IP 侧硬冲突 -> excluded_or_unknown（不渲染推广位）
    if (tk && (tk.status === 'pending' || tk.status === 'insufficient')) {
      return {
        scenarioId: 'clean_price',
        trigger: 'clean_default',
        eligibilityGroup: 'excluded_or_unknown',
      };
    }
    const hasIpSideHardConflict = Boolean(
      tk?.hard.some((code) => BASE_RULES[code]?.scope === 'ip'),
    );
    if (tk?.mode === 'self' && tk.market.kind === 'seller' && !hasIpSideHardConflict) {
      return {
        scenarioId: 'clean_price',
        trigger: 'clean_default',
        eligibilityGroup: 'excluded_or_unknown',
      };
    }

    // 1) 场景 2b：正式黑名单 / 滥用命中
    if (hasDirectBlacklistHit(report) || hasTkCode(tk, 'drop', 'multiAbuse', 'abuse')) {
      return {
        scenarioId: 'blacklist_hit',
        trigger: 'blacklist_confirmed',
        eligibilityGroup: 'issue',
      };
    }
    // 2) 场景 2a-外租：假住宅 / 运营商子段外租 / 住宅代理池
    if (hasSubleasedOrFakeResSignal(report) || hasTkCode(tk, 'sublet', 'pool')) {
      return {
        scenarioId: 'res_fail',
        trigger: 'res_sublease',
        eligibilityGroup: 'issue',
      };
    }
    // 3) 场景 1：共享机房 / 公共 VPS / VPN / 匿名出口
    if (
      isDatacenterSignal(report) ||
      hasTkCode(tk, 'cloud', 'vps', 'vpnExit', 'vpnHost', 'tunnel', 'proxy', 'tor', 'relay')
    ) {
      return {
        scenarioId: 'vps_clean',
        trigger: 'datacenter',
        eligibilityGroup: 'issue',
      };
    }
    // 4) 场景 2a-非住宅：四关反证 / 机构网 / 无法确认
    if (residentialResult?.verdict === '不是住宅' || hasTkCode(tk, 'gateFail', 'institution')) {
      return {
        scenarioId: 'res_fail',
        trigger: 'res_not_res',
        eligibilityGroup: 'issue',
      };
    }
    if (residentialResult?.verdict === '无法确认') {
      return {
        scenarioId: 'res_fail',
        trigger: 'res_unconfirmed',
        eligibilityGroup: 'issue',
      };
    }
    // 5) 场景 2b-邻居：同 /24 重度污染或纯净度 < 80
    if (hasTkCode(tk, 'heavy') || isLowScore(report, 80)) {
      return {
        scenarioId: 'general_risk',
        trigger: 'risk_score',
        eligibilityGroup: 'issue',
      };
    }
    // 6) 场景 3：目标市场不符 / 多库国别分歧 / 跨国广播
    if (
      hasTkCode(tk, 'targetDiff') ||
      tk?.country.comparison === 'different' ||
      hasGeoCountrySplit(report) ||
      hasTkCode(tk, 'geoSplit')
    ) {
      return {
        scenarioId: 'broadcast_geo',
        trigger: 'geo_country',
        eligibilityGroup: 'issue',
      };
    }
    if (hasBroadcastStatus(report) || hasTkCode(tk, 'broadcast')) {
      return {
        scenarioId: 'broadcast_geo',
        trigger: 'broadcast_native_page',
        eligibilityGroup: 'issue',
      };
    }
    // 评估为 partial（缺源且主卡已扣留绿分）时，绝不落入“已过关 / 不用换”
    if (tk?.status === 'partial') {
      return {
        scenarioId: 'clean_price',
        trigger: 'clean_default',
        eligibilityGroup: 'excluded_or_unknown',
      };
    }
    // 7) 场景 4：当前 IP 已过关（含 canStop、仅本机问题 rtc/v6/dns/tz 或 lookup 4/4 真住宅）
    if (residentialResult?.verdict === '真住宅' || hasTkCode(tk, 'accessOk')) {
      return {
        scenarioId: 'res_pass_price',
        trigger: 'res_pass',
        eligibilityGroup: 'clean_eligible',
      };
    }
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'clean_eligible',
    };
  }

  // 5c. Muse 专页（/muse）：与 museAssessment 对齐的「红鼻子」5 场景 + 禁区判定
  if (page === 'muse') {
    const ms = ctx.museAssessment;

    // 禁区：评估未完成 / 证据不足 / 缺源 partial / 地区无法判定 -> excluded_or_unknown（不渲染推广位）
    if (
      ms &&
      (ms.status === 'pending' ||
        ms.status === 'insufficient' ||
        ms.status === 'partial' ||
        ms.country.comparison === 'uncertain')
    ) {
      return {
        scenarioId: 'clean_price',
        trigger: 'clean_default',
        eligibilityGroup: 'excluded_or_unknown',
      };
    }

    const primaryCountry = report.geo?.primary?.countryCode?.trim().toUpperCase() ?? '';
    const isUnknownOrSentinelCountry =
      !/^[A-Z]{2}$/.test(primaryCountry) || UNKNOWN_REGION_SENTINEL_CODES.has(primaryCountry);
    if (isUnknownOrSentinelCountry) {
      return {
        scenarioId: 'clean_price',
        trigger: 'clean_default',
        eligibilityGroup: 'excluded_or_unknown',
      };
    }

    const liveOverseas =
      ctx.mode !== 'lookup' &&
      (Boolean(ctx.hasLiveOverseasEgress) || hasVerifiedOverseasEgress(ctx.egress));
    const isUnsupported = ms
      ? hasMuseCode(ms, 'regionUnsupported') ||
        ms.country.exitInOpenSnapshot === false ||
        ms.country.comparison === 'not_open'
      : !isMuseOpenRegion(primaryCountry);

    if (isUnsupported) {
      // 唯一例外：自检模式主出口直连 CN 但已实测境外全球通道可达（Clash 规则分流）-> 分流未统一
      if (ctx.mode !== 'lookup' && primaryCountry === 'CN' && liveOverseas) {
        return {
          scenarioId: 'retest_hopping',
          trigger: 'exit_changed',
          eligibilityGroup: 'issue',
        };
      }
      return {
        scenarioId: 'clean_price',
        trigger: 'clean_default',
        eligibilityGroup: 'excluded_or_unknown',
      };
    }

    // 1) 正式黑名单 / 滥用命中
    if (hasDirectBlacklistHit(report) || hasMuseCode(ms, 'drop', 'multiAbuse', 'abuse')) {
      return {
        scenarioId: 'blacklist_hit',
        trigger: 'blacklist_confirmed',
        eligibilityGroup: 'issue',
      };
    }
    // 2) 假住宅 / 运营商子段外租 / 住宅代理池
    if (hasSubleasedOrFakeResSignal(report) || hasMuseCode(ms, 'sublet', 'pool')) {
      return {
        scenarioId: 'res_fail',
        trigger: 'res_sublease',
        eligibilityGroup: 'issue',
      };
    }
    // 3) 共享机房 / 公共 VPS / VPN / 匿名出口
    if (
      isDatacenterSignal(report) ||
      hasMuseCode(ms, 'cloud', 'vps', 'vpnExit', 'vpnHost', 'tunnel', 'proxy', 'tor', 'relay')
    ) {
      return {
        scenarioId: 'vps_clean',
        trigger: 'datacenter',
        eligibilityGroup: 'issue',
      };
    }
    // 4) 非住宅 / 四关反证 / 机构网 / 无法确认
    if (residentialResult?.verdict === '不是住宅' || hasMuseCode(ms, 'gateFail', 'institution')) {
      return {
        scenarioId: 'res_fail',
        trigger: 'res_not_res',
        eligibilityGroup: 'issue',
      };
    }
    if (residentialResult?.verdict === '无法确认') {
      return {
        scenarioId: 'res_fail',
        trigger: 'res_unconfirmed',
        eligibilityGroup: 'issue',
      };
    }
    // 5) 同 /24 重度污染或纯净度 < 80
    if (hasMuseCode(ms, 'heavy') || isLowScore(report, 80)) {
      return {
        scenarioId: 'general_risk',
        trigger: 'risk_score',
        eligibilityGroup: 'issue',
      };
    }
    // 6) 多库国别分歧 / 跨国广播 / 目标地区不符
    if (
      hasMuseCode(ms, 'targetDiff') ||
      ms?.country.comparison === 'target_diff' ||
      hasGeoCountrySplit(report) ||
      hasMuseCode(ms, 'geoSplit')
    ) {
      return {
        scenarioId: 'broadcast_geo',
        trigger: 'geo_country',
        eligibilityGroup: 'issue',
      };
    }
    if (hasBroadcastStatus(report) || hasMuseCode(ms, 'broadcast')) {
      return {
        scenarioId: 'broadcast_geo',
        trigger: 'broadcast_native_page',
        eligibilityGroup: 'issue',
      };
    }
    // 7) 过关 / 低风险备线
    if (residentialResult?.verdict === '真住宅' || hasMuseCode(ms, 'accessOk')) {
      return {
        scenarioId: 'res_pass_price',
        trigger: 'res_pass',
        eligibilityGroup: 'clean_eligible',
      };
    }
    return {
      scenarioId: 'clean_price',
      trigger: 'clean_default',
      eligibilityGroup: 'clean_eligible',
    };
  }

  // 6. 首页（/）：问题优先级
  // 1) 外租/假住宅 -> 2) 主卡正式黑名单命中 -> 3) 本轮主动重测/出口变化 -> 4) 国家分歧或低分广播 -> 5) 机房 -> 6) 低分兜底
  if (hasSubleasedOrFakeResSignal(report)) {
    return { scenarioId: 'res_fail', trigger: 'res_sublease', eligibilityGroup: 'issue' };
  }
  if (hasDirectBlacklistHit(report)) {
    return {
      scenarioId: 'blacklist_hit',
      trigger: 'blacklist_confirmed',
      eligibilityGroup: 'issue',
    };
  }
  const retestTrigger = resolveRetestTrigger(ctx);
  if (retestTrigger) {
    return { scenarioId: 'retest_hopping', trigger: retestTrigger, eligibilityGroup: 'issue' };
  }
  if (hasGeoCountrySplit(report)) {
    return { scenarioId: 'broadcast_geo', trigger: 'geo_country', eligibilityGroup: 'issue' };
  }
  if (hasBroadcastStatus(report) && isLowScore(report, 80)) {
    return {
      scenarioId: 'broadcast_geo',
      trigger: 'broadcast_low_score',
      eligibilityGroup: 'issue',
    };
  }
  if (isDatacenterSignal(report)) {
    return { scenarioId: 'vps_clean', trigger: 'datacenter', eligibilityGroup: 'issue' };
  }
  if (isLowScore(report, 80)) {
    return { scenarioId: 'general_risk', trigger: 'risk_score', eligibilityGroup: 'issue' };
  }

  // 首页高分合格（含 lookup 查境外住宅，不再未经四关就归为 res_pass_price）
  return {
    scenarioId: 'clean_price',
    trigger: 'clean_default',
    eligibilityGroup: 'clean_eligible',
  };
}

/** 兼容辅助：判断是否命中问题/低分场景 */
export function isIpsteadyIssueScenario(
  scenarioId: IpsteadyScenarioId,
  score?: number | null,
): boolean {
  if ((IPSTEADY_ISSUE_SCENARIO_IDS as readonly string[]).includes(scenarioId)) {
    return true;
  }
  return typeof score === 'number' && Number.isFinite(score) && score < 80;
}

/** 根据当前页面与本机检测结论，判定唯一命中的场景 ID。 */
export function resolveIpsteadyScenario(ctx: IpsteadyScenarioContext): IpsteadyScenarioId {
  return resolveScenarioAndTrigger(ctx).scenarioId;
}

function buildDefaultCopyForScenario(
  scenarioId: IpsteadyScenarioId,
  trigger: IpsteadyPromoTrigger,
  ctx: IpsteadyScenarioContext,
  priceAnchor: string,
  cleanAngle: IpsteadyCleanAngle,
): IpsteadyScenarioCopy {
  const parsedPrice = parseIpsteadyPriceAnchor(priceAnchor);
  const priceNum = parsedPrice.monthlyPrice;
  const rate = parsedPrice.monthlyRateLabel;
  const discount = parsedPrice.discountClause;
  const priceWithTerms = `${rate}，${discount}（以结算为准）`;
  const isLookup = ctx.mode === 'lookup';
  const isTiktokPage = ctx.page === 'tiktok_ip_check';
  const isMusePage = ctx.page === 'muse';
  const subject = isLookup ? '所查 IP' : '当前出口';
  const cleanSubject = isLookup ? '所查 IP' : '当前检测';

  switch (scenarioId) {
    case 'ai_risk': {
      const platform = isAiPage(ctx.page) ? aiPlatformDisplayName(ctx.page) : 'AI';
      const hasExplicitAiNetworkDeduction = Boolean(
        ctx.aiAssessment?.factors.some(
          (factor) =>
            factor.impact < 0 && (factor.category === 'ip' || factor.category === 'stability'),
        ),
      );
      if (trigger === 'ai_network' && hasExplicitAiNetworkDeduction) {
        return {
          scenarioId,
          href: 'https://ipsteady.com/use-cases/ai?c=ipqc',
          headline: `当前检测到网络或稳定性扣分，主力 ${platform} 可配独享静态住宅 IP`,
          body: `ipsteady 美区原生静态住宅 IP，${priceWithTerms}；租期内一人独享、按时续费保留原 IP，配套常见客户端使用说明，需自备境外网络。`,
          compactBody: `检测到网络或稳定性扣分：ipsteady 美区静态住宅 IP ${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
          cta: '查看 AI 独享方案',
          compactCta: '看 AI 独享',
        };
      }
      return {
        scenarioId,
        href: 'https://ipsteady.com/use-cases/ai?c=ipqc',
        headline: `想给常用 ${platform} 账号配一条固定独享出口？`,
        body: `ipsteady 美区原生静态住宅 IP，${priceWithTerms}；租期内一人独享、按时续费保留原 IP，配套常见客户端使用说明，需自备境外网络。`,
        compactBody: `想给常用 ${platform} 配固定独享出口？ipsteady 美区静态住宅 IP ${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
        cta: '了解 AI 独享方案',
        compactCta: '了解 AI 独享',
      };
    }

    case 'res_fail': {
      const isUnconfirmedOnly = trigger === 'res_unconfirmed';
      const isNonHostingNonRes = trigger === 'res_not_res';

      const headline = isUnconfirmedOnly
        ? `${subject}住宅属性尚无法确认？了解原生静态住宅 IP`
        : isNonHostingNonRes
          ? `${subject}未通过本次住宅核验？了解原生静态住宅 IP`
          : `${subject}测出机房或外租段？了解原生静态住宅 IP`;

      return {
        scenarioId,
        href: isMusePage
          ? MUSE_GUIDE_HREF
          : isTiktokPage
            ? 'https://ipsteady.com/use-cases/tiktok?c=ipqc'
            : 'https://ipsteady.com/static-residential?c=ipqc',
        headline,
        body: isMusePage
          ? `ipsteady 美区原生静态住宅 IP，租期内一人独享，交付核对订单与凭据，上游明确拒单或开通失败实付退回平台钱包；美区 ${priceWithTerms}，需自备境外网络。`
          : isTiktokPage
            ? `ipsteady 原生静态住宅 IP，租期内一人独享，交付核对订单与凭据，上游明确拒单或开通失败实付退回平台钱包；美区 ${priceWithTerms}，需自备境外网络。`
            : `ipsteady 多国原生静态住宅 IP，交付核对订单、数量、凭据与租期，上游明确拒单或开通失败实付退回平台钱包；美区 ${priceWithTerms}，需自备境外网络。`,
        compactBody: `${headline}：美区 ${priceWithTerms}，上游明确拒单或开通失败退回平台钱包，需自备境外网络。`,
        cta: isMusePage ? '看三档选型表' : '查看价格与可选地区',
        compactCta: isMusePage ? '看三档选型' : '看价格与地区',
      };
    }

    case 'blacklist_hit':
      return {
        scenarioId,
        href: isMusePage
          ? MUSE_GUIDE_HREF
          : isTiktokPage
            ? 'https://ipsteady.com/use-cases/tiktok?c=ipqc'
            : 'https://ipsteady.com/static-residential?c=ipqc',
        headline: `${subject}命中公开风险名单？可了解独享静态住宅 IP`,
        body: `如需固定出口，可了解 ipsteady 原生静态住宅 IP：租期内一人独享、按时续费保留原 IP、交付核对订单与凭据；美区 ${priceWithTerms}，需自备境外网络。`,
        compactBody: `${subject}命中公开风险名单？ipsteady 静态住宅 IP 美区 ${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
        cta: isMusePage ? '看美区独享方案' : '了解独享静态住宅 IP',
        compactCta: isMusePage ? '看美区独享' : '了解静态住宅 IP',
      };

    case 'broadcast_geo': {
      const isMuseNonUsTargetDiff =
        isMusePage && isExplicitNonUsMuseTarget(ctx) && isMuseTargetDiff(ctx);
      const useMuseGuide = isMusePage && !isMuseNonUsTargetDiff;
      return {
        scenarioId,
        href: useMuseGuide ? MUSE_GUIDE_HREF : PRICING_HREF,
        headline: useMuseGuide
          ? '希望固定美区原生静态住宅 IP？三档可选 10 Mbps 不限流量'
          : '希望按地区自选静态住宅 IP？多国及地区 10 Mbps 不限流量',
        body: useMuseGuide
          ? `ipsteady 提供美区原生静态住宅 IP，租期内一人独享、按时续费保留原 IP、交付核对订单与凭据；美区 ${priceWithTerms}，需自备境外网络。`
          : isTiktokPage
            ? `ipsteady 支持多国及地区按需选配原生静态住宅 IP，租期内一人独享、按时续费保留原 IP、交付核对订单与凭据；美区 ${priceWithTerms}，需自备境外网络。`
            : `ipsteady 支持多国及地区按需选配原生静态住宅 IP，一人独享、按时续费保留原 IP、交付核对订单与凭据；美区 ${priceWithTerms}，需自备境外网络。`,
        compactBody: useMuseGuide
          ? `固定美区原生静态住宅 IP：ipsteady 美区 ${priceWithTerms}，10 Mbps 不限流量，需自备境外网络。`
          : `按地区自选静态住宅 IP：ipsteady 多国 10 Mbps 不限流量，美区 ${priceWithTerms}，需自备境外网络。`,
        cta: useMuseGuide ? '看美区方案' : '查看价格与可选地区',
        compactCta: useMuseGuide ? '看美区方案' : '按地区看报价',
      };
    }

    case 'retest_hopping':
      if (isMusePage) {
        return {
          scenarioId,
          href: MUSE_GUIDE_HREF,
          headline: '分流未统一？给 Muse 固定美区独享出口',
          body: `ipsteady 美区原生静态住宅 IP 一人独享、按时续费保留原 IP，10 Mbps 不限流量，含 6 个 Muse 域名分流说明；${priceWithTerms}，需自备境外网络。`,
          compactBody: `分流未统一？ipsteady 美区静态住宅 IP ${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
          cta: '看一键分流方案',
          compactCta: '看分流方案',
        };
      }
      if (ctx.page === 'ip_outbound_test') {
        return {
          scenarioId,
          href: 'https://ipsteady.com/static-residential?c=ipqc',
          headline: '多站出口不一致？可为常用业务配一条独享静态住宅 IP',
          body: `ipsteady 原生静态住宅 IP 租期内一人独享、按时续费保留原 IP，10 Mbps 不限流量，配套常见客户端使用说明；美区 ${priceWithTerms}，需自备境外网络。`,
          compactBody: `多站出口不一致？ipsteady 独享静态住宅 IP 美区 ${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
          cta: '了解独享静态住宅 IP',
          compactCta: '了解静态住宅 IP',
        };
      }
      return {
        scenarioId,
        href: 'https://ipsteady.com/static-residential?c=ipqc',
        headline: '需要经常换节点重测？可固定一条独享静态住宅 IP',
        body: `ipsteady 原生静态住宅 IP 租期内一人独享、按时续费保留原 IP，10 Mbps 不限流量，支付后通常约 2 分钟开通；美区 ${priceWithTerms}，需自备境外网络。`,
        compactBody: `需要经常换节点重测？ipsteady 独享静态住宅 IP 美区 ${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
        cta: '了解独享静态住宅 IP',
        compactCta: '了解静态住宅 IP',
      };

    case 'vps_clean':
      if (ctx.page === 'vps_ip_check' && !isLookup) {
        return {
          scenarioId,
          href: 'https://ipsteady.com/static-residential?c=ipqc',
          headline: '已有境外 VPS？可通过 SOCKS5 链式接入静态住宅 IP',
          body: `保留现有境外 VPS 即可通过 SOCKS5 叠加 ipsteady 独享静态住宅 IP，按时续费保留原 IP，10 Mbps 不限流量；美区 ${priceWithTerms}。`,
          compactBody: `已有境外 VPS？可经 SOCKS5 接入 ipsteady 独享静态住宅 IP，按时续费保留原 IP，美区 ${priceWithTerms}。`,
          cta: '了解链式住宅 IP 接入',
          compactCta: '了解链式接入',
        };
      }
      return {
        scenarioId,
        href: isMusePage
          ? MUSE_GUIDE_HREF
          : isTiktokPage
            ? 'https://ipsteady.com/use-cases/tiktok?c=ipqc'
            : 'https://ipsteady.com/static-residential?c=ipqc',
        headline: `${subject}识别为机房段，想配固定独享静态住宅出口？`,
        body: `ipsteady 提供美区原生静态住宅 IP，${priceWithTerms}；一人独享、按时续费保留原 IP，支持 SOCKS5 接入，需自备境外网络。`,
        compactBody: `${subject}为机房段，想配固定独享出口？ipsteady 美区静态住宅 IP ${priceWithTerms}，需自备境外网络。`,
        cta: isMusePage ? '看链式接入方案' : '了解美区静态住宅 IP',
        compactCta: isMusePage ? '看链式接入' : '了解静态住宅 IP',
      };

    case 'general_risk':
      if (ctx.page === 'dns_leak_test' || ctx.page === 'webrtc_leak_test') {
        return {
          scenarioId,
          href: 'https://ipsteady.com/static-residential?c=ipqc',
          headline: '排查完链路后需要稳定出口？了解独享原生静态住宅 IP',
          body: `调好本机代理与 DNS 规则后，可配 ipsteady 独享静态住宅 IP：按时续费保留原 IP，配套常见客户端使用说明；美区 ${priceWithTerms}，需自备境外网络。`,
          compactBody: `调好本机规则后需稳定出口？ipsteady 美区静态住宅 IP ${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
          cta: '了解独享静态住宅 IP',
          compactCta: '了解静态住宅 IP',
        };
      }
      return {
        scenarioId,
        href: isMusePage
          ? MUSE_GUIDE_HREF
          : isTiktokPage
            ? 'https://ipsteady.com/use-cases/tiktok?c=ipqc'
            : 'https://ipsteady.com/static-residential?c=ipqc',
        headline: `${subject}纯净度偏低？可给重要账号备一条独享出口`,
        body: `ipsteady 原生静态住宅 IP 租期内一人独享、按时续费保留原 IP，交付核对订单、数量、凭据与租期；美区 ${priceWithTerms}，需自备境外网络。`,
        compactBody: `${subject}纯净度偏低？ipsteady 原生静态住宅 IP 美区 ${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
        cta: isMusePage ? '看美区独享方案' : '了解独享静态住宅 IP',
        compactCta: isMusePage ? '看美区独享' : '了解静态住宅 IP',
      };

    case 'res_pass_price': {
      const passPrefix = isLookup ? '所查 IP 本次住宅核验通过' : '本次住宅核验通过';
      if (cleanAngle === 'dedicated') {
        return {
          scenarioId,
          href: 'https://ipsteady.com/static-residential?c=ipqc',
          headline: `${passPrefix}，新号或备线可固定一条独享静态住宅 IP`,
          body: `ipsteady 原生静态住宅 IP 单账户独享、按时续费保留原 IP，配套常见客户端及指纹浏览器配置说明；美区 ${priceWithTerms}，需自备境外网络。`,
          compactBody: `${passPrefix}，备线可配 ipsteady 静态住宅 IP：按时续费保留原 IP，美区 ${priceWithTerms}，需自备境外网络。`,
          cta: '了解独享静态住宅 IP',
          compactCta: '了解静态住宅 IP',
        };
      }
      return {
        scenarioId,
        href: 'https://ipsteady.com/pricing?c=ipqc',
        headline: `${passPrefix}，美区原生静态住宅 IP ${rate}`,
        body: `ipsteady 多国可选、10 Mbps 不限流量，${discount}，单笔 3–5 条 98 折（实际优惠以结算为准，不叠加时择优），需自备境外网络。`,
        compactBody: `${passPrefix}，美区静态住宅 IP ${rate}，${discount}；3–5 条 98 折（实际优惠以结算为准，不叠加时择优），需自备境外网络。`,
        cta: '查看价格与可选地区',
        compactCta: `看 ${priceNum} 报价`,
      };
    }

    case 'clean_price':
    default: {
      if (isNetworkPromoPage(ctx.page)) {
        const netPrefix = ctx.page === 'ip_outbound_test' ? '出口核对完成' : '本次检测完成';
        if (cleanAngle === 'dedicated') {
          return {
            scenarioId: 'clean_price',
            href: 'https://ipsteady.com/static-residential?c=ipqc',
            headline: `${netPrefix}，主力账号可备一条独享静态住宅 IP`,
            body: `ipsteady 原生静态住宅 IP 单账户独享、按时续费保留原 IP，配套常见客户端及指纹浏览器配置说明；美区 ${priceWithTerms}，需自备境外网络。`,
            compactBody: `${netPrefix}，备线可配 ipsteady 静态住宅 IP：按时续费保留原 IP，美区 ${priceWithTerms}，需自备境外网络。`,
            cta: '了解独享静态住宅 IP',
            compactCta: '了解静态住宅 IP',
          };
        }
        return {
          scenarioId: 'clean_price',
          href: 'https://ipsteady.com/pricing?c=ipqc',
          headline: `${netPrefix}，美区原生静态住宅 IP ${rate}`,
          body: `ipsteady 多国及地区可选、10 Mbps 不限流量，单账户独享、按时续费保留原 IP；${discount}（以结算为准），需自备境外网络。`,
          compactBody: `${netPrefix}，美区静态住宅 IP ${priceWithTerms}，多国可选 10 Mbps 不限流量，需自备境外网络。`,
          cta: '查看价格与可选地区',
          compactCta: `看 ${priceNum} 报价`,
        };
      }
      if (cleanAngle === 'dedicated') {
        if (isAiPage(ctx.page)) {
          const platform = aiPlatformDisplayName(ctx.page);
          return {
            scenarioId: 'clean_price',
            href: 'https://ipsteady.com/use-cases/ai?c=ipqc',
            headline: `单次高分不等于长期独享，主力 ${platform} 可备固定出口`,
            body: `ipsteady 美区原生静态住宅 IP 单账户独享、按时续费保留原 IP，配套常见客户端使用说明，${priceWithTerms}，需自备境外网络。`,
            compactBody: `单次高分不等于长期独享：主力 ${platform} 可备 ipsteady 静态住宅 IP，${priceWithTerms}，按时续费保留原 IP，需自备境外网络。`,
            cta: '了解 AI 独享方案',
            compactCta: '了解 AI 独享',
          };
        }
        return {
          scenarioId: 'clean_price',
          href: 'https://ipsteady.com/static-residential?c=ipqc',
          headline: `${isLookup ? '所查 IP 得分达标，' : ''}单次高分不等于长期独享，主力号可备静态住宅 IP`,
          body: `ipsteady 原生静态住宅 IP 单账户独享、按时续费保留原 IP，配套常见客户端及指纹浏览器配置说明；美区 ${priceWithTerms}，需自备境外网络。`,
          compactBody: `${isLookup ? '所查 IP 得分达标，' : ''}单次高分不等于长期独享：备线可配 ipsteady 静态住宅 IP，美区 ${priceWithTerms}，需自备境外网络。`,
          cta: '了解独享静态住宅 IP',
          compactCta: '了解静态住宅 IP',
        };
      }
      return {
        scenarioId: 'clean_price',
        href: 'https://ipsteady.com/pricing?c=ipqc',
        headline: `${cleanSubject}得分达标，美区原生静态住宅 IP ${rate}`,
        body: `ipsteady 多国及地区可选、10 Mbps 不限流量，单账户独享、按时续费保留原 IP；${discount}（以结算为准），需自备境外网络。`,
        compactBody: `${cleanSubject}得分达标，美区静态住宅 IP ${priceWithTerms}，多国可选 10 Mbps 不限流量，需自备境外网络。`,
        cta: '查看价格与可选地区',
        compactCta: `看 ${priceNum} 报价`,
      };
    }
  }
}

/**
 * 统一场景决策（单次计算，返回完整资格、展示与埋点元数据）：
 * 1. 先按本机上下文算出唯一场景、触发原因、严格互斥三态资格与出口归属；
 * 2. 如运行时 AB 配置为该场景提供了 scenarioOverrides，则按字段精确覆写；
 * 3. `eligibilityGroup` / `isIssueScenario` / `isCleanEligible` 严格一致，消除父子重复判断。
 */
export function resolveIpsteadyPromoDecision(
  ctx: IpsteadyScenarioContext,
  options: ResolveIpsteadyCopyOptions = {},
): IpsteadyPromoDecision {
  const { scenarioId, trigger, eligibilityGroup } = resolveScenarioAndTrigger(ctx);
  const priceAnchor = options.priceAnchor?.trim() || DEFAULT_IPSTEADY_PRICE_ANCHOR;
  const cleanAngle: IpsteadyCleanAngle = options.cleanAngle === 'dedicated' ? 'dedicated' : 'price';
  const base = buildDefaultCopyForScenario(scenarioId, trigger, ctx, priceAnchor, cleanAngle);
  const override = options.scenarioOverrides?.[scenarioId];

  const pick = (candidate: string | undefined, fallback: string) =>
    typeof candidate === 'string' && candidate.trim() ? candidate.trim() : fallback;

  const finalHref: AllowedIpsteadyHref =
    override && isAllowedIpsteadyHref(override.href) ? override.href : base.href;

  return {
    scenarioId,
    trigger,
    eligibilityGroup,
    isIssueScenario: eligibilityGroup === 'issue',
    isCleanEligible: eligibilityGroup === 'clean_eligible',
    regionGroup: resolveTargetRegionGroup(ctx.report, ctx.mode ?? 'self'),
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

export interface BigSwingPromoVariantCopy {
  href: AllowedIpsteadyHref;
  destination: IpsteadyPromoDestination;
  headline: string;
  monthlyPrice: string;
  features: readonly string[];
  cta: string;
}

// B 版只借用本机判定的场景，不继承可能带价格或其他推广语的基线标题；
// 遵循站长极简优雅设计新宪法：移除所有长免责条款与网络前提，由 ipsteady 站内承接。
function bigSwingHeadline(decision: IpsteadyPromoDecision, ctx: IpsteadyScenarioContext): string {
  const subject = ctx.mode === 'lookup' ? '所查 IP ' : '当前出口';
  switch (decision.scenarioId) {
    case 'ai_risk':
      return isAiPage(ctx.page)
        ? `给 ${aiPlatformDisplayName(ctx.page)} 配静态住宅 IP`
        : '给常用账号配静态住宅 IP';
    case 'clean_price':
      return isAiPage(ctx.page)
        ? `给 ${aiPlatformDisplayName(ctx.page)} 备静态住宅 IP`
        : '想固定一条静态住宅 IP？';
    case 'res_pass_price':
      return '再备一条静态住宅 IP？';
    case 'res_fail':
      if (decision.trigger === 'res_unconfirmed') return '住宅属性待确认？';
      if (decision.trigger === 'res_not_res') return `${subject}非住宅？`;
      return decision.trigger === 'datacenter'
        ? `${subject}是机房段？`
        : '想换原生静态住宅 IP？';
    case 'blacklist_hit':
      return `${subject}命中名单？`;
    case 'retest_hopping':
      return ctx.page === 'ip_outbound_test'
        ? '多站想用同一出口？'
        : '不想来回换节点？';
    case 'broadcast_geo':
      return '按地区选原生静态住宅 IP';
    case 'vps_clean':
      return ctx.page === 'vps_ip_check' && ctx.mode !== 'lookup'
        ? '给 VPS 接静态住宅 IP'
        : `${subject}是机房段？`;
    case 'general_risk':
      return isNetworkPromoPage(ctx.page)
        ? '需要固定静态住宅出口？'
        : `${subject}纯净度偏低？`;
  }
}

export function applyBigSwingPromoVariant(
  decision: IpsteadyPromoDecision,
  ctx: IpsteadyScenarioContext,
  priceAnchor: string = DEFAULT_IPSTEADY_PRICE_ANCHOR,
): BigSwingPromoVariantCopy {
  const { monthlyPrice } = parseIpsteadyPriceAnchor(priceAnchor);
  const isAiRisk = decision.scenarioId === 'ai_risk';
  const href: AllowedIpsteadyHref = isAiRisk
    ? 'https://ipsteady.com/use-cases/ai?c=ipqc'
    : 'https://ipsteady.com/pricing?c=ipqc';
  return {
    href,
    destination: resolveIpsteadyDestination(href),
    headline: bigSwingHeadline(decision, ctx),
    monthlyPrice,
    features: ['一人独享', '10 Mbps 不限流量'],
    cta: isAiRisk ? '查看 AI 线路选型表' : '选地区看报价',
  };
}

export interface HomeSlotMinimalVariantCopy {
  href: AllowedIpsteadyHref;
  destination: IpsteadyPromoDestination;
  headline: string;
  monthlyPrice: string;
  features: readonly string[];
  cta: string;
}

/** 实验 2（promo_home_slot）B 版极简三层卡：沿用原场景白名单去向，零折扣/零细则。 */
export function applyHomeSlotMinimalVariant(
  decision: IpsteadyPromoDecision,
  priceAnchor: string = DEFAULT_IPSTEADY_PRICE_ANCHOR,
): HomeSlotMinimalVariantCopy {
  const { monthlyPrice } = parseIpsteadyPriceAnchor(priceAnchor);
  const href: AllowedIpsteadyHref = isAllowedIpsteadyHref(decision.href)
    ? decision.href
    : 'https://ipsteady.com/static-residential?c=ipqc';
  const destination = resolveIpsteadyDestination(href);
  return {
    href,
    destination,
    headline: '原生静态住宅 IP',
    monthlyPrice,
    features: ['一人独享', '不限流量'],
    cta: destination === 'pricing' ? '选地区看报价' : '查看方案',
  };
}

export interface OfferAiVariantCopy {
  href: AllowedIpsteadyHref;
  destination: IpsteadyPromoDestination;
  headline: string;
  monthlyPrice: string;
  features: readonly string[];
  cta: string;
}

/** 实验 3（promo_offer_ai）B 版 12 格文案矩阵：严格统一白名单 /use-cases/ai?c=ipqc。 */
export function applyOfferAiVariant(
  decision: IpsteadyPromoDecision,
  ctx: IpsteadyScenarioContext,
  priceAnchor: string = DEFAULT_IPSTEADY_PRICE_ANCHOR,
): OfferAiVariantCopy {
  const { monthlyPrice } = parseIpsteadyPriceAnchor(priceAnchor);
  const platform = isAiPage(ctx.page) ? aiPlatformDisplayName(ctx.page) : 'AI';
  let headline: string;
  if (decision.scenarioId === 'ai_risk') {
    headline =
      decision.trigger === 'ai_network'
        ? `给 ${platform} 配固定出口`
        : `${platform} 用哪种线路？`;
  } else if (decision.scenarioId === 'general_risk') {
    headline = `${platform} 换线前先比较`;
  } else {
    headline = `给 ${platform} 备条线路`;
  }
  const href: AllowedIpsteadyHref = 'https://ipsteady.com/use-cases/ai?c=ipqc';
  return {
    href,
    destination: resolveIpsteadyDestination(href),
    headline,
    monthlyPrice,
    features: ['美区静态住宅 IP', '一人独享'],
    cta: '看线路选型表',
  };
}

export interface OfferNonAiVariantCopy {
  href: AllowedIpsteadyHref;
  destination: IpsteadyPromoDestination;
  headline: string;
  monthlyPrice: string;
  features: readonly string[];
  cta: string;
}

const NON_AI_DELIVERY_HREF: AllowedIpsteadyHref =
  'https://ipsteady.com/quality?c=ipqc#delivery-checks';
const NON_AI_FIXED_EXIT_HREF: AllowedIpsteadyHref =
  'https://ipsteady.com/static-residential?c=ipqc#fixed-exit';
const NON_AI_STATIC_HREF: AllowedIpsteadyHref =
  'https://ipsteady.com/static-residential?c=ipqc';
const NON_AI_PRICING_HREF: AllowedIpsteadyHref =
  'https://ipsteady.com/pricing?c=ipqc';

/** 实验 4（promo_offer_non_ai）B 版 16 行文案矩阵与 D/S/F/P 精确白名单路由。 */
export function applyOfferNonAiVariant(
  decision: IpsteadyPromoDecision,
  ctx: IpsteadyScenarioContext,
  priceAnchor: string = DEFAULT_IPSTEADY_PRICE_ANCHOR,
): OfferNonAiVariantCopy {
  const { monthlyPrice } = parseIpsteadyPriceAnchor(priceAnchor);
  const isLookup = ctx.mode === 'lookup';
  let headline: string;
  let features: readonly string[];
  let cta: string;
  let href: AllowedIpsteadyHref;

  switch (decision.scenarioId) {
    case 'res_fail':
      if (decision.trigger === 'res_sublease') {
        headline = '怕买到外租段？';
        features = ['原生住宅 IP', '交付核验'];
      } else if (decision.trigger === 'res_not_res') {
        headline = isLookup ? '买住宅 IP，先看怎么验' : '换住宅 IP，先看怎么验';
        features = ['交付核验', '异常处理'];
      } else if (decision.trigger === 'res_unconfirmed') {
        headline = '住宅属性拿不准？';
        features = ['原生住宅 IP', '交付核验'];
      } else {
        headline = isLookup ? '机房段？看看住宅 IP' : '从机房换到住宅 IP';
        features = ['交付核验', '异常处理'];
      }
      cta = '看核验示例';
      href = NON_AI_DELIVERY_HREF;
      break;

    case 'blacklist_hit':
      headline = isLookup ? '买的 IP 会共享吗？' : '换条 IP，还会共享吗？';
      features = ['静态住宅 IP', '租期内独享'];
      cta = '看独享方案';
      href = NON_AI_STATIC_HREF;
      break;

    case 'broadcast_geo':
      if (decision.trigger === 'geo_country') {
        headline = isLookup ? '按地区选住宅 IP' : '按地区换住宅 IP';
        features = ['原生静态', '一人独享'];
      } else {
        headline = isLookup ? '按地区选原生住宅 IP' : '换一条原生住宅 IP';
        features = ['静态独享', '不限流量'];
      }
      cta = '选地区看报价';
      href = NON_AI_PRICING_HREF;
      break;

    case 'vps_clean':
      if (isLookup) {
        headline = '另选一条住宅出口';
      } else if (ctx.page === 'vps_ip_check') {
        headline = '保留 VPS，加个住宅出口';
      } else {
        headline = '给机房线路加个住宅出口';
      }
      features = ['SOCKS5', '链式接入'];
      cta = '看接入演示';
      href = NON_AI_FIXED_EXIT_HREF;
      break;

    case 'retest_hopping':
      headline =
        ctx.page === 'ip_outbound_test'
          ? '多个站，想用同一出口？'
          : '换节点，出口能不变吗？';
      features = ['静态住宅 IP', '链式接入'];
      cta = '看固定出口演示';
      href = NON_AI_FIXED_EXIT_HREF;
      break;

    case 'general_risk':
      if (ctx.page === 'dns_leak_test' || ctx.page === 'webrtc_leak_test') {
        headline = '排查后想固定出口？';
        features = ['静态住宅 IP', '链式接入'];
        cta = '看接入演示';
        href = NON_AI_FIXED_EXIT_HREF;
      } else {
        headline = isLookup ? '挑一条备用出口' : '想另备一条固定出口？';
        features = ['静态住宅 IP', '一人独享'];
        cta = '看独享方案';
        href = NON_AI_STATIC_HREF;
      }
      break;

    case 'res_pass_price':
      headline = isLookup ? '住宅 IP 月租比一比' : '住宅 IP 备线多少钱？';
      features = ['静态独享', '不限流量'];
      cta = '看月租报价';
      href = NON_AI_PRICING_HREF;
      break;

    case 'clean_price':
    default:
      if (isNetworkPromoPage(ctx.page)) {
        headline = '需要固定住宅出口？';
      } else {
        headline = isLookup ? '按月选静态住宅 IP' : '再备一条住宅 IP？';
      }
      features = ['一人独享', '不限流量'];
      cta = '选地区看报价';
      href = NON_AI_PRICING_HREF;
      break;
  }

  return {
    href,
    destination: resolveIpsteadyDestination(href),
    headline,
    monthlyPrice,
    features,
    cta,
  };
}

/**
 * TikTok 专页「红鼻子」4 场景极简三段式卡片文案（严格零禁词、零客户端名、零版本号、零隐私外泄）。
 */
export function resolveTiktokRedNoseCopy(
  decision: IpsteadyPromoDecision,
  ctx: IpsteadyScenarioContext,
  priceAnchor: string = DEFAULT_IPSTEADY_PRICE_ANCHOR,
): OfferNonAiVariantCopy {
  const { monthlyPrice } = parseIpsteadyPriceAnchor(priceAnchor);
  const isLookup = ctx.mode === 'lookup';
  let headline: string;
  let features: readonly string[];
  let cta: string;
  let href: AllowedIpsteadyHref;

  switch (decision.scenarioId) {
    case 'vps_clean':
      headline = isLookup ? '机房段？换条独享静态住宅 IP' : '给 TikTok 固定一条独享出口';
      features = ['一人独享', '美区可选州'];
      cta = '看手机接入方案';
      href = 'https://ipsteady.com/use-cases/tiktok?c=ipqc';
      break;

    case 'res_fail':
      headline =
        decision.trigger === 'res_sublease'
          ? '怕买到外租段？看三档线路对比'
          : decision.trigger === 'res_unconfirmed'
            ? '住宅待确认？看三档线路对比'
            : '非住宅段？看三档线路对比';
      features = ['标准原生 · 运营商网络', '家庭宽带专线'];
      cta = '看三档选型表';
      href = 'https://ipsteady.com/use-cases/tiktok?c=ipqc';
      break;

    case 'blacklist_hit':
    case 'general_risk':
      headline =
        decision.scenarioId === 'blacklist_hit'
          ? isLookup
            ? '所查 IP 命中名单？看独享出口'
            : '命中公开名单？换一人独享出口'
          : '怕同段受牵连？换一人独享出口';
      features = ['租期内一人独享', '续费保留原 IP'];
      cta = '看三档选型表';
      href = 'https://ipsteady.com/use-cases/tiktok?c=ipqc';
      break;

    case 'broadcast_geo': {
      const isTargetDiff =
        ctx.tiktokAssessment?.country.comparison === 'different' ||
        hasTkCode(ctx.tiktokAssessment, 'targetDiff');
      headline = isTargetDiff
        ? '需要匹配目标市场的固定出口？'
        : decision.trigger === 'geo_country'
          ? '多库地区有分歧？换原生住宅 IP'
          : '广播跨国段？换当地原生住宅 IP';
      features = ['美英日及东南亚 25 国', '一人独享'];
      cta = '选地区看报价';
      href = 'https://ipsteady.com/pricing?c=ipqc';
      break;
    }

    case 'res_pass_price':
    case 'clean_price':
    default: {
      href = isAllowedIpsteadyHref(decision.href)
        ? decision.href
        : 'https://ipsteady.com/pricing?c=ipqc';
      const isDedicatedHref = href === 'https://ipsteady.com/static-residential?c=ipqc';
      headline = isDedicatedHref
        ? isLookup
          ? '所查 IP 已过关 · 了解独享备线'
          : '当前 IP 不用换 · 新号了解独享备线'
        : isLookup
          ? '所查 IP 已过关 · 多号备线比个价'
          : '当前 IP 不用换 · 新号备线比个价';
      features = ['一号一独享', '10M 不限流量'];
      cta = isDedicatedHref ? '查看独享方案' : '看各国月租报价';
      break;
    }
  }

  return {
    href,
    destination: resolveIpsteadyDestination(href),
    headline,
    monthlyPrice,
    features,
    cta,
  };
}

/**
 * Muse 专页「红鼻子」5 场景极简三段式卡片文案（US-first，严格零禁词、零客户端名、零版本号、零隐私外泄）。
 */
export function resolveMuseRedNoseCopy(
  decision: IpsteadyPromoDecision,
  ctx: IpsteadyScenarioContext,
  priceAnchor: string = DEFAULT_IPSTEADY_PRICE_ANCHOR,
): OfferNonAiVariantCopy {
  const { monthlyPrice } = parseIpsteadyPriceAnchor(priceAnchor);
  const isLookup = ctx.mode === 'lookup';
  let headline: string;
  let features: readonly string[];
  let cta: string;
  let href: AllowedIpsteadyHref;

  switch (decision.scenarioId) {
    case 'vps_clean':
      headline = isLookup
        ? '机房段？换一人独享美区静态住宅 IP'
        : '给 Muse 固定一条美区独享静态住宅出口';
      features = ['内置 6 个 Muse 域名', '网页与终端同出口'];
      cta = '看链式接入方案';
      href = MUSE_GUIDE_HREF;
      break;

    case 'retest_hopping':
      headline = '分流未统一？给 Muse 固定美区独享出口';
      features = ['内置 6 个 Muse 域名', '一人独享不跳区'];
      cta = '看一键分流方案';
      href = MUSE_GUIDE_HREF;
      break;

    case 'res_fail':
      headline =
        decision.trigger === 'res_sublease'
          ? '怕买到外租段？看美区三档线路对比'
          : decision.trigger === 'res_unconfirmed'
            ? '住宅待确认？看美区三档线路对比'
            : '非住宅段？看美区三档线路对比';
      features = ['标准原生 · 运营商网络', '家庭宽带专线'];
      cta = '看三档选型表';
      href = MUSE_GUIDE_HREF;
      break;

    case 'blacklist_hit':
    case 'general_risk':
      headline =
        decision.scenarioId === 'blacklist_hit'
          ? isLookup
            ? '所查 IP 命中名单？看美区独享出口'
            : '命中公开名单？换一人独享美区出口'
          : '怕同段受牵连？换一人独享美区出口';
      features = ['租期内一人独享', '续费保留原 IP'];
      cta = '看美区独享方案';
      href = MUSE_GUIDE_HREF;
      break;

    case 'broadcast_geo': {
      const explicitNonUsTarget = isExplicitNonUsMuseTarget(ctx);
      const isTargetDiff = isMuseTargetDiff(ctx);
      if (explicitNonUsTarget && isTargetDiff) {
        headline = '需要匹配所选地区的固定出口？';
        features = ['按需自选地区', '一人独享'];
        cta = '看实时库存报价';
        href = PRICING_HREF;
      } else {
        headline = isTargetDiff
          ? '需要匹配美区的固定独享出口？'
          : decision.trigger === 'geo_country'
            ? '多库地区有分歧？换美区原生静态住宅 IP'
            : '广播跨国段？换美区原生静态住宅 IP';
        features = ['美国三档可选', '一人独享'];
        cta = '看美区方案';
        href = MUSE_GUIDE_HREF;
      }
      break;
    }

    case 'res_pass_price':
    case 'clean_price':
    default: {
      href = isAllowedIpsteadyHref(decision.href) ? decision.href : PRICING_HREF;
      const isDedicatedHref = href === 'https://ipsteady.com/static-residential?c=ipqc';
      headline = isDedicatedHref
        ? isLookup
          ? '所查 IP 已过关 · 了解独享备线'
          : '当前 IP 不用换 · 主力 AI 了解独享备线'
        : isLookup
          ? '所查 IP 已过关 · 多号备线比个价'
          : '当前 IP 不用换 · 主力 AI 备线比个价';
      features = ['Muse 与常用 AI 可共用', '10M 不限流量'];
      cta = isDedicatedHref ? '查看独享方案' : '看月租报价';
      break;
    }
  }

  return {
    href,
    destination: resolveIpsteadyDestination(href),
    headline,
    monthlyPrice,
    features,
    cta,
  };
}
