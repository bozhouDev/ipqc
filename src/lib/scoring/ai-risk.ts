/**
 * AI 平台（Claude / ChatGPT / Gemini）综合环境与风控评估引擎
 *
 * 从 100 分起算，结合平台差异化权重（`ai-risk-rules.ts` 单一真源）扣除风险因子并施加硬上限，
 * 输出综合环境分（0–100）、风控指数（riskIndex = 100 - score）、5 档风控分级、
 * 9 项「当前 vs 建议」结构化核查清单及 0–4 条优先排查建议。
 *
 * 严格遵循产品合规与严谨度红线：
 * 1. 绝不使用禁用措辞，绝不承诺不封号，始终附带标准边界声明；
 * 2. 仅作网络与浏览器环境诊断，绝不提及任何代理客户端名称或绕过配置教程；
 * 3. 绝不惩罚正常中文用户：国内 STUN 分流保持 notice（0 扣分），时区与语言轻度提示严格封顶，
 *    干净住宅宽带配合正常中文系统稳定处于低风控风险/环境自然区间，绝不标红；
 * 4. 遵守跨出口归因隔离：平台走了未核实的独立出口时，绝不将本站主出口的 IP 信誉套用到该平台；
 * 5. Lookup 模式仅评估目标 IP 的地区/信誉/广播/地理分歧维度，本机探针项全部标为 unknown 且 0 扣分。
 */

import { KNOWN_ASNS } from '@/lib/datasets/asn-classify';
import { countryCodeToZh, parseIp } from '@/lib/datasets/ip-utils';
import {
  getGeminiListSupport,
  isCountrySupportedForPlatform,
} from '@/lib/probes/ai-platforms';
import { normalizeCountryCode } from '@/lib/probes/utils';
import {
  buildApiBlockedActionGuide,
  buildCliMismatchActionGuide,
  buildClockContradictionActionGuide,
  buildDnsActionGuide,
  buildExitReputationActionGuide,
  buildGeolocationActionGuide,
  buildIpv6ActionGuide,
  buildPlatformMismatchActionGuide,
  buildRegionUnsupportedActionGuide,
  buildSplitRoutingActionGuide,
  buildWebdriverActionGuide,
  buildWebRtcActionGuide,
} from '@/lib/probes/action-guides';
import {
  AI_RISK_DISCLAIMER,
  AI_RISK_PLATFORM_WEIGHTS,
  resolveAiRiskTier,
  subleasedHostingRule,
  type PenaltyRule,
  type PlatformRiskWeights,
} from '@/lib/scoring/ai-risk-rules';
import { resolveDnsblZoneRules } from '@/lib/scoring/rules-metadata';
import type {
  ActionGuide,
  AiEnvCheckItem,
  AiEnvironmentAssessment,
  AiPlatformKey,
  AiRiskFactor,
  BrowserAuthenticitySignals,
  CliLinkageFeedback,
  DnsLeakReport,
  EgressReport,
  EnvironmentReport,
  IpReport,
  LanguageAlignmentResult,
  PlatformStabilitySummary,
  PlatformVerdict,
  PrioritySuggestion,
  ProbeResult,
  TimezoneAlignmentResult,
  WebRtcNoticeReason,
  WebRtcReport,
  WebRtcUnknownReason,
} from '@/types/ipqc';

export interface AiRiskEvaluationInput {
  platform: AiPlatformKey;
  mode: 'self' | 'lookup';
  ipReport?: IpReport | null;
  secondaryIpReports?: IpReport[];
  verdict?: PlatformVerdict | null;
  egress?: EgressReport | ProbeResult<EgressReport> | null;
  webrtc?: WebRtcReport | ProbeResult<WebRtcReport> | null;
  dns?: DnsLeakReport | ProbeResult<DnsLeakReport> | null;
  environment?: EnvironmentReport | ProbeResult<EnvironmentReport> | null;
  timezoneAlignment?: TimezoneAlignmentResult | null;
  languageAlignment?: LanguageAlignmentResult | null;
  browserSignals?: BrowserAuthenticitySignals | null;
  cliLinkage?: CliLinkageFeedback | null;
  platformStability?: PlatformStabilitySummary | null;
}

const LOOKUP_UNMEASURED_TEXT = '查询指定 IP 未测本机';
const CN_ISP_IPV6_PREFIX_RE = /^(?:2408|2409|240e|2402:f000):/i;

function unwrapProbeData<T>(
  input: T | ProbeResult<T> | null | undefined,
): T | null {
  if (!input) return null;
  if (typeof input === 'object' && 'data' in input && 'conclusion' in input) {
    return (input as ProbeResult<T>).data ?? null;
  }
  return input as T;
}

function formatCountryLabel(code: string | null): string {
  if (!code) return '未知地区';
  const zh = countryCodeToZh(code);
  return zh ? `${zh}（${code}）` : code;
}

function hasCleanBlacklistSummary(summary: string | null | undefined): boolean {
  if (!summary) return true;
  return (
    summary.includes('未见命中') ||
    summary.includes('未见高危命中') ||
    summary.includes('未见恶意命中')
  );
}

function buildExternalAbuseActionGuide(): ActionGuide {
  return {
    plainSummary:
      '外部风控源标记了该出口的滥用风险，但当前实时与离线黑名单未见上榜。改浏览器设置无效，按实际使用体验决定是否更换出口。',
    effort: '1 分钟 · 无需改浏览器',
    branches: [
      {
        id: 'exit-external-abuse',
        label: '核对来源或换出口',
        when: '实时黑名单未上榜，但外部风控源有滥用标记',
        verdictBadge: { label: '按实际体验更换干净出口', tone: 'check' },
        steps: [
          {
            title: '核对外部风控标记来源与日常体验',
            detail: '当前实时与离线黑名单未见直接上榜，若日常对话与登录顺畅可先保持观察。',
          },
          {
            title: '若频繁触发人机验证或受限，更换低复用独立出口后回来点「重新检测」',
            detail: '确认外部风控滥用标记消失且综合环境分回升。',
          },
        ],
      },
    ],
    doneWhen: '更换出口后重新检测，外部风控滥用标记消失即可。',
  };
}

function detectDirtyVps(report: IpReport): boolean {
  if (report.flags.isRelay) return false;
  if (report.score.breakdown.some((b) => b.id === 'high_turnover_vps')) {
    return true;
  }
  if (report.asn.asn !== null && KNOWN_ASNS[report.asn.asn]?.kind === 'vps_dirty') {
    return true;
  }
  return false;
}

function canonicalAiIp(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return parseIp(trimmed)?.normalized ?? trimmed.toLowerCase();
}

function hasAiActiveDnsblForReport(report: IpReport): boolean {
  const hits = report.flags.effectiveDnsblHits ?? [];
  if (hits.length === 0) return false;
  const dnsblResultMap = new Map(
    (report.dnsblResults ?? [])
      .filter((r) => r.status === 'listed')
      .flatMap((r) => [
        [r.name.toLowerCase(), r] as const,
        [r.zoneId.toLowerCase(), r] as const,
      ]),
  );
  return hits.some((hitName) => {
    const matchedResult = dnsblResultMap.get(hitName.trim().toLowerCase());
    const codes =
      matchedResult && Array.isArray(matchedResult.codes) && matchedResult.codes.length > 0
        ? matchedResult.codes
        : matchedResult?.code
          ? [matchedResult.code]
          : undefined;
    return resolveDnsblZoneRules(
      matchedResult?.zoneId || hitName,
      codes,
    ).includeInAiActiveBlacklist;
  });
}

