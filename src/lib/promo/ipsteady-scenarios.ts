/**
 * 稳稳 IP 通用场景推荐引擎（纯本机判定，绝不向服务端上传任何检测明文）。
 *
 * 分层职责：
 * 1. 本模块是默认常驻的产品能力：根据页面意图与本机检测结果，命中唯一最具转化力的场景并生成对应买点文案；
 * 2. 运行时 AB 控制层（/api/experiments）只负责开关、价格/折扣锚点（priceAnchor）、样式、曝光阈值或按需覆写，
 *    彻底取代旧的单一通用文案。
 */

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
  'res_pass_price',
  'clean_price',
] as const;

export type IpsteadyScenarioId = (typeof IPSTEADY_SCENARIO_IDS)[number];

/** 存在明确网络/风险/非住宅痛点的 6 个场景（区别于高分纯净场景 clean_price / res_pass_price） */
export const IPSTEADY_ISSUE_SCENARIO_IDS = [
  'ai_risk',
  'res_fail',
  'blacklist_hit',
  'broadcast_geo',
  'retest_hopping',
  'vps_clean',
] as const;

/** 判断是否命中问题/低分触发门槛（90+ 分干净住宅/骨干出口返回 false，不打扰纯净用户） */
export function isIpsteadyIssueScenario(
  scenarioId: IpsteadyScenarioId,
  score?: number | null,
): boolean {
  if ((IPSTEADY_ISSUE_SCENARIO_IDS as readonly string[]).includes(scenarioId)) {
    return true;
  }
  return typeof score === 'number' && Number.isFinite(score) && score < 80;
}

export const DEFAULT_IPSTEADY_PRICE_ANCHOR = '$3.9/月起';