function classifySecondaryIpRisk(
  sec: IpReport,
  w: PlatformRiskWeights,
): {
  ip: string;
  rule: PenaltyRule;
  label: string;
  detail: string;
} | null {
  const sf = sec.flags;
  const candidates: Array<{ rule: PenaltyRule; label: string; detail: string }> = [];
  if (sf.isTor) {
    candidates.push({
      rule: w.torExit,
      label: `API/子域名独立出口（${sec.ip}）命中 Tor 出口节点`,
      detail: '同平台子域名经由公开 Tor 出口发出请求，极易触发拦截与最高强度风控。',
    });
  }
  if (sf.inSpamhausDrop || sf.inAsnDrop) {
    candidates.push({
      rule: w.spamhausDrop,
      label: `API/子域名独立出口（${sec.ip}）命中 Spamhaus DROP`,
      detail: '同平台子域名独立出口所属地址或 ASN 命中 Spamhaus DROP 高危名单。',
    });
  }
  const hasSecondaryOfflineBlocklistDe =
    sec.score.breakdown.some((b) => b.id === 'blocklist_de') ||
    Boolean(sf.blacklistSummary?.includes('Blocklist.de'));
  const hasSecondaryDirectBlacklist =
    sf.ipsumHits >= 3 ||
    sf.inBitwire ||
    hasAiActiveDnsblForReport(sec) ||
    hasSecondaryOfflineBlocklistDe;
  const isSecondaryExternalAbuserOnly = Boolean(
    !hasSecondaryDirectBlacklist &&
      sf.ipsumHits === 0 &&
      !sf.isBotProxy &&
      sf.isAbuser &&
      !sf.inSpamhausDrop &&
      !sf.inAsnDrop,
  );
  if (
    hasSecondaryDirectBlacklist ||
    (sf.isAbuser && !sf.inSpamhausDrop && !sf.inAsnDrop)
  ) {
    if (isSecondaryExternalAbuserOnly) {
      candidates.push({
        rule: w.blacklistActive,
        label: `API/子域名独立出口（${sec.ip}）被外部风控源标记为滥用风险`,
        detail: `同平台子域名独立出口（${sec.ip}）被外部风控情报标记为滥用风险（当前实时与离线黑名单未见上榜）。`,
      });
    } else {
      const secBlDetail = hasCleanBlacklistSummary(sf.blacklistSummary)
        ? '公开滥用名单'
        : sf.blacklistSummary!;
      candidates.push({
        rule: w.blacklistActive,
        label: `API/子域名独立出口（${sec.ip}）命中活跃黑名单`,
        detail: `同平台子域名独立出口（${sec.ip}）命中高置信黑名单（${secBlDetail}）。`,
      });
    }
  }
  if ((sf.isVpn || sf.isBotProxy || sf.isProxy || sf.isBot || sf.isWarp || sf.isResidentialProxy) && !sf.isRelay) {
    candidates.push({
      rule: w.vpnOrBotProxy,
      label: `API/子域名独立出口（${sec.ip}）属于代理/VPN 共享出口`,
      detail: `同平台子域名独立出口（${sec.ip}）属于商业 VPN/代理共享网段，会话风险将连带上升。`,
    });
  }
  const isSubleasedHosting =
    sec.subleaseInfo?.status === 'subleased_hosting' ||
    (sf.isSubleased && sec.subleaseInfo?.status !== 'subleased_org');
  if (isSubleasedHosting) {
    candidates.push({
      // 外租托管规则与方法论页同源（见 ai-risk-rules.ts）
      rule: subleasedHostingRule(w),
      label: `API/子域名独立出口（${sec.ip}）属于运营商外租托管段`,
      detail: `同平台子域名独立出口（${sec.ip}）被识别为运营商子段外租托管。`,
    });
  } else if (detectDirtyVps(sec)) {
    candidates.push({
      rule: w.dirtyVps,
      label: `API/子域名独立出口（${sec.ip}）属于公共 VPS 机房段`,
      detail: `同平台子域名独立出口（${sec.ip}）属于公共 VPS 机房托管段。`,
    });
  } else if ((sec.ipType === 'datacenter' || sf.isDatacenter) && !sf.isRelay) {
    candidates.push({
      rule: w.datacenterClean,
      label: `API/子域名独立出口（${sec.ip}）属于数据中心机房段`,
      detail: `同平台子域名独立出口（${sec.ip}）归属于数据中心机房段。`,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const capDiff = (a.rule.cap ?? 100) - (b.rule.cap ?? 100);
    if (capDiff !== 0) return capDiff;
    return Math.abs(b.rule.delta) - Math.abs(a.rule.delta);
  });
  return { ip: sec.ip, ...candidates[0] };
}

function severityRank(severity: PrioritySuggestion['severity']): number {
  if (severity === 'critical') return 0;
  if (severity === 'high') return 1;
  return 2;
}

function factorSortRank(factor: AiRiskFactor): number {
  if (factor.severity === 'positive') return 1000;
  const capWeight = typeof factor.hardCap === 'number' ? (100 - factor.hardCap) * 2 : 0;
  return -(Math.abs(factor.impact) + capWeight);
}

function resolveWebRtcUnknownReason(webrtc: WebRtcReport): WebRtcUnknownReason | null {
  if (webrtc.unknownReason) return webrtc.unknownReason;
  const text = `${webrtc.conclusion} ${webrtc.evidence}`;
  if (/禁用|不支持/.test(text)) return 'webrtc_disabled';
  const hasMdnsCandidate = webrtc.candidates.some((c) => c.status === 'mdns_only');
  const hasPrivateCandidate = webrtc.candidates.some((c) => c.status === 'private_only');
  if (hasMdnsCandidate) return 'mdns_only';
  if (hasPrivateCandidate) return 'private_only';
  if (webrtc.hasMdnsOnly) return 'mdns_only';
  if (
    (webrtc.candidates.length > 0 &&
      webrtc.candidates.every((c) => c.status === 'timeout')) ||
    /超时/.test(text)
  ) {
    return 'all_timeout';
  }
  if (webrtc.status === 'error' || webrtc.candidates.some((c) => c.status === 'error')) {
    return 'error';
  }
  return null;
}

function resolveWebRtcNoticeReason(webrtc: WebRtcReport): WebRtcNoticeReason {
  if (webrtc.noticeReason) return webrtc.noticeReason;
  if (webrtc.hasDomesticLeak) {
    return webrtc.globalStunIps.length > 0
      ? 'domestic_stun_with_global_match'
      : 'domestic_stun_no_global_response';
  }
  if (webrtc.protocolFamilyMismatch) return 'protocol_family_mismatch';
  const text = `${webrtc.conclusion} ${webrtc.evidence}`;
  if (/待与主出口核对|尚未获取到 HTTP|无可比对|不同公网地址/.test(text)) {
    return 'empty_http_exit_list';
  }
  return 'domestic_stun_with_global_match';
}

/**
 * 评估单个 AI 平台（Claude / ChatGPT / Gemini）的综合环境与风控风险。
 */
export function evaluateAiEnvironmentRisk(
  input: AiRiskEvaluationInput,
): AiEnvironmentAssessment {
  const { platform, mode, verdict = null, cliLinkage = null, platformStability = null } =
    input;
  const w = AI_RISK_PLATFORM_WEIGHTS[platform];
  const platformName = w.displayName;

  const egressData = unwrapProbeData(input.egress);
  const webrtcData = unwrapProbeData(input.webrtc);
  const dnsData = unwrapProbeData(input.dns);
  const envData = unwrapProbeData(input.environment);
  const browserSignals: BrowserAuthenticitySignals | null = input.browserSignals ?? null;

  // 跨出口归因隔离：平台走了独立出口且尚未核实其信誉或报告 IP 不匹配时，绝不套用主站 ipReport
  const verdictTargetIp = verdict?.targetIp ?? verdict?.seenIp ?? null;
  const targetCanonical = canonicalAiIp(verdictTargetIp);
  const inputReportCanonical = canonicalAiIp(input.ipReport?.ip);
  const isMismatchedReport = Boolean(
    targetCanonical && inputReportCanonical && targetCanonical !== inputReportCanonical,
  );
  const usesDifferentUnverified = Boolean(
    (verdict?.usesDifferentEgress &&
      !verdict.egressReputationVerified &&
      (!input.ipReport || isMismatchedReport)) ||
      (verdict?.usesDifferentEgress && isMismatchedReport),
  );
  const effectiveIpReport = usesDifferentUnverified ? null : (input.ipReport ?? null);
  const evaluatedIp =
    verdictTargetIp ??
    effectiveIpReport?.ip ??
    (verdict?.usesDifferentEgress ? null : (input.ipReport?.ip ?? null));

  const exitCountry =
    normalizeCountryCode(verdict?.seenCountry) ??
    normalizeCountryCode(effectiveIpReport?.geo.primary.countryCode) ??
    (verdict?.usesDifferentEgress
      ? null
      : normalizeCountryCode(input.ipReport?.geo.primary.countryCode));

  const factors: AiRiskFactor[] = [];
  const caps: Array<{ cap: number; reason: string }> = [];
  const checks: AiEnvCheckItem[] = [];
  const rawActions: Array<Omit<PrioritySuggestion, 'priority'>> = [];

  const pushFactor = (
    item: Omit<AiRiskFactor, 'impact' | 'hardCap'>,
    rule: PenaltyRule,
    capReason?: string,
  ) => {
    factors.push({
      ...item,
      impact: rule.delta,
      ...(typeof rule.cap === 'number' ? { hardCap: rule.cap } : {}),
    });
    if (typeof rule.cap === 'number') {
      caps.push({
        cap: rule.cap,
        reason: capReason ?? item.label,
      });
    }
  };

  // ===========================================================================
  // 1. 地区合规性检查（Region Compliance — Hard Gate）
  // ===========================================================================
  let regionSupportedForLocale = false;

  if (platform === 'gemini') {
    const listSupport = getGeminiListSupport(exitCountry);
    // 参照地区纯净原始双轨名单（绝不被 API 实测回写覆盖，保证首屏/9宫格/折叠/展开四处口径完全一致）
    const geminiListCountry =
      exitCountry ?? normalizeCountryCode(input.ipReport?.geo.primary.countryCode);
    const rawListSupport = getGeminiListSupport(geminiListCountry);
    const isInferredSplitPass = Boolean(
      verdict?.usesDifferentEgress &&
        verdict.apiProbeStatus === 'pass' &&
        verdict.appSupported === false &&
        verdict.apiSupported === true,
    );
    const rawAppSupported =
      rawListSupport.appSupported ??
      (typeof verdict?.appSupported === 'boolean' ? verdict.appSupported : null);
    const rawApiSupported =
      rawListSupport.apiSupported ??
      (isInferredSplitPass
        ? false
        : typeof verdict?.apiSupported === 'boolean'
          ? verdict.apiSupported
          : null);

    const appSupported =
      typeof verdict?.appSupported === 'boolean'
        ? verdict.appSupported
        : listSupport.appSupported;
    const apiSupported =
      typeof verdict?.apiSupported === 'boolean'
        ? verdict.apiSupported
        : listSupport.apiSupported;

    const bothUnsupported =
      (appSupported === false && apiSupported === false) ||
      (verdict?.status === 'unsupported' &&
        appSupported !== true &&
        apiSupported !== true);
    const singleTrackUnsupported =
      !bothUnsupported &&
      ((appSupported === false && apiSupported === true) ||
        (appSupported === true && apiSupported === false) ||
        (verdict?.apiProbeStatus === 'restricted' && appSupported === true));

    const isRawBothSupportedApiRestricted = Boolean(
      rawAppSupported === true &&
        rawApiSupported === true &&
        verdict?.apiProbeStatus === 'restricted',
    );
    const isUnknownCountryApiRestricted = Boolean(
      !geminiListCountry &&
        rawAppSupported === null &&
        verdict?.apiProbeStatus === 'restricted',
    );
    const isRawBothRestrictedApiPass = Boolean(
      rawAppSupported === false &&
        rawApiSupported === false &&
        verdict?.apiProbeStatus === 'pass',
    );

    if (bothUnsupported) {
      if (isRawBothSupportedApiRestricted) {
        pushFactor(
          {
            id: 'region_unsupported',
            category: 'region',
            label: `出口地区未列为受限，但 API 实测返回地区受限（${formatCountryLabel(geminiListCountry)}）`,
            severity: 'critical',
            detail: `出口地区 ${formatCountryLabel(geminiListCountry)} 在 Gemini 双轨名单中未列为受限，但 API 实测返回地区受限，网络层即会触发地区拦截。`,
          },
          w.regionUnsupported,
          `出口地区未列为受限，但 API 实测返回地区受限，上限 ≤ ${w.regionUnsupported.cap}`,
        );
        checks.push({
          key: 'region',
          title: '地区合规性（App / API 双轨）',
          status: 'fail',
          currentValue: `${formatCountryLabel(geminiListCountry)} · 双轨名单未受限 · API 地区受限`,
          recommendedValue: '位于 Gemini 网页与 API 均支持的国家/地区',
          detail: '出口地区未列为受限，但 API 实测返回地区受限（可能与 Google GeoIP 判定滞后或路由出口有关）。',
        });
        rawActions.push({
          id: 'ai_region_unsupported',
          severity: 'critical',
          category: 'platform',
          title: '出口地区未列为受限，但 Gemini API 实测返回地区受限',
          action: `参照地区 ${formatCountryLabel(geminiListCountry)} 未列为受限，但 API 实测返回地区受限；修改浏览器设置无效，请更换其他原生支持地区的网络出口后再复测。`,
          detail: 'Google 实时 GeoIP 判定可能与第三方地区表不同步，实测接口已明确返回地区受限。',
          observed: `参照地区 ${formatCountryLabel(geminiListCountry)} 在双轨名单中未列为受限，但 API 实测返回地区受限。`,
          whenToCare: '每次调用接口均触发地区受限时，需优先更换出口。',
          howToVerify: '更换支持地区的原生网络出口后点击「重新检测」，确认接口实测已响应。',
          guide: buildRegionUnsupportedActionGuide(platformName, 'list_ok_api_restricted'),
        });
      } else if (isUnknownCountryApiRestricted) {
        pushFactor(
          {
            id: 'region_unsupported',
            category: 'region',
            label: '出口地区未确认，但 API 实测返回地区受限',
            severity: 'critical',
            detail:
              '当前出口地区暂未确认，但 Gemini API 实测返回地区受限（User location is not supported），网络层已直接拦截。',
          },
          w.regionUnsupported,
          `出口地区未确认，API 实测返回地区受限，上限 ≤ ${w.regionUnsupported.cap}`,
        );
        checks.push({
          key: 'region',
          title: '地区合规性（App / API 双轨）',
          status: 'fail',
          currentValue: '地区未知 · API 实测返回地区受限',
          recommendedValue: '位于 Gemini 网页与 API 均支持的国家/地区',
          detail: '当前出口地区暂未确认，但 generativelanguage.googleapis.com 实测返回地区受限。',
        });
        rawActions.push({
          id: 'ai_region_unsupported',
          severity: 'critical',
          category: 'platform',
          title: '出口地区未确认，但 Gemini API 实测返回地区受限',
          action:
            '当前出口地区暂未确认，且 API 实测已返回地区受限；修改浏览器设置无效，请更换至明确支持地区的网络出口后再复测。',
          detail: 'generativelanguage.googleapis.com 实测已返回地区不受支持响应。',
          observed: '出口地区未确认，generativelanguage.googleapis.com 实测返回地区受限。',
          whenToCare: '接口实测已明确返回地区受限时，需优先更换出口。',
          howToVerify: '更换至支持地区的网络出口后点击「重新检测」，确认 API 实测已响应。',
          guide: buildRegionUnsupportedActionGuide(
            platformName,
            'unknown_country_api_restricted',
          ),
        });
      } else {
        pushFactor(
          {
            id: 'region_unsupported',
            category: 'region',
            label: `出口地区双轨受限（${formatCountryLabel(exitCountry)}）`,
            severity: 'critical',
            detail: `当前出口地区 ${formatCountryLabel(exitCountry)} 同时位于 Gemini 网页 App 与 API 的受限地区列表内，网络层即会触发地区拦截。`,
          },
          w.regionUnsupported,
          `出口地区（${formatCountryLabel(exitCountry)}）双轨受限，上限 ≤ ${w.regionUnsupported.cap}`,
        );
        checks.push({
          key: 'region',
          title: '地区合规性（App / API 双轨）',
          status: 'fail',
          currentValue: `${formatCountryLabel(exitCountry)} · App 与 API 均受限`,
          recommendedValue: '位于 Gemini 网页与 API 均支持的国家/地区',
          detail: '当前出口地区同时受限于 Gemini 网页端与开发者 API。',
        });
        rawActions.push({
          id: 'ai_region_unsupported',
          severity: 'critical',
          category: 'platform',
          title: `当前出口地区不在 ${platformName} 支持范围内`,
          action: `当前出口归属 ${formatCountryLabel(exitCountry)}，属于受限地区；修改浏览器设置无效，请更换至 ${platformName} 官方支持地区的网络出口后再复测。`,
          detail:
            'Google 会根据出口 IP 所在地区执行双轨地域限制，地区不合规时网络层即直接拒绝访问。',
          observed: `检测到出口地区为 ${formatCountryLabel(exitCountry)}，App 与 API 均受限。`,
          whenToCare: '每次访问都会直接拦截，属于最优先排查项。',
          howToVerify: '更换至支持地区的网络出口后点击「重新检测」，确认「地区支持」变为绿色支持地区。',
          guide: buildRegionUnsupportedActionGuide(platformName, 'unsupported'),
        });
      }
    } else if (singleTrackUnsupported) {
      const rule = w.regionSingleTrackUnsupported ?? { delta: -24, cap: 55 };
      if (isRawBothRestrictedApiPass) {
        const ccLabel = formatCountryLabel(geminiListCountry);
        pushFactor(
          {
            id: 'region_single_track_unsupported',
            category: 'region',
            label: `出口地区位于 Gemini 双轨受限名单内，但 API 实测已响应（${ccLabel}）`,
            severity: 'high',
            detail: `出口地区 ${ccLabel} 位于 Gemini 双轨受限名单内，但 API 实测已响应（推测开发者 API 走了独立出口分流，网页/App 仍可能受限）。`,
          },
          rule,
          `出口地区位于 Gemini 双轨受限名单内（仅 API 实测已响应），上限 ≤ ${rule.cap}`,
        );
        checks.push({
          key: 'region',
          title: '地区合规性（App / API 双轨）',
          status: 'warn',
          currentValue: `${ccLabel} · 双轨名单受限 · API 已响应`,
          recommendedValue: 'App 与 API 双轨均在支持地区内',
          detail: '出口地区位于 Gemini 双轨受限名单内，但 API 实测已响应；网页端与 App 仍可能触发地区限制。',
        });
        rawActions.push({
          id: 'ai_gemini_single_track',
          severity: 'high',
          category: 'platform',
          title: '出口地区位于 Gemini 双轨受限名单内，但 API 实测已响应',
          action: '如需同时稳定使用网页端、App 与开发者 API，请将整体出口更换至 Gemini 双轨均受支持的地区后再复测。',
          detail: '参照地区本身位于 Gemini 双轨受限名单内，仅实测开发者 API 返回放行响应（推测存在按域名独立分流）。',
          observed: `参照地区 ${ccLabel} 位于双轨受限名单内，实测 API 已响应。`,
          whenToCare: '当开发者接口可用但网页版/App 仍提示地区不受支持时。',
          howToVerify: '切换至双轨均支持的地区出口后点击「重新检测」，确认名单与实测一致放行。',
          guide: buildRegionUnsupportedActionGuide(platformName, 'list_restricted_api_ok'),
        });
      } else if (isRawBothSupportedApiRestricted) {
        const ccLabel = formatCountryLabel(geminiListCountry);
        pushFactor(
          {
            id: 'region_single_track_unsupported',
            category: 'region',
            label: `出口地区未列为受限，但 API 实测返回地区受限（${ccLabel}）`,
            severity: 'high',
            detail: `出口地区 ${ccLabel} 未列为受限，但 API 实测返回地区受限（可能与 Google GeoIP 判定滞后或路由出口差异有关）。`,
          },
          rule,
          `出口地区未列为受限，但 API 实测返回地区受限，上限 ≤ ${rule.cap}`,
        );
        checks.push({
          key: 'region',
          title: '地区合规性（App / API 双轨）',
          status: 'warn',
          currentValue: `${ccLabel} · 双轨名单未受限 · API 地区受限`,
          recommendedValue: 'App 与 API 双轨均在支持地区内',
          detail: '出口地区未列为受限，但 API 实测返回地区受限（generativelanguage.googleapis.com 提示地区不受支持）。',
        });
        rawActions.push({
          id: 'ai_gemini_single_track',
          severity: 'high',
          category: 'platform',
          title: '出口地区未列为受限，但 Gemini API 实测返回地区受限',
          action: '参照地区未列为受限但实测接口报地区受限，建议更换同区原生出口（非广播段）后点击「重新检测」。',
          detail: 'Google 内部 GeoIP 对部分广播/转租段更新滞后，可能导致支持地区出口在 API 层仍触发地区拦截。',
          observed: `参照地区 ${ccLabel} 双轨名单未受限，但 API 实测返回地区受限。`,
          whenToCare: '归属地显示为支持地区但调用 Gemini API 报地区不受支持时。',
          howToVerify: '更换原生支持地区出口后点击「重新检测」，确认 API 实测已响应。',
          guide: buildRegionUnsupportedActionGuide(platformName, 'list_ok_api_restricted'),
        });
      } else {
        const isApiOnlyRestricted = appSupported === true && apiSupported === false;
        const restrictedSide = isApiOnlyRestricted
          ? '仅 API 受限（网页/App 未列为受限）'
          : '网页/App 名单受限 · API 未列为受限';
        pushFactor(
          {
            id: 'region_single_track_unsupported',
            category: 'region',
            label: isApiOnlyRestricted
              ? `当前出口仅 Gemini API 受限（${formatCountryLabel(geminiListCountry)}）`
              : `Gemini 单轨地区受限（${restrictedSide}）`,
            severity: 'high',
            detail: isApiOnlyRestricted
              ? `出口地区 ${formatCountryLabel(geminiListCountry)} 仅 Gemini API 受限（网页/App 未列为受限名单，仅有名单参考）。`
              : `出口地区 ${formatCountryLabel(geminiListCountry)} 在 Gemini 双轨名单中仅支持一侧（${restrictedSide}），未支持侧会触发地区报错。`,
          },
          rule,
          `Gemini 单轨地区受限（${restrictedSide}），上限 ≤ ${rule.cap}`,
        );
        checks.push({
          key: 'region',
          title: '地区合规性（App / API 双轨）',
          status: 'warn',
          currentValue: `${formatCountryLabel(geminiListCountry)} · ${restrictedSide}`,
          recommendedValue: 'App 与 API 双轨均在支持地区内',
          detail: isApiOnlyRestricted
            ? '当前出口仅 Gemini API 受限（网页/App 未列为受限名单，仅有名单参考）。'
            : `当前地区仅单轨支持（${restrictedSide}），不同入口表现会不一致。`,
        });
        rawActions.push({
          id: 'ai_gemini_single_track',
          severity: 'high',
          category: 'platform',
          title: isApiOnlyRestricted
            ? '当前出口仅 Gemini API 受限（网页/App 未列为受限名单）'
            : `Gemini 单轨地区受限（${restrictedSide}）`,
          action: `如需同时使用网页端与开发者 API，请更换至 App 与 API 双轨均受支持的地区出口后再复测。`,
          detail: 'Gemini 网页版与 generativelanguage.googleapis.com 采用两套独立的地区策略表。',
          observed: `出口地区 ${formatCountryLabel(geminiListCountry)}：${restrictedSide}。`,
          whenToCare: '当你发现网页或 API 仅其中一侧提示不支持所在地区时。',
          howToVerify: '切换至双轨均支持的地区后点击「重新检测」，确认双轨均为支持状态。',
          guide: buildRegionUnsupportedActionGuide(
            platformName,
            isApiOnlyRestricted ? 'single_track_api_only' : 'single_track',
          ),
        });
      }
      regionSupportedForLocale = Boolean(exitCountry && exitCountry !== 'CN');
    } else if (verdict?.apiProbeStatus === 'blocked') {
      const geminiApiEp =
        verdict.endpoints?.find((ep) => ep.id === 'gemini-api') ??
        verdict.endpoints?.[0] ??
        null;
      const actualHttpStatus =
        typeof geminiApiEp?.httpStatus === 'number'
          ? geminiApiEp.httpStatus
          : typeof verdict.apiHttpStatus === 'number'
            ? verdict.apiHttpStatus
            : null;
      const statusPhrase =
        actualHttpStatus === 403
          ? '拦截（403）'
          : actualHttpStatus !== null
            ? `未预期的状态（HTTP ${actualHttpStatus}）`
            : '拦截或异常响应';
      const shortStatusLabel =
        actualHttpStatus === 403
          ? 'API 实测被拦截'
          : actualHttpStatus !== null
            ? `API 返回未预期状态（HTTP ${actualHttpStatus}）`
            : 'API 实测被拦截';
      const isUnknownCountryBlocked = !geminiListCountry;
      const isRawRestrictedBlocked =
        rawAppSupported === false && rawApiSupported === false;
      const blockedCurrentValue = isUnknownCountryBlocked
        ? `地区未知 · ${shortStatusLabel}`
        : isRawRestrictedBlocked
          ? `${formatCountryLabel(geminiListCountry)} · 双轨名单受限 · ${shortStatusLabel}`
          : `${formatCountryLabel(geminiListCountry)} · ${shortStatusLabel}`;
      const blockedDetail = isUnknownCountryBlocked
        ? `出口地区未确认，API 实测返回${statusPhrase}，建议结合 IP 信誉与出口归属复核。`
        : isRawRestrictedBlocked
          ? `出口地区 ${formatCountryLabel(geminiListCountry)} 位于双轨受限名单内，且 API 实测返回${statusPhrase}。`
          : `出口地区未列为受限，但 API 实测返回${statusPhrase}，建议结合信誉与 IPv6 状态复核。`;
      pushFactor(
        {
          id: 'api_blocked_unknown',
          category: 'region',
          label: isUnknownCountryBlocked
            ? `出口地区未确认，${platformName} API 实测返回${statusPhrase}`
            : `${platformName} 接口返回${statusPhrase}（原因未明）`,
          severity: 'high',
          detail: blockedDetail,
        },
        w.apiBlockedUnknown,
        `接口返回${statusPhrase}，上限 ≤ ${w.apiBlockedUnknown.cap}`,
      );
      checks.push({
        key: 'region',
        title: '地区合规性（App / API 双轨）',
        status: 'warn',
        currentValue: blockedCurrentValue,
        recommendedValue: '接口正常响应且地区双轨均受支持',
        detail: blockedDetail,
      });
      rawActions.push({
        id: 'ai_api_blocked_unknown',
        severity: 'high',
        category: 'platform',
        title: isUnknownCountryBlocked
          ? `出口地区未确认，API 实测返回${statusPhrase}`
          : `${platformName} 接口返回${statusPhrase}`,
        action: '先确认官方无故障，再结合下方 IP 信誉与 IPv6 状态排查；若出口段被边缘防火墙拦截，更换干净出口后复测。',
        detail: blockedDetail,
        observed: isUnknownCountryBlocked
          ? `出口地区未确认，接口实测返回${statusPhrase}。`
          : `接口实测返回${statusPhrase}。`,
        whenToCare: '无法连接接口或持续返回非预期拦截状态时。',
        howToVerify: '更换干净出口后点击「重新检测」，确认接口状态变为绿色可达。',
        guide: buildApiBlockedActionGuide(platformName, {
          countryKnown: !isUnknownCountryBlocked,
          httpStatus: actualHttpStatus,
        }),
      });
      regionSupportedForLocale = Boolean(exitCountry && exitCountry !== 'CN');
    } else if (appSupported === true && apiSupported === true) {
      const hasLiveApiPass =
        verdict?.evidenceBasis === 'live-api' &&
        (verdict.apiProbeStatus === 'pass' || !verdict.apiProbeStatus);
      checks.push({
        key: 'region',
        title: '地区合规性（App / API 双轨）',
        status: 'pass',
        currentValue: hasLiveApiPass
          ? `${formatCountryLabel(exitCountry)} · App 未列为受限 · API 已响应`
          : `${formatCountryLabel(exitCountry)} · 双端未列为受限 · API 未测得`,
        recommendedValue: 'App 与 API 双轨均在支持地区内',
        detail: hasLiveApiPass
          ? 'Gemini 开发者 API 实测已响应且未按地区拦截，当前出口地区亦不在网页/App 已知受限列表内（网页端另受 Google 账号归属地影响）。'
          : '当前出口地区不在 Gemini 网页/App 与 API 已知受限列表内，但本次未取得接口实测响应（仅基于地区表参考）。',
      });
      regionSupportedForLocale = Boolean(exitCountry && exitCountry !== 'CN');
    } else {
      checks.push({
        key: 'region',
        title: '地区合规性（App / API 双轨）',
        status: 'unknown',
        currentValue: exitCountry ? `${formatCountryLabel(exitCountry)} · 待核验` : '暂未识别地区',
        recommendedValue: 'App 与 API 双轨均在支持地区内',
        detail: '尚未拿到完整的地区归属或接口响应信息。',
      });
    }
  } else {
    const inSupportedList =
      typeof verdict?.inSupportedList === 'boolean'
        ? verdict.inSupportedList
        : isCountrySupportedForPlatform(platform, exitCountry);
    const isListRestricted = inSupportedList === false;
    const isApiOnlyRestricted =
      !isListRestricted &&
      (verdict?.apiProbeStatus === 'restricted' || verdict?.status === 'unsupported');
    const isUnknownCountryRestricted = isApiOnlyRestricted && !exitCountry;
    const isUnsupported = isListRestricted || isApiOnlyRestricted;

    if (isUnsupported) {
      const regionFactorLabel = isListRestricted
        ? `出口位于 ${platformName} 受限地区（${formatCountryLabel(exitCountry)}）`
        : isUnknownCountryRestricted
          ? `${platformName} 本次接口返回地区受限（参考地区未知）`
          : `${platformName} 本次接口返回地区受限（参考地区 ${formatCountryLabel(exitCountry)} 未列为受限）`;
      const regionFactorDetail = isListRestricted
        ? `当前出口地区 ${formatCountryLabel(exitCountry)} 位于 ${platformName} 已知受限名单内${verdict?.apiProbeStatus === 'restricted' ? '，且本次接口实测返回地区受限' : ''}。`
        : isUnknownCountryRestricted
          ? `当前出口参考地区未知，但本次 ${platformName} 接口实测返回地区受限。`
          : `参考地区 ${formatCountryLabel(exitCountry)} 未列为 ${platformName} 受限名单，但本次接口实测返回地区受限（可能与跨区广播或入口地区判定有关）。`;
      const regionCapReason = isListRestricted
        ? `出口位于 ${platformName} 受限地区，上限 ≤ ${w.regionUnsupported.cap}`
        : `${platformName} 接口返回地区受限，上限 ≤ ${w.regionUnsupported.cap}`;
      pushFactor(
        {
          id: 'region_unsupported',
          category: 'region',
          label: regionFactorLabel,
          severity: 'critical',
          detail: regionFactorDetail,
        },
        w.regionUnsupported,
        regionCapReason,
      );
      checks.push({
        key: 'region',
        title: '地区合规性',
        status: 'fail',
        currentValue: isListRestricted
          ? `${formatCountryLabel(exitCountry)} · 位于已知受限名单`
          : isUnknownCountryRestricted
            ? '地区未知 · 接口返回地区受限'
            : `${formatCountryLabel(exitCountry)} · 接口返回地区受限`,
        recommendedValue: `位于 ${platformName} 支持的国家/地区`,
        detail: isListRestricted
          ? `当前出口地区位于 ${platformName} 已知受限名单内，访问通常会受到地域限制。`
          : isUnknownCountryRestricted
            ? `当前出口参考地区暂未确认，但本次 ${platformName} 接口实测返回地区受限。`
            : `本次 ${platformName} 接口实测返回地区受限，但参考地区未列为受限（可能受跨区广播或入口策略影响）。`,
      });
      rawActions.push({
        id: 'ai_region_unsupported',
        severity: 'critical',
        category: 'platform',
        title: isListRestricted
          ? `当前出口地区位于 ${platformName} 已知受限名单内`
          : isUnknownCountryRestricted
            ? `${platformName} 本次接口返回地区受限（参考地区未知）`
            : `${platformName} 本次接口返回地区受限（参考地区未列为受限）`,
        action: isListRestricted
          ? `当前出口归属 ${formatCountryLabel(exitCountry)}，位于已知受限名单内；修改浏览器设置无效，请更换至 ${platformName} 官方支持地区的出口后再复测。`
          : isUnknownCountryRestricted
            ? `当前出口参考地区未知，且本次 ${platformName} 接口实测返回地区受限；修改浏览器设置无效，请更换至 ${platformName} 官方支持地区的出口后再复测。`
            : `参考地区 ${formatCountryLabel(exitCountry)} 未列为受限，但本次接口实测返回地区受限；修改浏览器设置无效，建议更换明确支持的原生地区出口后再复测。`,
        detail: isListRestricted
          ? `${platformName} 在边缘节点与 API 入口执行地理区域限制，已知受限地区通常会遭到拒绝或拦截。`
          : isUnknownCountryRestricted
            ? `本次接口实测已返回地区受限，但未能确认当前出口的归属国家/地区。`
            : `本次接口实测返回地区受限，但参考地区并不在已知受限名单内，常见于跨区广播段或边缘节点地区识别偏差。`,
        observed: isListRestricted
          ? `检测到出口地区为 ${formatCountryLabel(exitCountry)}，位于 ${platformName} 已知受限名单内。`
          : isUnknownCountryRestricted
            ? `参考地区未知，本次 ${platformName} 接口实测返回地区受限。`
            : `参考地区为 ${formatCountryLabel(exitCountry)}（未列为受限），但本次 ${platformName} 接口实测返回地区受限。`,
        whenToCare: isListRestricted
          ? '访问网页或接口时通常会触发地区限制，需要优先更换出口所在地区。'
          : '当前出口在本次接口实测中已返回地区受限，建议优先更换明确支持的原生出口后再复测。',
        howToVerify: '更换至支持地区出口后点击「重新检测」，确认「地区支持」变为绿色支持地区且接口正常响应。',
        guide: buildRegionUnsupportedActionGuide(
          platformName,
          isListRestricted
            ? 'unsupported'
            : isUnknownCountryRestricted
              ? 'unknown_country_api_restricted'
              : 'list_ok_api_restricted',
        ),
      });
    } else if (verdict?.apiProbeStatus === 'blocked') {
      const blockedEp = verdict.endpoints?.find((ep) => ep.status === 'blocked') ?? null;
      const actualHttpStatus =
        typeof blockedEp?.httpStatus === 'number'
          ? blockedEp.httpStatus
          : typeof verdict.apiHttpStatus === 'number'
            ? verdict.apiHttpStatus
            : null;
      const isUnknownCountry = !exitCountry;
      const statusPhrase =
        actualHttpStatus === 403
          ? '拦截（403）'
          : actualHttpStatus !== null
            ? `未预期的状态（HTTP ${actualHttpStatus}）`
            : '拦截或异常响应';
      pushFactor(
        {
          id: 'api_blocked_unknown',
          category: 'region',
          label: isUnknownCountry
            ? `出口地区暂未确认，${platformName} 接口实测返回${statusPhrase}`
            : `${platformName} 接口返回${statusPhrase}`,
          severity: 'high',
          detail: isUnknownCountry
            ? `出口地区暂未确认，接口实测返回${statusPhrase}，可能触发 WAF、人机验证或网段风控。`
            : `虽未命中地区受限列表，但实测接口返回${statusPhrase}，可能触发 WAF、人机验证或网段风控。`,
        },
        w.apiBlockedUnknown,
        `${platformName} 接口返回${statusPhrase}，上限 ≤ ${w.apiBlockedUnknown.cap}`,
      );
      checks.push({
        key: 'region',
        title: '地区合规性',
        status: 'warn',
        currentValue: isUnknownCountry
          ? `出口地区暂未确认，接口实测返回${statusPhrase}`
          : `${formatCountryLabel(exitCountry)} · 接口返回${statusPhrase}`,
        recommendedValue: '接口正常响应且地区合规',
        detail: isUnknownCountry
          ? `出口地区暂未确认，接口实测返回${statusPhrase}，请结合 IP 信誉与出口归属进一步排查。`
          : `地区不在受限名单，但接口实测返回${statusPhrase}，请结合 IP 信誉进一步排查。`,
      });
      rawActions.push({
        id: 'ai_api_blocked_unknown',
        severity: 'high',
        category: 'platform',
        title: isUnknownCountry
          ? `出口地区暂未确认，${platformName} 接口实测返回${statusPhrase}`
          : `${platformName} 接口返回${statusPhrase}`,
        action: '先确认官方状态页正常，再检查下方 IP 信誉、黑名单与 IPv6 项；如出口段被边缘拦截，更换干净出口后复测。',
        detail: isUnknownCountry
          ? `出口地区暂未确认，接口实测返回${statusPhrase}，常见于边缘防火墙拦截、共享网段受限或临时策略。`
          : `出口地区在支持名单内但接口实测返回${statusPhrase}，常见于边缘防火墙拦截、共享网段受限或临时策略。`,
        observed: isUnknownCountry
          ? `出口地区暂未确认，实测接口返回${statusPhrase}。`
          : `实测接口返回${statusPhrase}。`,
        whenToCare: isUnknownCountry
          ? `打不开或接口返回${statusPhrase}时。`
          : `地区显示支持却打不开或接口返回${statusPhrase}时。`,
        howToVerify: '更换干净出口后点击「重新检测」，确认接口变为绿色可达或认证放行。',
        guide: buildApiBlockedActionGuide(platformName, {
          countryKnown: !isUnknownCountry,
          httpStatus: actualHttpStatus,
        }),
      });
      regionSupportedForLocale = Boolean(exitCountry && exitCountry !== 'CN');
    } else if (inSupportedList === true || verdict?.apiProbeStatus === 'pass') {
      checks.push({
        key: 'region',
        title: '地区合规性',
        status: 'pass',
        currentValue: `${formatCountryLabel(exitCountry)} · 支持地区`,
        recommendedValue: `位于 ${platformName} 支持的国家/地区`,
        detail: `当前出口地区不在 ${platformName} 已知受限列表内。`,
      });
      regionSupportedForLocale = Boolean(exitCountry && exitCountry !== 'CN');
    } else {
      checks.push({
        key: 'region',
        title: '地区合规性',
        status: 'unknown',
        currentValue: exitCountry ? `${formatCountryLabel(exitCountry)} · 待核验` : '暂未识别地区',
        recommendedValue: `位于 ${platformName} 支持的国家/地区`,
        detail: '尚未拿到完整的地区归属或接口实测响应。',
      });
    }
  }

  // ===========================================================================
  // 2. 出口 IP 信誉、类型、邻居污染、ASN 污染、广播与地理分歧
  // ===========================================================================
  if (usesDifferentUnverified) {
    checks.push({
      key: 'ip_reputation',
      title: '出口 IP 信誉与类型',
      status: 'unknown',
      currentValue: '独立出口信誉暂未核实',
      recommendedValue: '干净住宅/移动宽带或无黑名单出口',
      detail: `${platformName} 回显走了与本站主出口不同的地址，按严谨归因原则暂不套用主出口信誉。`,
    });
  } else if (!effectiveIpReport || effectiveIpReport.score.insufficientEvidence) {
    checks.push({
      key: 'ip_reputation',
      title: '出口 IP 信誉与类型',
      status: 'unknown',
      currentValue: '暂无完整 IP 信誉数据',
      recommendedValue: '干净住宅/移动宽带或无黑名单出口',
      detail: '尚未获取完整的出口 IP 离线与在线信誉画像。',
    });
  } else {
    const f = effectiveIpReport.flags;
    const isDirtyVps = detectDirtyVps(effectiveIpReport);
    let ipCheckStatus: AiEnvCheckItem['status'] = 'pass';
    const ipIssues: string[] = [];

    if (f.isTor) {
      pushFactor(
        {
          id: 'tor_exit',
          category: 'ip',
          label: '出口命中 Tor 匿名出口名单',
          severity: 'critical',
          detail: '公开 Tor 出口节点在所有主流 AI 平台都会触发直接拦截或最高强度风控。',
        },
        w.torExit,
        `Tor 匿名出口节点，上限 ≤ ${w.torExit.cap}`,
      );
      ipCheckStatus = 'fail';
      ipIssues.push('Tor 出口');
      rawActions.push({
        id: 'ai_tor_exit',
        severity: 'critical',
        category: 'ip',
        title: '出口命中 Tor 匿名出口节点名单',
        action: '这是出口 IP 属性问题，修改浏览器设置无效；请更换为非 Tor 的常规干净出口后再复测。',
        detail: '公开 Tor 出口在主流 AI 平台基本会在边缘入口直接拒绝。',
        observed: '出口地址命中公开 Tor 出口节点名单。',
        whenToCare: '每次访问都极易直接被拒或无限验证，需优先更换出口。',
        howToVerify: '切换为常规出口后点击「重新检测」，确认匿名网络项无命中。',
        guide: buildExitReputationActionGuide('tor'),
      });
    }

    if (f.inSpamhausDrop || f.inAsnDrop) {
      pushFactor(
        {
          id: 'spamhaus_drop',
          category: 'ip',
          label: f.inSpamhausDrop
            ? '命中 Spamhaus DROP 极恶意网段'
            : '所属 ASN 命中 Spamhaus ASN-DROP',
          severity: 'critical',
          detail: '被盗用或高危恶意网段，极易在网络入口或账号校验阶段触发强拦截。',
        },
        w.spamhausDrop,
        `Spamhaus DROP 高危网段，上限 ≤ ${w.spamhausDrop.cap}`,
      );
      ipCheckStatus = 'fail';
      ipIssues.push('Spamhaus DROP');
      rawActions.push({
        id: 'ai_spamhaus_drop',
        severity: 'critical',
        category: 'ip',
        title: f.inSpamhausDrop ? '出口命中 Spamhaus DROP 高危网段' : '所属 ASN 命中 Spamhaus ASN-DROP',
        action: '这是出口网段本身的高危记录，修改浏览器设置无效；请更换为未命中公开黑名单的其他网段出口。',
        detail: 'Spamhaus DROP 收录高置信恶意/被盗用网段，边缘防火墙通常会直接拦截。',
        observed: f.inSpamhausDrop ? '当前出口 IP 网段命中 Spamhaus DROP。' : '当前出口所属 ASN 命中 Spamhaus ASN-DROP。',
        whenToCare: '登录、注册或调用接口极易直接 403 拦截，需优先更换出口。',
        howToVerify: '更换不同网段出口后点击「重新检测」，确认黑名单项无命中。',
        guide: buildExitReputationActionGuide('blacklist'),
      });
    }

    const hasAiActiveDnsbl = hasAiActiveDnsblForReport(effectiveIpReport);
    const hasOfflineBlocklistDe =
      effectiveIpReport.score.breakdown.some((b) => b.id === 'blocklist_de') ||
      Boolean(f.blacklistSummary?.includes('Blocklist.de'));
    const hasDirectActiveBlacklist =
      f.ipsumHits >= 3 ||
      f.inBitwire ||
      hasAiActiveDnsbl ||
      hasOfflineBlocklistDe;
    const isExternalAbuserOnly = Boolean(
      !hasDirectActiveBlacklist &&
        f.ipsumHits === 0 &&
        !f.isBotProxy &&
        f.isAbuser &&
        !f.inSpamhausDrop &&
        !f.inAsnDrop,
    );

    const hasActiveBlacklist =
      hasDirectActiveBlacklist ||
      (f.isAbuser && !f.inSpamhausDrop && !f.inAsnDrop);
    const hasLowBlacklist = !hasActiveBlacklist && f.ipsumHits >= 1;

    if (hasActiveBlacklist && isExternalAbuserOnly) {
      pushFactor(
        {
          id: 'blacklist_active',
          category: 'ip',
          label: '出口被外部风控源标记为滥用风险',
          severity: 'critical',
          detail:
            '外部风控情报将该出口 IP 标记为存在滥用风险（当前实时与离线黑名单未见上榜），仍可能触发平台收紧核验或人机验证。',
        },
        w.blacklistActive,
        `外部风控源标滥用，上限 ≤ ${w.blacklistActive.cap}`,
      );
      ipCheckStatus = 'fail';
      ipIssues.push('外部风控源标滥用');
      rawActions.push({
        id: 'ai_ip_blacklist',
        severity: 'critical',
        category: 'ip',
        title: '出口被外部风控源标记为滥用风险',
        action:
          '这是出口 IP 的外部风控信誉标记（当前实时黑名单未见上榜），修改浏览器设置无效；若频繁遇到验证或受限，请更换低风险独立出口。',
        detail:
          '外部风控情报库标记了该地址的滥用风险，即使实时黑名单未直接收录，敏感平台仍可能提高校验强度。',
        observed: '外部风控情报返回滥用标记（当前实时与离线黑名单未见命中）。',
        whenToCare: '在登录、注册或高频对话时频繁触发人机验证、二次确认或风控提示。',
        howToVerify: '更换网络出口后点击「重新检测」，确认外部风控滥用标记消失。',
        guide: buildExternalAbuseActionGuide(),
      });
    } else if (hasActiveBlacklist) {
      const blDetail = hasCleanBlacklistSummary(f.blacklistSummary)
        ? '命中公开恶意黑名单'
        : f.blacklistSummary!;
      pushFactor(
        {
          id: 'blacklist_active',
          category: 'ip',
          label: `出口命中活跃黑名单（${blDetail}）`,
          severity: 'critical',
          detail: `该出口 IP 命中高置信公开滥用或恶意黑名单（${blDetail}），极易引发拦截、人机验证或风控复核。`,
        },
        w.blacklistActive,
        `活跃黑名单命中，上限 ≤ ${w.blacklistActive.cap}`,
      );
      ipCheckStatus = 'fail';
      ipIssues.push('活跃黑名单');
      rawActions.push({
        id: 'ai_ip_blacklist',
        severity: 'critical',
        category: 'ip',
        title: '出口 IP 命中公开恶意黑名单',
        action: `这是出口 IP 本身的信誉问题（${blDetail}），修改浏览器设置无效；请更换未命中黑名单的干净独立出口。`,
        detail: '多源黑名单记录会被边缘防火墙与平台风控直接采信，大幅提高验证与拦截概率。',
        observed: `当前出口命中：${blDetail}。`,
        whenToCare: '在登录、注册或高频对话时极易遇到 403、反复人机验证或风控提示。',
        howToVerify: '更换网络出口后点击「重新检测」，确认黑名单项变为「本次查询名单未见命中」。',
        guide: buildExitReputationActionGuide('blacklist'),
      });
    } else if (hasLowBlacklist) {
      pushFactor(
        {
          id: 'blacklist_low',
          category: 'ip',
          label: `出口命中轻度黑名单（IPsum ${f.ipsumHits} 源）`,
          severity: 'high',
          detail: `该 IP 在 ${f.ipsumHits} 个公开情报源中有记录，属于轻度风险提示，若反复验证再处理。`,
        },
        w.blacklistLow,
        `轻度黑名单命中，上限 ≤ ${w.blacklistLow.cap}`,
      );
      ipCheckStatus = 'fail';
      ipIssues.push(`IPsum ${f.ipsumHits} 源`);
      rawActions.push({
        id: 'ai_blacklist_low',
        severity: 'medium',
        category: 'ip',
        title: `出口命中轻度黑名单（IPsum ${f.ipsumHits} 源）`,
        action: '少量来源有记录，修改浏览器设置无效；若日常顺畅可先观察，反复遇到人机验证再更换未上榜出口。',
        detail: `该 IP 在 ${f.ipsumHits} 个公开情报名单中有记录，可能略微增加额外校验频率，若反复验证再处理。`,
        observed: `IPsum 命中 ${f.ipsumHits} 个公开风险情报源。`,
        whenToCare: '仅在反复出现人机验证、登录二次确认或风控提示时再处理。',
        howToVerify: '更换网络出口后点击「重新检测」，确认黑名单项无命中记录。',
        guide: buildExitReputationActionGuide('blacklist_low'),
      });
    }

    if ((f.isVpn || f.isBotProxy || f.isProxy || f.isBot || f.isWarp || f.isResidentialProxy) && !f.isRelay) {
      const anonLabel = f.isWarp
        ? 'Cloudflare WARP 共享隧道出口'
        : f.isVpn
          ? f.vpnProvider
            ? `商业 VPN 共享出口（${f.vpnProvider}）`
            : '商业 VPN 共享出口'
          : f.isResidentialProxy
            ? '商业住宅代理池出口'
            : f.isBotProxy || f.isBot
              ? '代理 Bot / 自动化高危出口'
              : '开放代理 / 中继出口';
      pushFactor(
        {
          id: 'vpn_or_bot_proxy',
          category: 'ip',
          label: anonLabel,
          severity: 'high',
          detail: `${anonLabel}存在大量多用户复用与自动化流量特征，${platformName} 风控对该类网段敏感度很高。`,
        },
        w.vpnOrBotProxy,
        `${anonLabel}，上限 ≤ ${w.vpnOrBotProxy.cap}`,
      );
      ipCheckStatus = 'fail';
      ipIssues.push(anonLabel);
      rawActions.push({
        id: 'ai_vpn_or_bot',
        severity: 'high',
        category: 'ip',
        title: `出口被识别为${anonLabel}`,
        action: '这是共享匿名网段属性，修改浏览器设置无法消除；长期使用请更换低复用、信誉清白的独立出口。',
        detail: '主流商业 VPN 与代理 Bot 网段长期被公开情报库标记，容易频繁触发验证或会话降级。',
        observed: `信誉库将当前出口归类为：${anonLabel}。`,
        whenToCare: '频繁遇到 Cloudflare 人机验证、登录异常或账号风控提醒时。',
        howToVerify: '切换网络出口后点击「重新检测」，确认匿名网络检测项未见命中。',
        guide: buildExitReputationActionGuide('vpn'),
      });
    } else if (isDirtyVps) {
      const provider = f.cloudProvider ?? effectiveIpReport.asn.org ?? '公共 VPS';
      pushFactor(
        {
          id: 'dirty_vps',
          category: 'ip',
          label: `公共 VPS 机房段（${provider}）`,
          severity: 'medium',
          detail: `${provider} 属于常见公共 VPS 机房托管段；机房属性本身不说明是否上榜（黑名单结果另看），较住宅家宽略易触发额外人机校验，建议保持固定单一出口。`,
        },
        w.dirtyVps,
        `公共 VPS 机房属性，上限 ≤ ${w.dirtyVps.cap}`,
      );
      if (ipCheckStatus === 'pass') ipCheckStatus = 'warn';
      ipIssues.push(`公共 VPS（${provider}）`);
      rawActions.push({
        id: 'ai_dirty_vps',
        severity: 'medium',
        category: 'ip',
        title: `出口属于公共 VPS 机房段（${provider}）`,
        action: '机房属性本身不说明是否上榜，黑名单结果另看；若未上榜且日常无频繁验证，保持该出口固定不乱切即可，反复弹验证再换住宅/ISP 出口。',
        detail: `${provider} 属于常见公共 VPS 托管段，机房属性会在 ${platformName} 侧带来轻度基础风控权重。`,
        observed: `出口归属于公共 VPS 机房段（${provider}），综合分上限 ≤ ${w.dirtyVps.cap}。`,
        whenToCare: '长期稳定使用或反复遇到人机验证、偶发风控审核时。',
        howToVerify: '观察下方 7 日稳定性记录保持出口固定，或更换住宅/ISP 出口后复测。',
        guide: buildExitReputationActionGuide('datacenter'),
      });
    } else if (
      (effectiveIpReport.ipType === 'datacenter' || f.isDatacenter) &&
      !f.isRelay
    ) {
      const provider = f.cloudProvider ?? effectiveIpReport.asn.org ?? '数据中心';
      const isSubleasedHosting = Boolean(
        effectiveIpReport.subleaseInfo?.status === 'subleased_hosting' ||
          (f.isSubleased && effectiveIpReport.subleaseInfo?.status !== 'subleased_org'),
      );
      const dcLabel = isSubleasedHosting
        ? `运营商子段外租托管（${provider}）`
        : `云厂商 / 数据中心机房段（${provider}）`;
      // 外租托管规则与方法论页同源（见 ai-risk-rules.ts）
      const dcRule: PenaltyRule = isSubleasedHosting ? subleasedHostingRule(w) : w.datacenterClean;
      pushFactor(
        {
          id: 'datacenter_clean',
          category: 'ip',
          label: dcLabel,
          severity: 'medium',
          detail: isSubleasedHosting
            ? `原宽带运营商子段已外租托管给 ${provider}，机房属性本身不说明是否上榜（黑名单结果另看），在 ${platformName} 上按外租托管网段收紧封顶（≤ ${dcRule.cap}）。`
            : `出口归属于数据中心机房段（${provider}），机房属性本身不说明是否上榜（黑名单结果另看），在 ${platformName} 上较住宅家宽更易触发额外人机校验。`,
        },
        dcRule,
        isSubleasedHosting
          ? `运营商子段外租托管，上限 ≤ ${dcRule.cap}`
          : `数据中心机房属性，上限 ≤ ${dcRule.cap}`,
      );
      if (ipCheckStatus === 'pass') ipCheckStatus = 'warn';
      ipIssues.push(isSubleasedHosting ? `外租托管（${provider}）` : `机房段（${provider}）`);
      rawActions.push({
        id: 'ai_datacenter_clean',
        severity: 'medium',
        category: 'ip',
        title: isSubleasedHosting
          ? `出口属于运营商外租托管子段（${provider}）`
          : `出口归属于数据中心机房段（${provider}）`,
        action: '机房属性本身不说明是否上榜，黑名单结果另看；若未上榜且日常顺畅，保持单一出口长期固定即可，反复遇到人机验证再更换住宅/ISP 出口。',
        detail: `数据中心网段在 ${platformName} 侧本身带有基础风控权重，且对高频切换出口更为敏感。`,
        observed: isSubleasedHosting
          ? `当前出口识别为运营商外租托管（${provider}），综合分上限 ≤ ${dcRule.cap}。`
          : `当前出口识别为数据中心机房段（${provider}），综合分上限 ≤ ${dcRule.cap}。`,
        whenToCare: '日常使用遇到频繁验证码或高价值账号长期驻留场景。',
        howToVerify: '观察近期出口稳定性记录，确认无频繁跳变，或更换住宅/ISP 出口后复测。',
        guide: buildExitReputationActionGuide('datacenter'),
      });
    } else if (effectiveIpReport.ipTypeReasonCode === 'backbone_transit') {
      const provider = effectiveIpReport.asn.org ?? '骨干转接网络';
      pushFactor(
        {
          id: 'backbone_transit',
          category: 'ip',
          label: `骨干转接网络（${provider}）`,
          severity: 'low',
          detail: '出口属于骨干转接网络。该属性不能证明家庭接入，也不能单独证明存在托管或滥用行为。',
        },
        w.backboneTransit,
      );
      if (ipCheckStatus === 'pass') ipCheckStatus = 'notice';
      ipIssues.push(`骨干转接网络（${provider}）`);
    } else if (f.isRelay) {
      pushFactor(
        {
          id: 'apple_private_relay',
          category: 'ip',
          label: 'Apple iCloud 私密转发出口',
          severity: 'low',
          detail: '合规隐私中继出口，信誉通常良好，但属于共享中继地址，偶发人机验证属正常现象。',
        },
        w.applePrivateRelay,
      );
      if (ipCheckStatus === 'pass') ipCheckStatus = 'notice';
      ipIssues.push('Apple 私密转发');
    } else if (effectiveIpReport.ipType === 'mobile' || f.isMobile) {
      pushFactor(
        {
          id: 'mobile_cgnat',
          category: 'ip',
          label: '移动蜂窝网络（CGNAT 共享出口）',
          severity: 'low',
          detail: '移动蜂窝出口整体信誉较高，因 CGNAT 多人共享仅作极轻度提示。',
        },
        w.mobileCgnat,
      );
    }

    // 同 /24 邻居污染
    const nb = effectiveIpReport.neighbor;
    if (nb.level === 'heavy' || nb.flaggedCount >= 20 || nb.highConfidenceCount >= 10) {
      pushFactor(
        {
          id: 'neighbor_high',
          category: 'ip',
          label: `同 /24 网段重度污染（${nb.flaggedCount} 个异常邻居）`,
          severity: 'high',
          detail: `同 /24 网段内存在 ${nb.flaggedCount} 个黑名单邻居（高置信 ${nb.highConfidenceCount} 个），整段连坐触发风控的概率偏高。`,
        },
        w.neighborHigh,
        `同 /24 网段重度污染，上限 ≤ ${w.neighborHigh.cap}`,
      );
      ipCheckStatus = 'fail';
      ipIssues.push(`/24 重度污染(${nb.flaggedCount})`);
      rawActions.push({
        id: 'ai_neighbor_high',
        severity: 'high',
        category: 'ip',
        title: `同 /24 网段存在重度邻居污染（${nb.flaggedCount} 个异常地址）`,
        action: '这是整段 /24 网段连坐风险，修改浏览器设置无效；建议切换至前三段不同的干净网段出口。',
        detail: `同 /24 网段内检测到 ${nb.flaggedCount} 个风险邻居（高置信 ${nb.highConfidenceCount} 个），连带风控风险较高。`,
        observed: `${nb.cidr24 ?? '同 /24 网段'} 异常邻居 ${nb.flaggedCount} 个，高置信 ${nb.highConfidenceCount} 个。`,
        whenToCare: '明明单 IP 未中黑名单却仍频繁触发风控或验证时。',
        howToVerify: '切换至不同网段出口后复测，确认同 /24 异常邻居降至较低水平。',
        guide: buildExitReputationActionGuide('neighbor'),
      });
    } else if (
      nb.level === 'elevated' ||
      nb.flaggedCount >= 5 ||
      nb.highConfidenceCount >= 4
    ) {
      pushFactor(
        {
          id: 'neighbor_medium',
          category: 'ip',
          label: `同 /24 网段存在多个异常邻居（${nb.flaggedCount} 个）`,
          severity: 'medium',
          detail: `同网段内有 ${nb.flaggedCount} 个地址命中黑名单，存在一定网段连坐风险。`,
        },
        w.neighborMedium,
      );
      if (ipCheckStatus === 'pass' || ipCheckStatus === 'notice') ipCheckStatus = 'warn';
      ipIssues.push(`/24 邻居偏杂(${nb.flaggedCount})`);
    }

    // ASN 污染密度
    const abuserScore = f.abuserScore;
    if (typeof abuserScore === 'number' && abuserScore >= 0.05) {
      const pct = (abuserScore * 100).toFixed(1);
      pushFactor(
        {
          id: 'asn_pollution_high',
          category: 'ip',
          label: `所属 ASN 污染密度偏高（${pct}%）`,
          severity: 'medium',
          detail: `所属自治系统整体风险地址占比达 ${pct}%，容易受到整网信誉连带降权。`,
        },
        w.asnPollutionHigh,
        typeof w.asnPollutionHigh.cap === 'number'
          ? `ASN 污染密度偏高，上限 ≤ ${w.asnPollutionHigh.cap}`
          : undefined,
      );
      if (ipCheckStatus === 'pass' || ipCheckStatus === 'notice') ipCheckStatus = 'warn';
      ipIssues.push(`ASN 污染 ${pct}%`);
    } else if (typeof abuserScore === 'number' && abuserScore >= 0.015) {
      const pct = (abuserScore * 100).toFixed(1);
      pushFactor(
        {
          id: 'asn_pollution_elevated',
          category: 'ip',
          label: `所属 ASN 存在轻度污染（${pct}%）`,
          severity: 'low',
          detail: `所属自治系统存在一定比例的风险邻居（${pct}%）。`,
        },
        w.asnPollutionElevated,
      );
    }

    // 跨区广播 IP
    if (effectiveIpReport.nativeCheck.status === 'broadcast') {
      const reg = effectiveIpReport.nativeCheck.registeredCountry ?? '未知';
      const loc = effectiveIpReport.nativeCheck.locatedCountry ?? '未知';
      pushFactor(
        {
          id: 'broadcast_ip',
          category: 'ip',
          label: `跨区广播 IP（登记 ${reg} → 定位 ${loc}）`,
          severity: platform === 'gemini' ? 'high' : 'low',
          detail:
            platform === 'gemini'
              ? `RIR 登记国（${reg}）与地理定位国（${loc}）不一致。Google GeoIP 对跨区广播段更新收敛偏慢，容易把出口误判为原登记地区。`
              : `RIR 登记国（${reg}）与地理定位国（${loc}）不一致，部分按注册地校验的策略可能出现抖动。`,
        },
        w.broadcastIp,
        typeof w.broadcastIp.cap === 'number'
          ? `跨区广播 IP 影响 GeoIP 判定，上限 ≤ ${w.broadcastIp.cap}`
          : undefined,
      );
      if (platform === 'gemini') {
        if (ipCheckStatus === 'pass' || ipCheckStatus === 'notice') {
          ipCheckStatus = 'warn';
        }
        rawActions.push({
          id: 'ai_gemini_broadcast',
          severity: 'high',
          category: 'ip',
          title: 'Gemini 对跨区广播 IP 的地域识别易滞后',
          action: `该段登记国（${reg}）与定位国（${loc}）不同；若出现地区误判，直接更换为登记与定位同国的原生出口即可。`,
          detail: 'Google 内部 GeoIP 库往往比第三方商业库收敛更慢，广播/租赁段容易被识别到旧归属地。',
          observed: `登记国为 ${reg}，当前地理库定位在 ${loc}。`,
          whenToCare: '定位显示为支持地区，但 Gemini 仍提示所在地区不受支持时。',
          howToVerify: '对比 Google 搜索页脚定位地区与本页归属地，或在切换出口后复测。',
          guide: buildExitReputationActionGuide('broadcast'),
        });
      }
      ipIssues.push(`广播段(${reg}→${loc})`);
    }

    // 多地理库国家定位分歧
    if (effectiveIpReport.geo.discrepancyLevel === 'country') {
      pushFactor(
        {
          id: 'geo_country_discrepancy',
          category: 'ip',
          label: '多地理库国家定位存在分歧',
          severity: platform === 'gemini' ? 'high' : 'low',
          detail:
            effectiveIpReport.geo.discrepancyNote ||
            '多个独立地理数据库对该 IP 的国家归属判断不一致，可能导致平台地域判定波动。',
        },
        w.geoCountryDiscrepancy,
        typeof w.geoCountryDiscrepancy.cap === 'number'
          ? `多地理库国家分歧，上限 ≤ ${w.geoCountryDiscrepancy.cap}`
          : undefined,
      );
      if (platform === 'gemini' && (ipCheckStatus === 'pass' || ipCheckStatus === 'notice')) {
        ipCheckStatus = 'warn';
      }
      ipIssues.push('多库国家分歧');
    }

    const scoreNote =
      effectiveIpReport.score.value !== null
        ? `纯净度 ${effectiveIpReport.score.value} 分`
        : effectiveIpReport.score.label;
    checks.push({
      key: 'ip_reputation',
      title: '出口 IP 信誉与类型',
      status: ipCheckStatus,
      currentValue:
        ipIssues.length > 0
          ? `${effectiveIpReport.ipTypeLabel} · ${ipIssues.slice(0, 2).join(' / ')}`
          : `${effectiveIpReport.ipTypeLabel} · ${scoreNote} · 未见黑名单`,
      recommendedValue: '干净住宅/移动宽带，无黑名单与重度邻居污染',
      detail:
        ipIssues.length > 0
          ? `当前出口 ${scoreNote}，主要观察项：${ipIssues.join('、')}。`
          : effectiveIpReport.ipType === 'isp_unverified'
            ? `当前出口为${effectiveIpReport.ipTypeLabel}（暂缺住宅接入证明），${scoreNote}，未命中公开黑名单与匿名代理库。`
            : `当前出口为${effectiveIpReport.ipTypeLabel}，${scoreNote}，未命中公开黑名单与匿名代理库。`,
    });
  }

  // 同平台次级 API/子域名独立出口信誉评估（即使主跨出口 B 报告暂未核实，也必须评估已核实的次级出口 C）
  const evaluatedCanonical = canonicalAiIp(evaluatedIp);
  const secondaryRisks = (input.secondaryIpReports ?? [])
    .filter((sec) => {
      const secCanonical = canonicalAiIp(sec.ip);
      return Boolean(secCanonical && secCanonical !== evaluatedCanonical);
    })
    .map((sec) => classifySecondaryIpRisk(sec, w))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  if (secondaryRisks.length > 0) {
    secondaryRisks.sort((a, b) => {
      const capDiff = (a.rule.cap ?? 100) - (b.rule.cap ?? 100);
      if (capDiff !== 0) return capDiff;
      return Math.abs(b.rule.delta) - Math.abs(a.rule.delta);
    });
    const worstSecondary = secondaryRisks[0];
    const existingIpCaps = factors
      .filter((item) => item.category === 'ip' && typeof item.hardCap === 'number')
      .map((item) => item.hardCap as number);
    const lowestExistingIpCap =
      existingIpCaps.length > 0 ? Math.min(...existingIpCaps) : null;
    const hasPrimaryHighOrMedIpPenalty = factors.some(
      (item) =>
        item.category === 'ip' &&
        (item.severity === 'critical' ||
          item.severity === 'high' ||
          item.severity === 'medium'),
    );
    const secCap = worstSecondary.rule.cap;
    const shouldPushSecondary =
      (typeof secCap === 'number' &&
        (lowestExistingIpCap === null || secCap < lowestExistingIpCap)) ||
      !hasPrimaryHighOrMedIpPenalty;
    if (shouldPushSecondary) {
      const isSevereSecondary = typeof secCap === 'number' && secCap <= 50;
      pushFactor(
        {
          id: 'secondary_api_ip_risk',
          category: 'ip',
          label: worstSecondary.label,
          severity: isSevereSecondary ? 'high' : 'medium',
          detail: worstSecondary.detail,
        },
        worstSecondary.rule,
        typeof secCap === 'number'
          ? `独立 API 子域名出口风险（${worstSecondary.ip}），上限 ≤ ${secCap}`
          : undefined,
      );
      const ipRepCheck = checks.find((item) => item.key === 'ip_reputation');
      if (ipRepCheck) {
        if (isSevereSecondary) {
          ipRepCheck.status = 'fail';
        } else if (ipRepCheck.status !== 'fail') {
          ipRepCheck.status = 'warn';
        }
        const riskSuffix = `子域名出口风险(${worstSecondary.ip})`;
        if (!ipRepCheck.currentValue.includes(worstSecondary.ip)) {
          ipRepCheck.currentValue = `${ipRepCheck.currentValue} · ${riskSuffix}`;
        }
      }
    }
  }

  // ===========================================================================
  // 3–9. 本机浏览器与网络传输维度（Lookup 模式纯函数兼容保留；现行页面与编排器已禁止第三方 IP 运行 AI 检测）
  // ===========================================================================
  if (mode === 'lookup') {
    const lookupChecks: Array<{
      key: AiEnvCheckItem['key'];
      title: string;
      recommendedValue: string;
      recommendedLabel?: string;
      detail: string;
    }> = [
      {
        key: 'routing_parity',
        title: '多域名与终端出口一致性',
        recommendedValue: '同平台网页、API 与终端走同一出口',
        detail: '指定 IP 查询模式下无法测量本机多域名与终端分流情况。',
      },
      {
        key: 'dns_leak',
        title: 'DNS 解析位置',
        recommendedValue: 'DNS 与出口同区或使用合规公共解析',
        detail: '指定 IP 查询模式下无法检测本机浏览器的 DNS 出口。',
      },
      {
        key: 'webrtc_leak',
        title: 'WebRTC 公网地址',
        recommendedValue: '不暴露与主出口不一致的国外公网地址',
        detail: '指定 IP 查询模式下无法触发本机浏览器 WebRTC STUN 探测。',
      },
      {
        key: 'ipv6_stack',
        title: 'IPv6 双栈暴露',
        recommendedValue: '仅 IPv4 或双栈同区一致',
        detail: '指定 IP 查询模式下无法检测本机 IPv4/IPv6 双栈并行状态。',
      },
      {
        key: 'locale_timezone',
        title: '时区与语言对齐',
        recommendedLabel: '比对依据',
        recommendedValue: effectiveIpReport?.geo.primary.timezone
          ? `出口所在地常用时区 ${effectiveIpReport.geo.primary.timezone}（仅用于比对，无需修改）`
          : '出口时区未知（仅用于比对，无需修改）',
        detail: '指定 IP 查询模式下不读取本机时区与语言偏好。',
      },
      {
        key: 'browser_integrity',
        title: '浏览器环境一致性',
        recommendedValue: '无内部时钟矛盾、无自动化特征、定位未授权',
        detail: '指定 IP 查询模式下不检测本机浏览器运行时特征。',
      },
      {
        key: 'ip_stability',
        title: '7 日出口 IP 稳定性',
        recommendedValue: '同平台出口地址相对稳定，避免高频跳区',
        detail: '指定 IP 查询模式不统计本机 7 日出口切换历史。',
      },
    ];

    for (const item of lookupChecks) {
      checks.push({
        key: item.key,
        title: item.title,
        status: 'unknown',
        currentValue: LOOKUP_UNMEASURED_TEXT,
        recommendedValue: item.recommendedValue,
        ...(item.recommendedLabel ? { recommendedLabel: item.recommendedLabel } : {}),
        detail: item.detail,
      });
    }
  } else {
    // -------------------------------------------------------------------------
    // 3. 多域名与终端出口一致性（routing_parity）
    // -------------------------------------------------------------------------
    const diag = verdict?.diagnostics ?? null;
    const crossCountrySplit = Boolean(diag && diag.uniqueCountries.length > 1);
    const sameCountryMultiIp = Boolean(
      diag && !crossCountrySplit && diag.uniqueIps.length > 1,
    );
    const relation = cliLinkage?.egressRelation;
    const hasKnownCliIps = Boolean(cliLinkage?.browserIp && cliLinkage?.cliIp);
    const cliDualStackSameAsn =
      cliLinkage?.status === 'mismatch' && relation === 'dual_stack_same_asn';
    const cliUnknownRelation =
      cliLinkage?.status === 'mismatch' &&
      (relation === 'unknown' || (!relation && !hasKnownCliIps));
    const cliMismatch =
      cliLinkage?.status === 'mismatch' &&
      !cliDualStackSameAsn &&
      !cliUnknownRelation;
    const cliMatched = cliLinkage?.status === 'matched';

    if (crossCountrySplit) {
      const countryList = diag!.uniqueCountries.join(' / ');
      pushFactor(
        {
          id: 'split_routing_cross_country',
          category: 'routing',
          label: `${platformName} 多域名跨地区分流（${countryList}）`,
          severity: 'high',
          detail:
            diag?.splitRoutingNote ||
            `${platformName} 网页端、API 与控制台域名落入不同国家/地区（${countryList}），易触发 OAuth 刷新失败或会话异地风控。`,
        },
        w.splitRoutingCrossCountry,
        `同平台多域名跨区分流，上限 ≤ ${w.splitRoutingCrossCountry.cap}`,
      );
      rawActions.push({
        id: 'ai_split_routing',
        severity: 'high',
        category: 'routing',
        title: `${platformName} 同平台子域名走了不同地区出口`,
        action: `将 ${platformName} 网页端、API 与控制台统一到同一地区和同一固定出口（当前分散在 ${countryList}），再重新检测。`,
        detail: '同一会话在主站与接口域名之间跨越不同国家，容易触发登录态失效或安全风控审核。',
        observed: diag?.splitRoutingNote || `多域名回显地区不一致：${countryList}。`,
        whenToCare: '遇到登录跳转循环、OAuth 刷新报错或网页正常但接口报错时。',
        howToVerify: '统一各域名出口并新开标签页点击「重新检测」，查看下方域名表归属是否完全一致。',
        guide: buildSplitRoutingActionGuide(platformName, 'cross_country'),
      });
    } else if (sameCountryMultiIp) {
      pushFactor(
        {
          id: 'split_routing_same_country',
          category: 'routing',
          label: `${platformName} 多域名使用 ${diag!.uniqueIps.length} 个不同出口 IP`,
          severity: 'medium',
          detail:
            diag?.splitRoutingNote ||
            `同一平台的不同子域名经过了 ${diag!.uniqueIps.length} 个不同出口地址，可能引发会话校验波动。`,
        },
        w.splitRoutingSameCountry,
      );
      rawActions.push({
        id: 'ai_split_routing_same_country',
        severity: 'medium',
        category: 'routing',
        title: `${platformName} 同地区子域名使用了多个不同出口 IP`,
        action: `尽量让 ${platformName} 网页端与接口域名共享同一固定出口，避免同一会话内频繁切换 IP。`,
        detail: '同国家多出口波动较跨国轻微，但在登录态刷新时仍可能增加额外校验。',
        observed: diag?.splitRoutingNote || `共观察到 ${diag!.uniqueIps.length} 个同国不同出口 IP。`,
        whenToCare: '同会话内频繁掉登录或接口偶发校验时。',
        howToVerify: '调整为单一固定出口后点击「重新检测」，确认下方域名实测表显示同一出口 IP。',
        guide: buildSplitRoutingActionGuide(platformName, 'same_country'),
      });
    }

    if (cliMismatch) {
      pushFactor(
        {
          id: 'cli_egress_mismatch',
          category: 'routing',
          label: '网页端与本机终端（CLI）出口 IP 不一致',
          severity: 'high',
          detail:
            '浏览器与终端命令行使用了不同公网出口。同一账号在网页与终端工具间切换不同 IP 时，易触发风控核验。',
        },
        w.cliMismatch,
        `网页与终端出口不一致，上限 ≤ ${w.cliMismatch.cap}`,
      );
      rawActions.push({
        id: 'ai_cli_mismatch',
        severity: 'high',
        category: 'routing',
        title: '浏览器与本机终端出口不一致',
        action: '检查终端的 HTTP_PROXY / HTTPS_PROXY 环境变量，让终端与浏览器走同一个出口。',
        detail: '开发者工具与网页端共用同一账号凭证，双端频繁来自不同公网出口是常见风控诱因。',
        observed: '联动测试显示浏览器出口与终端出口不同。',
        whenToCare: '在终端运行 CLI 工具或调用 API 同时打开网页端时。',
        howToVerify: '对齐终端出口后重新执行本页「多端核对」只读命令，确认两端出口一致。',
        guide: buildCliMismatchActionGuide(),
      });
    } else if (cliDualStackSameAsn) {
      pushFactor(
        {
          id: 'cli_dual_stack_same_asn',
          category: 'routing',
          label: '网页与终端为同运营商同国双栈（IPv4/IPv6 分流）',
          severity: 'low',
          detail:
            '浏览器与终端分别经由同一运营商、同一国家的 IPv4 与 IPv6 出口访问，属正常双栈波动；统一出栈协议可进一步消除 IP 切换。',
        },
        { delta: -4 },
      );
    }

    if (crossCountrySplit || cliMismatch) {
      checks.push({
        key: 'routing_parity',
        title: '多域名与终端出口一致性',
        status: 'fail',
        currentValue: [
          crossCountrySplit ? `多域名跨区分流（${diag!.uniqueCountries.join('/')}）` : null,
          cliMismatch ? '网页与终端出口不一致' : null,
        ]
          .filter(Boolean)
          .join(' · '),
        recommendedValue: '同平台网页、API 与终端保持同一出口地区与 IP',
        detail: '检测到多入口出口不一致，可能引发会话异常或风控审核。',
      });
    } else if (sameCountryMultiIp || cliDualStackSameAsn) {
      checks.push({
        key: 'routing_parity',
        title: '多域名与终端出口一致性',
        status: 'warn',
        currentValue: [
          sameCountryMultiIp ? `同区不同 IP（${diag!.uniqueIps.length} 个出口）` : null,
          cliDualStackSameAsn ? '同 ASN 双栈（IPv4/IPv6 分流）' : null,
        ]
          .filter(Boolean)
          .join(' · '),
        recommendedValue: '同平台子域名与终端统一走同一出口 IP',
        detail: cliDualStackSameAsn
          ? '网页与终端同属相同 ASN 与国家但分别走了 IPv4/IPv6，建议按需统一出栈地址。'
          : '虽属同一国家，但子域名落在多个出口 IP 上，建议保持统一。',
      });
    } else if (diag?.routingConsistent === true || cliMatched) {
      checks.push({
        key: 'routing_parity',
        title: '多域名与终端出口一致性',
        status: 'pass',
        currentValue: cliMatched ? '多域名及终端出口一致' : '已测核心域名出口一致',
        recommendedValue: '同平台网页、API 与终端保持同一出口',
        detail: diag?.summary || '网页与终端出口一致，未发现跨域名分流。',
      });
    } else if (platform === 'gemini' && verdict) {
      checks.push({
        key: 'routing_parity',
        title: '多域名与终端出口一致性',
        status: 'notice',
        currentValue: '单 API 端点已测 · 终端尚未联动比对',
        recommendedValue: '运行下方终端联动，确认网页与 CLI 同出口',
        detail: '浏览器侧仅 1 个可直接探测的 Gemini API 端点；若使用 Gemini CLI 或脚本调用，建议通过下方终端对比核实出口一致。',
      });
    } else {
      checks.push({
        key: 'routing_parity',
        title: '多域名与终端出口一致性',
        status: 'unknown',
        currentValue: '尚未完成多入口一致性核对',
        recommendedValue: '同平台网页、API 与终端保持同一出口',
        detail: '等待多域名实测或终端出口联动比对结果。',
      });
    }

    // -------------------------------------------------------------------------
    // 4. DNS 解析位置（dns_leak）
    // -------------------------------------------------------------------------
    if (!dnsData || dnsData.status === 'idle' || dnsData.status === 'running' || dnsData.status === 'unknown' || dnsData.status === 'error') {
      checks.push({
        key: 'dns_leak',
        title: 'DNS 解析位置',
        status: 'unknown',
        currentValue: 'DNS 探测暂未返回有效结果',
        recommendedValue: 'DNS 位于出口同区或使用主流公共解析',
        detail: '当前未读到完整的 DNS 解析服务器归属信息。',
      });
    } else {
      const resolverCountries = Array.from(
        new Set(
          dnsData.resolvers
            .map((r) => normalizeCountryCode(r.country))
            .filter((c): c is string => Boolean(c)),
        ),
      );
      const unsupportedResolvers = resolverCountries.filter(
        (cc) => cc === 'CN' || isCountrySupportedForPlatform(platform, cc) === false,
      );
      const supportedResolvers = resolverCountries.filter(
        (cc) => cc !== 'CN' && isCountrySupportedForPlatform(platform, cc) === true,
      );
      const hasMixedRestrictedDns =
        dnsData.cnLeakScope === 'mixed_split' ||
        (dnsData.status === 'notice' &&
          unsupportedResolvers.length > 0 &&
          supportedResolvers.length > 0);
      const hasUnsupportedDnsLeak =
        !hasMixedRestrictedDns &&
        (dnsData.status === 'critical' ||
          (dnsData.hasLeak === true && unsupportedResolvers.length > 0));
      const hasCrossRegionDnsLeak =
        !hasMixedRestrictedDns &&
        !hasUnsupportedDnsLeak &&
        (dnsData.status === 'risk' || dnsData.hasLeak === true);

      if (hasUnsupportedDnsLeak) {
        const areaText =
          unsupportedResolvers.length > 0
            ? unsupportedResolvers.map((c) => formatCountryLabel(c)).join(' / ')
            : '中国大陆或受限地区';
        pushFactor(
          {
            id: 'dns_leak_unsupported',
            category: 'leak',
            label: `DNS 解析落入受限地区（${areaText}）`,
            severity: 'critical',
            detail: `测试域名的递归解析器全部归属${areaText}。此结果无法证明 ${platformName} 域名走了同一条解析路径。`,
          },
          w.dnsLeakUnsupported,
          `测试域名全部使用受限地区 DNS，上限 ≤ ${w.dnsLeakUnsupported.cap}`,
        );
        checks.push({
          key: 'dns_leak',
          title: 'DNS 解析位置',
          status: 'fail',
          currentValue: `全部经过受限地区解析（${areaText}）`,
          recommendedValue: '与出口同区解析，或经海外公共加密 DNS（DoH）解析',
          detail: dnsData.conclusion,
        });
        rawActions.push({
          id: 'ai_dns_leak',
          severity: 'critical',
          category: 'environment',
          title: '测试域名全部经过受限地区 DNS 解析器',
          action:
            '先在浏览器把安全 DNS 设为「开启 + 自定义」（Cloudflare / Google）；若系统已接管或打不开网页则设为「关闭」。',
          detail: '不同域名可能使用不同的解析器，探测结果只覆盖本次测试域名。',
          observed: `${dnsData.conclusion}。测试记录的是递归解析器，无法据此确认 ${platformName} 获取了本机公网 IP。`,
          whenToCare: '出口位于海外但所有测试域名的 DNS 查询都落入受限地区运营商 DNS 时，说明浏览器或系统解析路径明显偏离出口地区。',
          howToVerify: '按下方步骤调整后刷新本页，确认解析服务商列表不再出现国内运营商，变为海外地区或 Cloudflare / Google 等公共 DNS。',
          guide: buildDnsActionGuide('all_cn'),
        });
      } else if (hasMixedRestrictedDns) {
        const restrictedText =
          unsupportedResolvers.length > 0
            ? unsupportedResolvers.map((c) => formatCountryLabel(c)).join(' / ')
            : '中国大陆';
        const overseasText =
          supportedResolvers.length > 0
            ? supportedResolvers.map((c) => formatCountryLabel(c)).join(' / ')
            : '海外地区';
        pushFactor(
          {
            id: 'dns_leak_mixed',
            category: 'leak',
            label: `测试域名存在混合 DNS 解析（${overseasText} + ${restrictedText}）`,
            severity: 'medium',
            detail: `测试域名同时观测到海外（${overseasText}）与受限地区（${restrictedText}）解析器，常见于按域名分流或本地预解析，不设硬上限，亦无法证明 ${platformName} 域名走了同一路径。`,
          },
          w.dnsLeakMixed,
        );
        checks.push({
          key: 'dns_leak',
          title: 'DNS 解析位置',
          status: 'warn',
          currentValue: `混合解析（${overseasText} + ${restrictedText}）`,
          recommendedValue: '与出口同区解析，或经海外公共加密 DNS（DoH）解析',
          detail: dnsData.conclusion,
        });
        rawActions.push({
          id: 'ai_dns_leak_mixed',
          severity: 'medium',
          category: 'environment',
          title: '测试域名存在混合 DNS 解析（同时含海外与国内解析器）',
          action:
            '常见于按域名分流，日常正常可不管；想统一走海外可调浏览器安全 DNS。',
          detail: '不同测试域名命中了不同解析路径；本项仅作温和扣分，不再一刀切封顶。',
          observed: `${dnsData.conclusion}。测试记录的是递归解析器，无法据此确认 ${platformName} 获取了本机公网 IP。`,
          whenToCare: '日常使用无异常时可保留现状；若希望所有浏览器域名查询完全统一走海外解析器，可按下方步骤调整。',
          howToVerify: '按下方指引调整后刷新本页，查看国内运营商 DNS 是否从列表中消失。',
          guide: buildDnsActionGuide('mixed_split'),
        });
      } else if (hasCrossRegionDnsLeak) {
        const areaText =
          resolverCountries.length > 0
            ? resolverCountries.map((c) => formatCountryLabel(c)).join(' / ')
            : '跨区非公共 DNS';
        pushFactor(
          {
            id: 'dns_leak_cross_region',
            category: 'leak',
            label: `DNS 解析跨区（${areaText}）`,
            severity: 'high',
            detail: `DNS 解析器所在地区（${areaText}）与当前出口地区不一致，存在跨区解析特征。`,
          },
          w.dnsLeakCrossRegion,
          `DNS 跨区解析，上限 ≤ ${w.dnsLeakCrossRegion.cap}`,
        );
        checks.push({
          key: 'dns_leak',
          title: 'DNS 解析位置',
          status: 'warn',
          currentValue: `跨区解析（${areaText}）`,
          recommendedValue: 'DNS 与出口同区或使用标准公共解析',
          detail: dnsData.conclusion,
        });
        rawActions.push({
          id: 'ai_dns_leak_cross_region',
          severity: 'high',
          category: 'environment',
          title: `DNS 解析器位于跨区非公共地区（${areaText}）`,
          action:
            '在浏览器安全 DNS 里改选自定义公共解析（Cloudflare / Google），或设为关闭交由系统管理。',
          detail: '当前 DNS 解析服务器不属于全球 Anycast 公共 DNS 且与出口不同国。',
          observed: `${dnsData.conclusion}。`,
          whenToCare: '当希望 DNS 解析归属地与主出口国家保持一致时。',
          howToVerify: '调整浏览器或系统 DNS 设置后刷新本页，查看解析器地区是否与出口一致或变为标准公共 DNS。',
          guide: buildDnsActionGuide('cross_region'),
        });
      } else {
        const resolverDesc =
          resolverCountries.length > 0
            ? resolverCountries.map((c) => formatCountryLabel(c)).join(' / ')
            : '合规解析';
        checks.push({
          key: 'dns_leak',
          title: 'DNS 解析位置',
          status: 'pass',
          currentValue: `未见受限区泄露（${resolverDesc}）`,
          recommendedValue: 'DNS 与出口同区或使用标准公共解析',
          detail: dnsData.conclusion,
        });
      }
    }

    // -------------------------------------------------------------------------
    // 5. WebRTC 公网地址（webrtc_leak）
    //    关键红线：仅国外 STUN 泄露（critical）扣分；仅国内 STUN（notice）0 扣分！
    //    按 webrtc.ts 输出的 noticeReason / unknownReason / protocolFamilyMismatch 精准分流文案。
    // -------------------------------------------------------------------------
    if (!webrtcData || webrtcData.status === 'idle' || webrtcData.status === 'running') {
      checks.push({
        key: 'webrtc_leak',
        title: 'WebRTC 公网地址',
        status: 'unknown',
        currentValue: '尚未完成 WebRTC 探测',
        recommendedValue: '不向国外 STUN 暴露非主出口公网地址',
        detail: '等待浏览器 WebRTC STUN 探测完成。',
      });
    } else if (webrtcData.status === 'unknown' || webrtcData.status === 'error') {
      const unknownReason = resolveWebRtcUnknownReason(webrtcData);
      let currentValue: string;
      let detail: string;

      switch (unknownReason) {
        case 'webrtc_disabled':
          currentValue = '浏览器已禁用 WebRTC';
          detail =
            '当前浏览器已禁用或不支持 RTCPeerConnection 接口，未通过 WebRTC 获取公网地址，本项不计分。';
          break;
        case 'mdns_only':
          currentValue = '仅返回 mDNS 匿名地址';
          detail =
            '全部 STUN 节点仅返回浏览器隐藏后的 mDNS（.local）候选地址，未获取到公网反射地址；按口径不据此判为正常或泄露，本项不计分。';
          break;
        case 'private_only':
          currentValue = '仅返回内网地址';
          detail =
            '全部 STUN 节点仅返回局域网或保留地址，未获取到公网反射地址；按口径不据此判为正常或泄露，本项不计分。';
          break;
        case 'all_timeout':
          currentValue = 'STUN 探测全部超时';
          detail =
            '本次测试的国内外 STUN 节点均在超时内未返回候选地址（可能未放行 STUN UDP 流量或受网络限制），暂无法判断，本项不计分。';
          break;
        case 'error':
          currentValue = 'WebRTC 探测执行异常';
          detail =
            webrtcData.conclusion ||
            '本次 WebRTC 探测执行异常，暂无法获取公网反射地址，本项不计分。';
          break;
        default:
          currentValue = '未获取到公网反射地址';
          detail =
            webrtcData.conclusion ||
            '当前浏览器未返回可用的公网 STUN 反射候选地址，本项不计分。';
          break;
      }

      checks.push({
        key: 'webrtc_leak',
        title: 'WebRTC 公网地址',
        status: 'unknown',
        currentValue,
        recommendedValue: '不向国外 STUN 暴露非主出口公网地址',
        detail,
      });
    } else if (webrtcData.status === 'critical') {
      const hasProtoMismatch = Boolean(webrtcData.protocolFamilyMismatch);
      pushFactor(
        {
          id: 'webrtc_global_leak',
          category: 'leak',
          label: '国外 WebRTC STUN 观察到非主出口公网地址',
          severity: 'critical',
          detail: '向海外 STUN 节点发起 ICE 探测时返回了与当前主出口不同的公网地址，网站可通过浏览器 WebRTC 直接读取。',
        },
        w.webrtcGlobalLeak,
        `国外 WebRTC 公网地址泄露，上限 ≤ ${w.webrtcGlobalLeak.cap}`,
      );
      checks.push({
        key: 'webrtc_leak',
        title: 'WebRTC 公网地址',
        status: 'fail',
        currentValue: hasProtoMismatch
          ? '国外 STUN 暴露额外公网地址（协议族不同，未直接比对）'
          : '国外 STUN 暴露额外公网地址',
        recommendedValue: '仅保留 mDNS / 内网地址或与主出口一致',
        detail:
          hasProtoMismatch && !webrtcData.conclusion.includes('协议族不同')
            ? `${webrtcData.conclusion}（协议族不同，未直接比对。）`
            : webrtcData.conclusion,
      });
      rawActions.push({
        id: 'ai_webrtc_global_leak',
        severity: 'critical',
        category: 'environment',
        title: '国外 WebRTC 探测暴露了非主出口公网地址',
        action:
          '这是浏览器隐私暴露：Chrome / Edge 装 Google 官方扩展限流，Firefox 改 1 个参数即可。',
        detail:
          '网页可通过标准 WebRTC ICE 协商获取浏览器 UDP 反射地址，当该地址与 HTTP 出口不同时会暴露额外公网地址。',
        observed: webrtcData.conclusion,
        whenToCare:
          '属于浏览器隐私保护范畴，如不希望访问的网页通过 WebRTC 读到与 HTTP 出口不同的另一个公网地址，可按下方分浏览器步骤限制。',
        howToVerify:
          '按下方步骤设置完成后回到本页点击「重新检测」，确认同一 STUN 测试不再返回额外公网地址。',
        guide: buildWebRtcActionGuide('global_leak'),
      });
    } else if (webrtcData.status === 'notice') {
      // 严守红线：notice 状态下 0 扣分（K1）
      const noticeReason = resolveWebRtcNoticeReason(webrtcData);
      const hasProtoMismatch = Boolean(webrtcData.protocolFamilyMismatch);
      const protoSuffix = hasProtoMismatch ? ' · 协议族不同，未直接比对' : '';
      const protoDetailSuffix = hasProtoMismatch
        ? ' 本次出口与 STUN 反射地址协议族不同，未直接比对。'
        : '';

      let currentValue: string;
      let recommendedValue = '国外 STUN 未观察到非主出口公网地址';
      let detail: string;

      switch (noticeReason) {
        case 'domestic_stun_with_global_match':
          currentValue = `国内 STUN 观察到另一公网地址（不计分）${protoSuffix}`;
          detail = `本次测试的国外 STUN 节点（Google、Cloudflare）看到的地址与网页出口一致，只有国内 STUN 节点看到了另一个公网地址，常见于国内网站按分流直连。网站可以自己选择 STUN 服务器，所以理论上别的网站也可能读到这个地址，这也是有的检测工具把它报为泄露的原因。本页只做提示，不计入 AI 综合分。${protoDetailSuffix}`;
          break;
        case 'domestic_stun_no_global_response':
          currentValue = `国内 STUN 观察到另一公网地址；缺少国外对照${protoSuffix}`;
          detail = `本次测试中，国内 STUN 节点看到了另一个公网地址，但国外节点无返回，无法对照国外 STUN 是否与网页出口一致。本页只做提示，不计入 AI 综合分。${protoDetailSuffix}`;
          break;
        case 'empty_http_exit_list':
          currentValue = `本次尚无可比对的 HTTP 出口地址${protoSuffix}`;
          recommendedValue = '获取到 HTTP 出口地址后再对照 STUN 反射结果';
          detail = `STUN 返回了公网反射地址，但本次尚无可比对的 HTTP 出口地址，暂无法判断是否存在差异，不计入 AI 综合分。${protoDetailSuffix}`;
          break;
        case 'exit_in_cn_no_split_compare':
          currentValue = `出口在中国大陆，不做国内外分流比对${protoSuffix}`;
          recommendedValue = '中国大陆出口不区分国内外 STUN 分流';
          detail = `当前网页出口位于中国大陆，不做国内外 STUN 分流比对，本项不计分。${protoDetailSuffix}`;
          break;
        case 'protocol_family_mismatch':
          currentValue = '协议族不同，未直接比对';
          recommendedValue = '同协议族出口与 STUN 反射地址一致';
          detail =
            'HTTP 出口地址与 STUN 返回地址的协议族不同，未直接比对。本页只做提示，不计入 AI 综合分。';
          break;
        case 'foreign_stun_matched_china_ip':
          currentValue = `国外 STUN 返回已知国内公网地址；尚无可比对的 HTTP 出口${protoSuffix}`;
          recommendedValue = '获取到 HTTP 出口地址后再对照 STUN 反射结果';
          detail = `本次尚无可比对的 HTTP 出口地址，国外 STUN 返回了与已知国内出口相同的公网地址，本页只做提示，不计入 AI 综合分。${protoDetailSuffix}`;
          break;
      }

      checks.push({
        key: 'webrtc_leak',
        title: 'WebRTC 公网地址',
        status: 'notice',
        currentValue,
        recommendedValue,
        detail,
      });
    } else {
      const hasProtoMismatch = Boolean(webrtcData.protocolFamilyMismatch);
      if (webrtcData.noticeReason === 'exit_in_cn_no_split_compare') {
        checks.push({
          key: 'webrtc_leak',
          title: 'WebRTC 公网地址',
          status: 'pass',
          currentValue: hasProtoMismatch
            ? '出口在中国大陆，不做国内外分流比对 · 协议族不同，未直接比对'
            : '出口在中国大陆，不做国内外分流比对',
          recommendedValue: '中国大陆出口不区分国内外 STUN 分流',
          detail: hasProtoMismatch
            ? '当前网页出口位于中国大陆，不做国内外 STUN 分流比对；本次协议族不同，未直接比对，本项不计分。'
            : '当前网页出口位于中国大陆，不做国内外 STUN 分流比对，本项不计分。',
        });
      } else {
        const baseCurrent = webrtcData.hasMdnsOnly
          ? '已由 mDNS 隐藏公网地址'
          : '未观察到额外公网地址';
        checks.push({
          key: 'webrtc_leak',
          title: 'WebRTC 公网地址',
          status: 'pass',
          currentValue: hasProtoMismatch
            ? `${baseCurrent}（协议族不同，未直接比对）`
            : baseCurrent,
          recommendedValue: '不向国外 STUN 暴露非主出口公网地址',
          detail:
            hasProtoMismatch && !webrtcData.conclusion.includes('协议族不同')
              ? `${webrtcData.conclusion}（协议族不同，未直接比对。）`
              : webrtcData.conclusion,
        });
      }
    }

    // -------------------------------------------------------------------------
    // 6. IPv6 双栈暴露（ipv6_stack）
    // -------------------------------------------------------------------------
    if (!egressData) {
      checks.push({
        key: 'ipv6_stack',
        title: 'IPv6 双栈暴露',
        status: 'unknown',
        currentValue: '双栈探测尚未完成',
        recommendedValue: '仅 IPv4 或双栈同区一致',
        detail: '等待 IPv4 / IPv6 双栈出口探测结果。',
      });
    } else if (!egressData.hasIpv6) {
      checks.push({
        key: 'ipv6_stack',
        title: 'IPv6 双栈暴露',
        status: 'pass',
        currentValue: '未检测到活跃 IPv6 出口（纯 IPv4）',
        recommendedValue: '仅 IPv4 或双栈同区一致',
        detail: '当前为纯 IPv4 出口，不存在 IPv4 与 IPv6 出口地区劈叉风险。',
      });
    } else {
      const intlV6Ep = egressData.endpoints.find(
        (ep) =>
          (ep.id === 'ipv6' || (ep.category !== 'china' && Boolean(ep.ip && ep.ip.includes(':')))) &&
          Boolean(ep.ip && ep.ip.includes(':')),
      );
      const domesticOnlyV6Ep = egressData.endpoints.find(
        (ep) => ep.id === 'china_cf' && Boolean(ep.ip && ep.ip.includes(':')),
      );
      const platformSeenV6 = Boolean(verdict?.seenIp && verdict.seenIp.includes(':'));
      const effectiveIntlV6 =
        intlV6Ep?.ip ??
        (platformSeenV6 ? verdict?.seenIp ?? null : null) ??
        (egressData.endpoints.length === 0 ? egressData.ipv6 : null);

      // 关键纠偏：仅国内直连（cloudflare-cn.com）检测到家宽 IPv6，而国际 IPv6 探针与 AI 平台实测均为 IPv4，
      // 属于正常的国内直连双栈分流，绝不应误判为“海外 AI 出口 IPv6 跨区泄露”！
      if (!effectiveIntlV6 && domesticOnlyV6Ep?.ip) {
        checks.push({
          key: 'ipv6_stack',
          title: 'IPv6 双栈暴露',
          status: 'notice',
          currentValue: '仅国内直连检测到 IPv6（国际走 IPv4，不扣分）',
          recommendedValue: '仅 IPv4 或国际双栈同区一致',
          detail: '国际 IPv6 探针与当前平台实测均走 IPv4，仅国内直连站点存在运营商 IPv6 双栈，不影响海外 AI 出口归属。',
        });
      } else {
        const v6Country = normalizeCountryCode(intlV6Ep?.country);
        // 严格解耦「地区受限」与「IPv4/IPv6 跨国不一致」：
        // 只有主出口国家与 IPv6 国家均已知且明确不同（或非 CN 主出口叠加国内运营商 IPv6 段）时，才触发 ipv6_cross_country；
        // 若两端同处受限地区（如 CN + CN）或主出口国家未知，绝不误发跨国关闭 IPv6 指引（地区受限本身已由 region_unsupported 承接）。
        const v6CrossCountry = Boolean(
          v6Country && exitCountry && v6Country !== exitCountry,
        );
        const v6CnPrefixMismatch = Boolean(
          effectiveIntlV6 &&
            CN_ISP_IPV6_PREFIX_RE.test(effectiveIntlV6) &&
            exitCountry &&
            exitCountry !== 'CN',
        );

        if (v6CrossCountry || v6CnPrefixMismatch) {
          const v6AreaDesc = v6Country
            ? formatCountryLabel(v6Country)
            : '中国大陆运营商 IPv6 段';
          pushFactor(
            {
              id: 'ipv6_cross_country',
              category: 'leak',
              label: `国际 IPv6 与 IPv4 出口地区不一致（IPv6 归属 ${v6AreaDesc}）`,
              severity: platform === 'gemini' ? 'critical' : 'high',
              detail:
                platform === 'gemini'
                  ? `检测到国际活跃 IPv6 出口位于 ${v6AreaDesc}，与当前 IPv4 出口不一致。Google 与 Gemini 优先走 IPv6，极易直接触发地区限制。`
                  : `检测到国际活跃 IPv6 出口位于 ${v6AreaDesc}，与主出口地区不一致，部分支持双栈的请求可能经由 IPv6 外露。`,
            },
            w.ipv6CrossCountry,
            `IPv6 双栈跨区出口，上限 ≤ ${w.ipv6CrossCountry.cap}`,
          );
          checks.push({
            key: 'ipv6_stack',
            title: 'IPv6 双栈暴露',
            status: 'fail',
            currentValue: `双栈跨区（IPv6：${v6AreaDesc}）`,
            recommendedValue: '仅 IPv4 或 IPv4/IPv6 同区一致',
            detail: '国际 IPv6 出口地区与主出口不一致，双栈优先连接时可能呈现另一地区地址。',
          });
          rawActions.push({
            id: 'ai_ipv6_mismatch',
            severity: platform === 'gemini' ? 'critical' : 'high',
            category: 'routing',
            title: '检测到国际 IPv6 出口与 IPv4 出口地区不一致',
            action:
              '最快做法：在系统网络里关闭公网 IPv6（macOS 选「仅本地链接」，Windows 取消勾选 IPv6）。',
            detail:
              platform === 'gemini'
                ? 'Google 域名普遍提供 AAAA 记录且浏览器优先使用 IPv6，双栈地区不一致时可能触发地区判定差异。'
                : '现代浏览器会按 Happy Eyeballs 优先尝试 IPv6，跨区双栈容易导致请求落入非预期地区。',
            observed: `检测到国际活跃 IPv6（归属 ${v6AreaDesc}），与主出口 ${formatCountryLabel(exitCountry)} 不一致。`,
            whenToCare: '需要双栈出口地区保持一致，或发现实际出口与 IPv4 地区不一致时。',
            howToVerify: '按下方系统步骤调整后点击「重新检测」，确认变为纯 IPv4 或双栈同区一致。',
            guide: buildIpv6ActionGuide(),
          });
        } else {
          pushFactor(
            {
              id: 'ipv6_active_dual_stack',
              category: 'leak',
              label: '检测到国际活跃 IPv6 双栈出口',
              severity: 'medium',
              detail:
                platform === 'gemini'
                  ? '当前网络同时存在国际 IPv4 与 IPv6 出口。Google 与 Gemini 优先经由 IPv6 访问，建议核实 IPv6 地址的归属地与信誉同样干净。'
                  : '当前网络处于国际 IPv4/IPv6 双栈状态，不同子域名可能在两个地址栈之间切换，建议留意双栈归属一致性。',
            },
            w.ipv6ActiveDualStack,
            typeof w.ipv6ActiveDualStack.cap === 'number'
              ? `Gemini 双栈 IPv6 活跃，上限 ≤ ${w.ipv6ActiveDualStack.cap}`
              : undefined,
          );
          checks.push({
            key: 'ipv6_stack',
            title: 'IPv6 双栈暴露',
            status: 'warn',
            currentValue: '活跃双栈（同时具备国际 IPv4 与 IPv6）',
            recommendedValue: 'IPv6 归属与 IPv4 一致或仅使用 IPv4',
            detail: '已检测到国际活跃 IPv6 出口，建议同时核对 IPv6 所在地区与信誉。',
          });
        }
      }
    }

    // -------------------------------------------------------------------------
    // 7. 时区与语言轻度对齐（locale_timezone）
    //    关键红线：仅在支持地区非 CN 出口时评估，合并扣分严格封顶（以 ai-risk-rules.ts 为准：
    //    Claude ≤5 / ChatGPT 与 Gemini ≤4），检查状态最多 notice，绝不标红、绝不给修改处方！
    // -------------------------------------------------------------------------
    const tzAlign = input.timezoneAlignment ?? envData?.timezoneAlignment ?? null;
    const langAlign = input.languageAlignment ?? envData?.languageAlignment ?? null;

    const tzEnvItem = envData?.items.find((i) => i.id === 'timezone') ?? null;
    const langEnvItem = envData?.items.find((i) => i.id === 'language') ?? null;

    const hasLocaleData = Boolean(tzAlign || langAlign || tzEnvItem || langEnvItem);

    if (!hasLocaleData) {
      checks.push({
        key: 'locale_timezone',
        title: '时区与语言对齐',
        status: 'unknown',
        currentValue: '暂未读取本机时区与语言信息',
        recommendedLabel: '比对依据',
        recommendedValue: effectiveIpReport?.geo.primary.timezone
          ? `出口所在地常用时区 ${effectiveIpReport.geo.primary.timezone}（仅用于比对，无需修改）`
          : '出口时区未知（仅用于比对，无需修改）',
        detail: '尚未采集浏览器时区与语言偏好。',
      });
    } else if (!regionSupportedForLocale) {
      checks.push({
        key: 'locale_timezone',
        title: '时区与语言对齐',
        status: 'notice',
        currentValue: '受限或中国大陆出口（不额外扣分）',
        recommendedLabel: '比对依据',
        recommendedValue: '出口位于支持地区后再按出口常用时区比对（仅用于比对，无需修改）',
        detail: '当前出口并非海外支持地区，不对时区与语言偏好做额外扣分。',
      });
    } else {
      const tzMismatch = tzAlign
        ? tzAlign.status === 'mismatch'
        : tzEnvItem?.status === 'notice';
      const langMismatch = langAlign
        ? langAlign.status === 'mismatch'
        : langEnvItem?.status === 'notice';

      let remainingCap = w.maxLocaleAlignmentPenalty;
      if (tzMismatch && remainingCap > 0) {
        const applied = Math.min(Math.abs(w.timezoneMismatch.delta), remainingCap);
        remainingCap -= applied;
        pushFactor(
          {
            id: 'timezone_mismatch',
            category: 'environment',
            label: '浏览器时区与出口所在时区存在跨区差异',
            severity: 'low',
            detail:
              tzAlign?.summary ||
              '浏览器时区与当前出口所在地存在跨时区差异（属常见跨区使用场景，仅作极轻度参考）。',
          },
          { delta: -applied },
        );
      }

      if (langMismatch && remainingCap > 0) {
        const applied = Math.min(Math.abs(w.languageMismatch.delta), remainingCap);
        remainingCap -= applied;
        pushFactor(
          {
            id: 'language_mismatch',
            category: 'environment',
            label: '浏览器主语言与出口地区常用语言不同',
            severity: 'low',
            detail:
              langAlign?.summary ||
              '浏览器首选语言与出口国家常见语言不同（正常多语/中文使用习惯属常见现象，仅作极轻度参考）。',
          },
          { delta: -applied },
        );
      }

      // 显式平台隔离（K3）：仅在 /claude、出口位于支持地区且非受限/拦截状态、
      // 且存在结构化 tzAlign 明确判定为中国大陆 IANA 时区时标注（不含 Etc/GMT-8、港澳台、旧 items）
      const isApiRestrictedOrBlocked =
        verdict?.apiProbeStatus === 'restricted' || verdict?.apiProbeStatus === 'blocked';
      const showChinaMainlandTzNote =
        platform === 'claude' &&
        regionSupportedForLocale &&
        !isApiRestrictedOrBlocked &&
        tzAlign?.isChinaMainlandTimezone === true;

      const rawTzText = tzAlign?.browserTimezone ?? tzEnvItem?.detectedValue ?? '已读取';
      const currentLangText = langAlign?.primaryLanguage ?? langEnvItem?.detectedValue ?? '已读取';
      const tzLangPair = showChinaMainlandTzNote
        ? `${rawTzText}（中国大陆时区）· ${currentLangText}`
        : `${rawTzText} · ${currentLangText}`;

      const actualExitTz = tzAlign
        ? (tzAlign.exitTimezone?.trim() || null)
        : (tzEnvItem?.expectedValue?.trim() || null);
      const basisValue = actualExitTz
        ? `出口所在地常用时区 ${actualExitTz}（仅用于比对，无需修改）`
        : '出口时区未知（仅用于比对，无需修改）';

      const tzStatus: TimezoneAlignmentResult['status'] = tzAlign
        ? tzAlign.status
        : tzMismatch
          ? 'mismatch'
          : tzEnvItem?.status === 'unknown'
            ? 'unknown'
            : 'aligned';

      const passOffsetTag =
        tzStatus === 'aligned'
          ? '与出口时区一致'
          : tzStatus === 'offset-match'
            ? '时区名不同，当前 UTC 偏移相差不超过 1 小时'
            : '出口时区未知，没有比对';

      const offsetDetailPrefix =
        tzStatus === 'aligned'
          ? '与出口时区一致。'
          : tzStatus === 'offset-match'
            ? '时区名不同，当前 UTC 偏移相差不超过 1 小时。'
            : tzStatus === 'unknown'
              ? '出口时区未知，没有比对。'
              : '';

      // 说清两件事：是不是大陆时区本身不扣分；时区和出口时差超过 1 小时的那几分照常算（分值取自规则表）
      const claudeMainlandDetailSuffix = showChinaMainlandTzNote
        ? ` 当前浏览器时区属于中国大陆时区，网页可以读到这个值。是不是大陆时区本身不扣分；时区和出口所在地时差超过 1 小时的，照常扣 ${Math.abs(w.timezoneMismatch.delta)} 分（和语言合计最多扣 ${w.maxLocaleAlignmentPenalty} 分）。相关公开报道的背景见常见问题「Claude Code 与时区的报道」。`
        : '';
      const claudeFaqAnchor = showChinaMainlandTzNote
        ? {
            id: 'faq-claude-code-timezone',
            label: '查看常见问题「Claude Code 与时区的报道」',
          }
        : null;

      if (tzMismatch || langMismatch) {
        const noticeBaseDetail =
          tzStatus === 'mismatch'
            ? '时区或语言与出口所在地不同属于正常跨语使用场景，本模型仅作封顶轻度提示，不会据此判高危。'
            : `${offsetDetailPrefix}首选语言与出口地区常用语言不同属于正常跨语使用场景，本模型仅作封顶轻度提示，不会据此判高危。`;
        checks.push({
          key: 'locale_timezone',
          title: '时区与语言对齐',
          status: 'notice',
          currentValue: `${tzLangPair}（轻度参考）`,
          recommendedLabel: '比对依据',
          recommendedValue: basisValue,
          faqAnchor: claudeFaqAnchor,
          detail: `${noticeBaseDetail}${claudeMainlandDetailSuffix}`,
        });
      } else {
        checks.push({
          key: 'locale_timezone',
          title: '时区与语言对齐',
          status: 'pass',
          currentValue: `${tzLangPair}（${passOffsetTag}）`,
          recommendedLabel: '比对依据',
          recommendedValue: basisValue,
          faqAnchor: claudeFaqAnchor,
          detail: `${offsetDetailPrefix}${claudeMainlandDetailSuffix}`,
        });
      }
    }

    // -------------------------------------------------------------------------
    // 8. 浏览器环境一致性（browser_integrity）
    // -------------------------------------------------------------------------
    const clockContradiction = Boolean(
      envData?.items.some((i) => i.id === 'utc_offset' && i.status === 'severe'),
    );
    const hasWebdriverOrHeadless = Boolean(
      browserSignals &&
        (browserSignals.webdriver || browserSignals.headlessHints.length > 0),
    );
    const hasPlatformMismatch = Boolean(
      browserSignals && browserSignals.platformConsistency === 'mismatch',
    );
    const hasGeolocationGranted = Boolean(
      browserSignals && browserSignals.geolocationPermission === 'granted',
    );

    if (!browserSignals && !envData) {
      checks.push({
        key: 'browser_integrity',
        title: '浏览器环境一致性',
        status: 'unknown',
        currentValue: '尚未采集浏览器运行时特征',
        recommendedValue: '无内部时钟矛盾、无自动化特征、未向站点常开定位',
        detail: '等待浏览器环境一致性探针完成。',
      });
    } else {
      const browserIssues: string[] = [];
      let browserStatus: AiEnvCheckItem['status'] = 'pass';

      if (clockContradiction) {
        pushFactor(
          {
            id: 'clock_contradiction',
            category: 'environment',
            label: '设备内部时钟读数自相矛盾（Date 与 Intl 偏移冲突）',
            severity: 'high',
            detail:
              '浏览器 Date.getTimezoneOffset() 与 Intl.DateTimeFormat 报告的时区偏移不一致，常见于不完整的时区伪装插件。',
          },
          w.clockContradiction,
          `浏览器内部时钟自相矛盾，上限 ≤ ${w.clockContradiction.cap}`,
        );
        browserStatus = 'fail';
        browserIssues.push('Date/Intl 时钟冲突');
        rawActions.push({
          id: 'ai_clock_contradiction',
          severity: 'high',
          category: 'environment',
          title: '浏览器内部时区读数自相矛盾',
          action: '打开扩展管理页（chrome://extensions），停用仅改写部分时区 API 或防指纹的冲突扩展，恢复 Date 与 Intl 一致。',
          detail: '反欺诈脚本会同时交叉核对 Date 与 Intl 偏移，两处互相打架比单纯跨时区更易触发风控。',
          observed: 'Date.getTimezoneOffset() 与 Intl 时区偏移计算结果不一致。',
          whenToCare: '只要出现该矛盾即建议立刻排查，属于典型环境自相矛盾信号。',
          howToVerify: '停用冲突扩展后刷新本页，确认不再提示 Date/Intl 时钟冲突。',
          guide: buildClockContradictionActionGuide(),
        });
      }

      if (hasWebdriverOrHeadless) {
        const hintDesc = [
          browserSignals!.webdriver ? 'navigator.webdriver=true' : null,
          ...browserSignals!.headlessHints,
        ]
          .filter(Boolean)
          .join(' / ');
        pushFactor(
          {
            id: 'webdriver_or_headless',
            category: 'environment',
            label: `检测到浏览器自动化 / 无头环境特征（${hintDesc}）`,
            severity: 'high',
            detail: `当前浏览器暴露了自动化控制标记（${hintDesc}），主流反机器人防线会直接提高人机验证或拦截强度。`,
          },
          w.webdriverOrHeadless,
          `浏览器自动化特征暴露，上限 ≤ ${w.webdriverOrHeadless.cap}`,
        );
        browserStatus = 'fail';
        browserIssues.push(`自动化特征(${hintDesc})`);
        rawActions.push({
          id: 'ai_webdriver_detected',
          severity: 'high',
          category: 'environment',
          title: '检测到浏览器自动化控制特征',
          action: '请关闭自动化驱动或远程调试窗口，换用常规桌面浏览器正常打开访问。',
          detail: 'Cloudflare 与平台前端风控脚本会直接检测 navigator.webdriver 及无头标识。',
          observed: `检测到标记：${hintDesc}。`,
          whenToCare: '在自动化驱动或远程调试浏览器中访问 AI 平台时。',
          howToVerify: '换用常规浏览器打开本页复测，确认无自动化标记。',
          guide: buildWebdriverActionGuide(),
        });
      }

      if (hasPlatformMismatch) {
        const detailText =
          browserSignals!.platformMismatchDetail ||
          'User-Agent 与 navigator.platform / userAgentData 声明的操作系统不一致';
        pushFactor(
          {
            id: 'platform_consistency_mismatch',
            category: 'environment',
            label: '浏览器 UA 与底层操作系统声明不一致',
            severity: 'medium',
            detail: `${detailText}，常见于仅修改 UA 字符串但未同步底层平台参数的伪装插件。`,
          },
          w.platformConsistencyMismatch,
        );
        if (browserStatus === 'pass') browserStatus = 'warn';
        browserIssues.push('UA/OS 平台冲突');
        rawActions.push({
          id: 'ai_platform_mismatch',
          severity: 'medium',
          category: 'environment',
          title: '浏览器 UA 与底层操作系统声明不一致',
          action: '打开浏览器扩展管理页（chrome://extensions）关闭改写 User-Agent 的扩展，并确认未在开发者工具中开启设备模拟。',
          detail: `${detailText}，恢复浏览器真实 UA 可消除平台声明冲突。`,
          observed: detailText,
          whenToCare: '安装过 UA 切换插件或开启过开发者工具手机模拟后访问重要站点时。',
          howToVerify: '停用 UA 改写并刷新本页，确认 UA/OS 平台冲突提示消失。',
          guide: buildPlatformMismatchActionGuide(),
        });
      }

      if (hasGeolocationGranted) {
        pushFactor(
          {
            id: 'geolocation_granted',
            category: 'environment',
            label: '浏览器已向当前站点授予地理定位权限',
            severity: 'medium',
            detail:
              '浏览器 Geolocation 权限为 granted（已允许），若系统定位坐标与出口 IP 所在国家不一致，可能产生额外地理冲突信号。',
          },
          w.geolocationGranted,
        );
        if (browserStatus === 'pass') browserStatus = 'warn';
        browserIssues.push('定位权限已授予');
        rawActions.push({
          id: 'ai_geolocation_granted',
          severity: 'medium',
          category: 'environment',
          title: '浏览器已授予站点地理定位权限',
          action: '点击浏览器地址栏最左侧图标，将「位置信息 / 定位」从允许改为「每次询问」或「禁止」，刷新即可消除。',
          detail: '当实际 GPS/Wi-Fi 坐标与海外出口所在地区不同时，常驻允许定位可能产生位置冲突。',
          observed: '浏览器 Geolocation 权限状态为 granted（已允许）。',
          whenToCare: '物理所在地与当前出口国家不同，且不希望网页读取精确定位坐标时。',
          howToVerify: '将站点位置权限改为「询问」或「禁止」后刷新本页，确认该扣分项消失。',
          guide: buildGeolocationActionGuide(),
        });
      }

      const hasCanvasNoise = browserSignals?.canvasConsistent === false;
      const hasAudioNoise = browserSignals?.audioConsistent === false;
      const softNoiseNotices = [
        hasCanvasNoise ? 'Canvas 读数防指纹波动（不扣分）' : null,
        hasAudioNoise ? 'Audio 读数防指纹波动（不扣分）' : null,
      ].filter((x): x is string => Boolean(x));

      if (browserStatus === 'pass' && softNoiseNotices.length > 0) {
        browserStatus = 'notice';
      }

      checks.push({
        key: 'browser_integrity',
        title: '浏览器环境一致性',
        status: browserStatus,
        currentValue:
          browserIssues.length > 0
            ? browserIssues.join(' · ')
            : softNoiseNotices.length > 0
              ? softNoiseNotices.join(' · ')
              : browserSignals
                ? `${browserSignals.osLabel} · ${browserSignals.browserLabel} · 自洽正常`
                : '未发现内部环境矛盾',
        recommendedValue: '无内部时钟矛盾、无自动化标记、未常开地理定位',
        detail:
          browserIssues.length > 0
            ? `观察到以下浏览器环境异常：${browserIssues.join('、')}。`
            : softNoiseNotices.length > 0
              ? `未发现伪装矛盾；检测到浏览器开启了轻度渲染随机化或隐私扩展（${softNoiseNotices.join('、')}），不计入扣分。`
              : '浏览器时钟、平台声明与自动化特征检查均正常自洽。',
      });
    }

    // -------------------------------------------------------------------------
    // 9. 7 日出口 IP 稳定性（ip_stability）
    // -------------------------------------------------------------------------
    if (!platformStability || platformStability.records.length === 0) {
      checks.push({
        key: 'ip_stability',
        title: '7 日出口 IP 稳定性',
        status: 'unknown',
        currentValue: '暂无 7 日历史对照记录',
        recommendedValue: '同平台保持相对稳定的出口地址与地区',
        detail: '首次访问或已清空本地记录，后续复测将自动对比 7 日出口稳定性（仅存本机）。',
      });
    } else if (platformStability.hoppingRisk === 'high') {
      pushFactor(
        {
          id: 'ip_hopping_high',
          category: 'stability',
          label: `7 日出口频繁切换（${platformStability.uniqueIps7d} 个 IP / ${platformStability.uniqueCountries7d} 个地区）`,
          severity: 'high',
          detail: platformStability.summary,
        },
        w.hoppingHigh,
        `7 日出口高频切换，上限 ≤ ${w.hoppingHigh.cap}`,
      );
      checks.push({
        key: 'ip_stability',
        title: '7 日出口 IP 稳定性',
        status: 'fail',
        currentValue: `高频变动（${platformStability.uniqueIps7d} IP · ${platformStability.uniqueCountries7d} 国）`,
        recommendedValue: '固定 1 个稳定出口地址，避免频繁跨国切换',
        detail: platformStability.summary,
      });
      rawActions.push({
        id: 'ai_ip_hopping',
        severity: 'high',
        category: 'routing',
        title: `近 7 日 ${platformName} 出口地址切换过于频繁`,
        action: `近 7 日已记录 ${platformStability.uniqueIps7d} 个出口 IP（跨 ${platformStability.uniqueCountries7d} 个地区），请选定 1 个稳定出口固定使用，不要开启高频自动切节点。`,
        detail: '短时间内在多国或多个机房 IP 间频繁跳动是账号风控系统高度关注的异常行为模式。',
        observed: platformStability.summary,
        whenToCare: '长期登录重要账号或反复触发重新登录、安全核验时。',
        howToVerify: '固定单一出口连续使用数日后，本机历史统计将恢复为稳定。',
        guide: buildExitReputationActionGuide('hopping'),
      });
    } else if (platformStability.hoppingRisk === 'moderate') {
      pushFactor(
        {
          id: 'ip_hopping_moderate',
          category: 'stability',
          label: `7 日出口存在一定变动（${platformStability.uniqueIps7d} 个 IP / ${platformStability.uniqueCountries7d} 个地区）`,
          severity: 'low',
          detail: platformStability.summary,
        },
        w.hoppingModerate,
      );
      checks.push({
        key: 'ip_stability',
        title: '7 日出口 IP 稳定性',
        status: 'warn',
        currentValue: `中度变动（${platformStability.uniqueIps7d} IP · ${platformStability.uniqueCountries7d} 国）`,
        recommendedValue: '尽量减少跨区切换，保持单一稳定出口',
        detail: platformStability.summary,
      });
    } else {
      checks.push({
        key: 'ip_stability',
        title: '7 日出口 IP 稳定性',
        status: 'pass',
        currentValue: `稳定（近 7 日 ${platformStability.uniqueIps7d} IP · ${platformStability.uniqueCountries7d || 1} 地区）`,
        recommendedValue: '保持出口地址与地区稳定',
        detail: platformStability.summary,
      });
    }
  }

  // ===========================================================================
  // 汇总计分、施加硬上限、生成正向因子、摘要与优先行动项（0–4 条）
  // ===========================================================================
  const rawScore = factors.reduce((acc, f) => acc + f.impact, 100);
  let finalScore = Math.max(0, Math.min(100, Math.round(rawScore)));
  let hardCapApplied: { cap: number; reason: string } | null = null;

  if (caps.length > 0) {
    caps.sort((a, b) => a.cap - b.cap);
    const strictest = caps[0];
    if (finalScore > strictest.cap) {
      finalScore = strictest.cap;
    }
    hardCapApplied = strictest;
  }

  if (factors.length === 0) {
    factors.push({
      id: 'clean_environment',
      category: 'ip',
      label: '未发现明显网络与环境风控诱因',
      impact: 0,
      severity: 'positive',
      detail: `当前已测维度的地区合规性、出口信誉及网络传输检查均表现自然。`,
    });
  } else {
    factors.sort((a, b) => factorSortRank(a) - factorSortRank(b));
  }

  const tierMeta = resolveAiRiskTier(finalScore);
  const riskIndex = 100 - finalScore;

  // Deduplicate & sort priority actions (0-4 items)
  const seenActionIds = new Set<string>();
  const priorityActions: PrioritySuggestion[] = rawActions
    .filter((a) => {
      if (seenActionIds.has(a.id)) return false;
      seenActionIds.add(a.id);
      return true;
    })
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .slice(0, 4)
    .map((a, idx) => ({
      ...a,
      priority: (idx + 1) as 1 | 2 | 3 | 4,
    }));

  const isPartial =
    mode === 'lookup' ||
    !effectiveIpReport ||
    usesDifferentUnverified ||
    !dnsData ||
    !webrtcData ||
    !egressData;

  const negativeFactors = factors.filter((f) => f.impact < 0);
  let summary: string;
  if (hardCapApplied) {
    summary = `${platformName} 综合环境分 ${finalScore}（${tierMeta.banLikelihoodLabel}），受「${hardCapApplied.reason}」限制${mode === 'lookup' ? '（指定 IP 模式未测本机浏览器维度）' : ''}。`;
  } else if (negativeFactors.length === 0) {
    summary = `${platformName} 综合环境分 ${finalScore}（${tierMeta.banLikelihoodLabel}），已测网络与环境信号表现自然${mode === 'lookup' ? '（指定 IP 模式仅含 IP 与地区维度）' : ''}。`;
  } else {
    const topLabels = negativeFactors
      .slice(0, 2)
      .map((f) => f.label)
      .join('、');
    summary = `${platformName} 综合环境分 ${finalScore}（${tierMeta.banLikelihoodLabel}），主要扣分项：${topLabels}${mode === 'lookup' ? '（指定 IP 模式未测本机浏览器维度）' : ''}。`;
  }

  return {
    platform,
    score: finalScore,
    riskIndex,
    tier: tierMeta.tier,
    tierLabel: tierMeta.label,
    banLikelihoodLabel: tierMeta.banLikelihoodLabel,
    summary,
    disclaimer: AI_RISK_DISCLAIMER,
    hardCapApplied,
    factors,
    checks,
    priorityActions,
    evaluatedIp,
    mode,
    isPartial,
  };
}