export const ALLOWED_IPSTEADY_HREFS = [
  'https://ipsteady.com/?c=ipqc',
  'https://ipsteady.com/pricing?c=ipqc',
  'https://ipsteady.com/static-residential?c=ipqc',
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

export function isAllowedIpsteadyHref(raw: unknown): raw is AllowedIpsteadyHref {
  return typeof raw === 'string' && ALLOWED_IPSTEADY_HREF_SET.has(raw);
}

export interface IpsteadyScenarioContext {
  page: IpsteadyPromoPage;
  mode?: 'self' | 'lookup';
  report?: IpReport | null;
  residentialResult?: ResidentialEvaluationResult | null;
  aiAssessment?: AiEnvironmentAssessment | null;
  /** 首页本机检测到本次会话主动重测，或最近两次自检出口 IP 发生变化 */
  hasRetestOrExitChange?: boolean;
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

function hasBlacklistOrAbuseSignal(report: IpReport | null | undefined): boolean {
  if (!report) return false;
  const dnsblSubstantiveListed = (report.dnsblResults ?? []).some(
    (z) => z.status === 'listed' && z.category !== 'policy_info',
  );
  const f = report.flags;
  const offlineHit = Boolean(
    (f?.ipsumHits ?? 0) > 0 ||
      f?.inBitwire ||
      f?.inSpamhausDrop ||
      f?.inAsnDrop ||
      (f?.blacklistHitCount ?? 0) > 0,
  );
  const abuserHit = (report.externalConsensus?.abuserVotes ?? 0) > 0;
  const lowScore = typeof report.score?.value === 'number' && report.score.value < 70;
  return dnsblSubstantiveListed || offlineHit || abuserHit || lowScore;
}

function hasBroadcastOrGeoSplitSignal(report: IpReport | null | undefined): boolean {
  if (!report) return false;
  return (
    report.nativeCheck?.status === 'broadcast' || report.geo?.discrepancyLevel === 'country'
  );
}

function hasAiRiskSignal(
  report: IpReport | null | undefined,
  aiAssessment: AiEnvironmentAssessment | null | undefined,
): boolean {
  if (aiAssessment) {
    const hasIpOrStabilityDeduction = aiAssessment.factors.some(
      (f) => f.impact < 0 && (f.category === 'ip' || f.category === 'stability'),
    );
    const hasAnyDeduction = aiAssessment.factors.some((f) => f.impact < 0);
    if (
      hasIpOrStabilityDeduction ||
      (aiAssessment.tier !== 'minimal' && aiAssessment.tier !== 'low') ||
      (aiAssessment.tier === 'low' && aiAssessment.score < 85 && hasAnyDeduction)
    ) {
      return true;
    }
  }
  if (!report) return false;
  const f = report.flags;
  const score = report.score?.value;
  return (
    isDatacenterSignal(report) ||
    hasSubleasedOrFakeResSignal(report) ||
    Boolean(f?.isProxy || f?.isVpn || f?.isBotProxy || f?.isTor) ||
    hasBlacklistOrAbuseSignal(report) ||
    (typeof score === 'number' && score < 80)
  );
}

/**
 * 根据当前页面与本机检测结论，判定唯一命中的高意图场景 ID。
 */
export function resolveIpsteadyScenario(ctx: IpsteadyScenarioContext): IpsteadyScenarioId {
  const { page, report, residentialResult, aiAssessment, hasRetestOrExitChange } = ctx;

  // 1. AI 专页（/claude /chatgpt /gemini）
  if (isAiPage(page)) {
    return hasAiRiskSignal(report, aiAssessment) ? 'ai_risk' : 'clean_price';
  }

  // 2. 住宅 IP 检测页（/residential-ip-check）
  if (page === 'residential_ip_check') {
    if (
      residentialResult?.verdict === '不是住宅' ||
      residentialResult?.verdict === '无法确认' ||
      hasSubleasedOrFakeResSignal(report) ||
      isDatacenterSignal(report)
    ) {
      return 'res_fail';
    }
    if (residentialResult?.verdict === '真住宅' || report?.ipType === 'residential') {
      return 'res_pass_price';
    }
    return 'res_fail';
  }

  // 3. 黑名单检测页（/ip-blacklist-check）
  if (page === 'ip_blacklist_check') {
    if (hasBlacklistOrAbuseSignal(report)) return 'blacklist_hit';
    if (isDatacenterSignal(report) || hasSubleasedOrFakeResSignal(report)) return 'vps_clean';
    return 'clean_price';
  }

  // 4. 原生 IP 检测页（/native-ip-check）
  if (page === 'native_ip_check') {
    if (hasBroadcastOrGeoSplitSignal(report)) return 'broadcast_geo';
    if (hasSubleasedOrFakeResSignal(report)) return 'res_fail';
    if (isDatacenterSignal(report)) return 'vps_clean';
    return 'clean_price';
  }

  // 5. VPS IP 检测页（/vps-ip-check）
  if (page === 'vps_ip_check') {
    if (hasBlacklistOrAbuseSignal(report)) return 'blacklist_hit';
    if (isDatacenterSignal(report) || hasSubleasedOrFakeResSignal(report)) return 'vps_clean';
    return 'clean_price';
  }

  // 6. 首页（/）：按最痛到最轻的场景优先级裁决
  if (hasSubleasedOrFakeResSignal(report)) return 'res_fail';
  if (hasBlacklistOrAbuseSignal(report)) return 'blacklist_hit';
  if (hasBroadcastOrGeoSplitSignal(report)) return 'broadcast_geo';
  if (hasRetestOrExitChange) return 'retest_hopping';
  if (isDatacenterSignal(report)) return 'vps_clean';
  if (
    ctx.mode === 'lookup' &&
    report?.ipType === 'residential' &&
    report.geo?.primary?.countryCode &&
    report.geo.primary.countryCode !== 'CN'
  ) {
    return 'res_pass_price';
  }
  return 'clean_price';
}

function buildDefaultCopyForScenario(
  scenarioId: IpsteadyScenarioId,
  ctx: IpsteadyScenarioContext,
  priceAnchor: string,
): IpsteadyScenarioCopy {
  const price = priceAnchor.trim() || DEFAULT_IPSTEADY_PRICE_ANCHOR;

  switch (scenarioId) {
    case 'ai_risk': {
      const platform = isAiPage(ctx.page) ? aiPlatformDisplayName(ctx.page) : 'AI';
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
      const isUnconfirmedOnly =
        ctx.page === 'residential_ip_check' &&
        ctx.residentialResult?.verdict === '无法确认' &&
        !hasSubleasedOrFakeResSignal(ctx.report) &&
        !isDatacenterSignal(ctx.report);
      const isNonHostingNonRes =
        ctx.page === 'residential_ip_check' &&
        ctx.residentialResult?.verdict === '不是住宅' &&
        !hasSubleasedOrFakeResSignal(ctx.report) &&
        !isDatacenterSignal(ctx.report);

      const headline = isUnconfirmedOnly
        ? '住宅属性还无法确认？买住宅 IP 别再开盲盒'
        : isNonHostingNonRes
          ? '未通过住宅核验？买住宅 IP 别再开盲盒'
          : '测出机房或外租段？买住宅 IP 别再开盲盒';

      return {
        scenarioId,
        href: 'https://ipsteady.com/static-residential?c=ipqc',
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
        href: 'https://ipsteady.com/static-residential?c=ipqc',
        headline: '出口已有黑名单记录，换共享节点也容易踩前人的坑',
        body: `稳稳 IP 租期内一人独享、不设免费试用防池子被薅脏，开通前自动验风险分、续费不换 IP。美区独享家宽 ${price}（需自备境外网络）。`,
        compactBody: `出口已有黑名单记录？稳稳 IP 租期内一人独享防连坐，交付前自动验风险分，美区 ${price}（需自备境外网络）。`,
        cta: '换干净独享家宽',
        compactCta: '换独享家宽',
      };

    case 'broadcast_geo':
      return {
        scenarioId,
        href: 'https://ipsteady.com/pricing?c=ipqc',
        headline: '测出广播段或定位漂移？直接按地区选原生住宅段',
        body: `稳稳 IP 支持 26 国及主流运营商自选，交付前自动核验多库地区一致率，按月固定不乱飘。美区 ${price}（需自备境外网络）。`,
        compactBody: `测出广播段或定位漂移？稳稳 IP 支持 26 国运营商自选，交付前核验地区一致率，美区 ${price}（需自备境外网络）。`,
        cta: '按地区挑选家宽',
        compactCta: '按地区挑选',
      };

    case 'retest_hopping':
      return {
        scenarioId,
        href: 'https://ipsteady.com/us-static-residential-proxy?c=ipqc',
        headline: '还在反复切节点、每次换网都要重新测？',
        body: `与其每周花精力赌干净节点，不如固定一条一人独享、续费保留原 IP 的静态家宽，美区 ${price}，省心用到期（需自备境外网络）。`,
        compactBody: `还在反复切节点重测？不如固定一条一人独享、续费保留原 IP 的静态家宽，美区 ${price}（需自备境外网络）。`,
        cta: '固定一条省心出口',
        compactCta: '固定独享出口',
      };

    case 'vps_clean':
      return {
        scenarioId,
        href: 'https://ipsteady.com/us-static-residential-proxy?c=ipqc',
        headline: '自建机房出口很干净，只差最后一步“住宅属性”？',
        body: `不用推倒重搭现有线路——稳稳 IP 提供 SOCKS5 独享静态家宽，可直接叠在你现有境外节点后面做家宽落地，美区 ${price}。`,
        compactBody: `自建机房出口想叠加住宅属性？稳稳 IP 提供 SOCKS5 独享静态家宽做链式落地，美区 ${price}。`,
        cta: '了解链式家宽落地',
        compactCta: '了解家宽落地',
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
        href: 'https://ipsteady.com/us-static-residential-proxy?c=ipqc',
        headline: `美国独享静态住宅 IP 只要 ${price}，给重要账号备一条独立固定出口`,
        body: `不必等现有线路出问题或多账号关联才临时找——一人独享、续费保留原 IP，支持多国运营商自选与指纹浏览器导出（需自备境外网络）。`,
        compactBody: `美国独享静态家宽只要 ${price}，一人独享、续费保留原 IP，适合给重要账号备一条独立固定出口（需自备境外网络）。`,
        cta: `看看 ${price} 家宽`,
        compactCta: price === DEFAULT_IPSTEADY_PRICE_ANCHOR ? '看 $3.9 家宽' : `看 ${price}`,
      };
  }
}

/**
 * 解析最终场景文案：
 * 1. 先按本机上下文算出默认场景与强营销文案（自动注入 priceAnchor）；
 * 2. 如运行时 AB 配置为该场景提供了 scenarioOverrides，则按字段精确覆写。
 */
export function resolveIpsteadyScenarioCopy(
  ctx: IpsteadyScenarioContext,
  options: ResolveIpsteadyCopyOptions = {},
): IpsteadyScenarioCopy {
  const scenarioId = resolveIpsteadyScenario(ctx);
  const priceAnchor = options.priceAnchor?.trim() || DEFAULT_IPSTEADY_PRICE_ANCHOR;
  const base = buildDefaultCopyForScenario(scenarioId, ctx, priceAnchor);
  const override = options.scenarioOverrides?.[scenarioId];
  if (!override) return base;

  const pick = (candidate: string | undefined, fallback: string) =>
    typeof candidate === 'string' && candidate.trim() ? candidate.trim() : fallback;

  return {
    scenarioId,
    href: isAllowedIpsteadyHref(override.href) ? override.href : base.href,
    headline: pick(override.headline, base.headline),
    body: pick(override.body, base.body),
    compactBody: pick(override.compactBody, base.compactBody),
    cta: pick(override.cta, base.cta),
    compactCta: pick(override.compactCta, base.compactCta),
  };
}
