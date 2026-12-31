/**
 * Chinese display copy, six-fact formatters, verdict templates, next-step guidance,
 * MRZ builder, and strictly redacted Markdown receipt for the Meta Muse workbench.
 */
import { formatDisplayIp } from '@/components/ui/theme-tokens';
import type { classifyDualIsp } from '@/lib/ai-page/view-model';
import {
  formatDiffHours,
  formatOffsetLabel,
  MUSE_OPEN_REGIONS_SNAPSHOT_DATE,
  MUSE_OPEN_REGIONS_SOURCE_NOTE,
  normalizeCountryCode,
} from '@/lib/muse/regions';
import type { MuseFaviconProbeResult } from '@/lib/muse/probe';
import {
  formatMuseRuleTitle,
  getMuseResolvedRuleTable,
  MUSE_GAUGE_TIERS,
  type MuseAction,
  type MuseAnchor,
  type MuseAssessment,
  type MuseCode,
  type MuseFact,
  type MuseGroup,
  type MuseLine,
  type MuseTier,
  type MuseTone,
} from '@/lib/muse/rules';
import { countryCodeToZh } from '@/lib/probes/utils';
import { summarizeLists } from '@/lib/tools/address';
import type { IpReport, ResidentialEvaluationResult } from '@/types/ipqc';
import {
  buildLookupScanState,
  countPblNotices,
  evaluateBlacklistTone,
  evaluateEnvIntegrityTone,
  formatCompactOrg,
  formatCountryLabel,
  formatDualIspLabel,
  formatGateReasonForReport,
  formatNeighborSummary,
  formatResidentialVerdictLabel,
  GATE_NAMES_ZH,
  isNeighborDataAvailable,
  maskCidr24,
  maskFreeText,
  redactTextStrictly,
  RESIDENTIAL_REASONS,
  sanitizeErrorMessage,
} from './tiktok-view';

export {
  buildLookupScanState,
  countPblNotices,
  evaluateBlacklistTone,
  evaluateEnvIntegrityTone,
  formatCompactOrg,
  formatCountryLabel,
  formatDualIspLabel,
  formatGateReasonForReport,
  formatMuseRuleTitle,
  formatNeighborSummary,
  formatResidentialVerdictLabel,
  GATE_NAMES_ZH,
  isNeighborDataAvailable,
  maskCidr24,
  maskFreeText,
  redactTextStrictly,
  RESIDENTIAL_REASONS,
  sanitizeErrorMessage,
};

function countryNameZh(code: string | null | undefined): string {
  const cc = normalizeCountryCode(code);
  if (!cc) return '未知';
  return countryCodeToZh(cc);
}

export function formatMuseTierLabels(
  tier: MuseTier | null,
  status: MuseAssessment['status'] | 'error',
): {
  orbLabel: string;
  fullLabel: string;
  range: string | null;
} {
  if (status === 'pending') {
    return { orbLabel: '核对中', fullLabel: '核对中', range: null };
  }
  if (status === 'error') {
    return { orbLabel: '未完成', fullLabel: '未完成', range: null };
  }
  if (status === 'partial' && tier === null) {
    return { orbLabel: '待补证', fullLabel: '待补证 · 未出总分', range: null };
  }
  if (tier === null) {
    return { orbLabel: '暂无分', fullLabel: '暂不评分', range: null };
  }
  const meta = MUSE_GAUGE_TIERS[tier];
  return {
    orbLabel: meta.zhShort,
    fullLabel: meta.zh,
    range: meta.range,
  };
}

export function formatMuseKickerSummary(
  assessment: MuseAssessment,
): { left: string; right: string } {
  const left = assessment.mode === 'lookup' ? 'Muse · 代理验货' : 'Muse · 本机排查';

  if (assessment.status === 'pending') {
    return { left, right: '核对中…' };
  }
  if (assessment.status === 'insufficient') {
    return {
      left,
      right:
        assessment.hard.length > 0
          ? `已确认 ${assessment.hard.length} 类冲突 · 其余待查`
          : '证据不足 · 待查',
    };
  }

  const parts: string[] = [];
  if (assessment.hard.length > 0) {
    parts.push(`${assessment.hard.length} 类硬伤`);
  }
  if (assessment.reviews.length > 0) {
    parts.push(`${assessment.reviews.length} 项复核`);
  }
  if (assessment.status === 'partial') {
    parts.push('部分核对');
  }
  if (parts.length === 0) {
    parts.push('已测项较一致');
  }
  return { left, right: parts.join(' · ') };
}

function shortConflictLabel(code: MuseCode): string {
  switch (code) {
    case 'regionUnsupported': return '非开放地区';
    case 'targetDiff': return '目标地区不符';
    case 'tor': return 'Tor 出口';
    case 'proxy': return '代理标记';
    case 'vpnExit': return 'VPN 出口';
    case 'sublet': return '外租托管';
    case 'pool': return '住宅代理池信号';
    case 'vpnHost': return 'VPN 承载机房';
    case 'tunnel': return 'WARP 隧道';
    case 'vps': return '公共 VPS 机房';
    case 'cloud': return '机房网段';
    case 'gateFail': return '住宅反证';
    case 'institution': return '非住宅专线/机构网';
    case 'mobile': return '移动网络';
    case 'drop': return 'DROP 名单命中';
    case 'multiAbuse': return '多源滥用命中';
    case 'abuse': return '滥用名单命中';
    case 'rtc': return 'WebRTC 跨界';
    case 'v6': return 'IPv6 跨区';
    case 'dnsAll': return 'DNS 跨区';
    case 'clockGap': return '时钟矛盾';
    case 'tzFar':
    case 'tzDiff': return '时区差异';
    case 'broadcast': return '广播 IP';
    case 'geoSplit': return '国家分歧';
    default: return '风险项';
  }
}

export interface MuseVerdictAndAction {
  verdict: string;
  primaryLabel: string;
  primaryAction: MuseAction;
  primaryAnchor: MuseAnchor | null;
  secondaryLabel?: string;
  secondaryAction?: MuseAction;
  secondaryAnchor?: MuseAnchor | null;
}

function zoneRefShortName(referenceZone: string | null, exitCc: string | null): string {
  if (referenceZone && referenceZone.includes('/')) {
    const city = referenceZone.split('/').pop()?.replace(/_/g, ' ') ?? '';
    if (city === 'Los Angeles') return '洛杉矶';
    if (city === 'New York') return '纽约';
    if (city === 'Tokyo') return '东京';
    if (city === 'London') return '伦敦';
    if (city === 'Singapore') return '新加坡';
    if (city === 'Berlin') return '柏林';
    if (city === 'Paris') return '巴黎';
    if (city === 'Seoul') return '首尔';
    if (city === 'Taipei') return '台北';
    if (city === 'Hong Kong') return '香港';
    if (city === 'Dubai') return '迪拜';
    if (city === 'Amsterdam') return '阿姆斯特丹';
    return city;
  }
  return countryNameZh(exitCc);
}

export function formatMuseVerdictAndPrimaryAction(
  assessment: MuseAssessment,
  report: Readonly<IpReport>,
  rdapSupported: boolean,
  maskIp: boolean,
  registryNeedsRdap = rdapSupported,
): MuseVerdictAndAction {
  const canQueryRdap = rdapSupported && registryNeedsRdap;
  const safeProvider = report.flags.cloudProvider
    ? maskFreeText(report.flags.cloudProvider, maskIp)
    : '';
  const hasCode = (c: MuseCode) =>
    assessment.lines.some(
      (l) => l.code === c && (l.disposition === 'counted' || l.disposition === 'note' || l.disposition === 'exempt'),
    );
  const hasCounted = (c: MuseCode) =>
    assessment.lines.some((l) => l.code === c && l.disposition === 'counted');
  const lineOf = (c: MuseCode) => assessment.lines.find((l) => l.code === c);

  const isLookup = assessment.mode === 'lookup';
  const makeLookup = (verdict: string, useRdap = false): MuseVerdictAndAction =>
    useRdap && canQueryRdap
      ? {
          verdict,
          primaryLabel: '补查 RDAP',
          primaryAction: 'rdap',
          primaryAnchor: 'ms-access',
          secondaryLabel: '复制脱敏验收单',
          secondaryAction: 'copy',
          secondaryAnchor: null,
        }
      : {
          verdict,
          primaryLabel: '复制脱敏验收单',
          primaryAction: 'copy',
          primaryAnchor: null,
          secondaryLabel: '查看四关',
          secondaryAction: 'access',
          secondaryAnchor: 'ms-access',
        };

  if (assessment.status === 'pending') {
    return {
      verdict: '正在完成本机与浏览器核对，请稍候…',
      primaryLabel: '',
      primaryAction: 'access',
      primaryAnchor: null,
    };
  }

  if (assessment.status === 'insufficient') {
    if (assessment.cause === 'infrastructure') {
      return {
        verdict: '这是公共 DNS 或 CDN 共享基础设施，不按个人住宅线路评分。',
        primaryLabel: isLookup ? '复制脱敏验收单' : '查看网络角色',
        primaryAction: isLookup ? 'copy' : 'access',
        primaryAnchor: isLookup ? null : 'ms-access',
      };
    }
    const known = assessment.hard[0] ? shortConflictLabel(assessment.hard[0]) : null;
    return {
      verdict: known
        ? `证据不足，暂不评分。已确认：${known}。`
        : '证据不足，暂不评分。缺少足够的独立网络或信誉来源。',
      primaryLabel: '重新核验',
      primaryAction: 'retest',
      primaryAnchor: null,
      ...(isLookup
        ? {
            secondaryLabel: '复制已知事实',
            secondaryAction: 'copy' as const,
            secondaryAnchor: null,
          }
        : {}),
    };
  }

  if (assessment.canStop) {
    return {
      verdict: '已测网络与本机环境未见明显异常，出口位于开放地区快照内；可暂不更换 IP。',
      primaryLabel: '按卡点症状排查',
      primaryAction: 'other',
      primaryAnchor: null,
    };
  }

  // Non-open region takes top visual explanation priority.
  if (assessment.hard.includes('regionUnsupported')) {
    const exitName = countryNameZh(assessment.country.exit);
    const verdict =
      assessment.hard.length >= 2
        ? `出口（${exitName}）不在 ${MUSE_OPEN_REGIONS_SNAPSHOT_DATE} 开放地区快照内，且同时存在${shortConflictLabel(assessment.hard.find((c) => c !== 'regionUnsupported')!)}。`
        : `出口（${exitName}）不在 ${MUSE_OPEN_REGIONS_SNAPSHOT_DATE} 开放地区快照内，实际资格以 Meta 官方为准。`;
    return isLookup
      ? makeLookup(verdict)
      : {
          verdict,
          primaryLabel: '查看地区快照',
          primaryAction: 'region',
          primaryAnchor: 'ms-region',
        };
  }

  if (assessment.hard.length >= 2) {
    const first = shortConflictLabel(assessment.hard[0]);
    const second = shortConflictLabel(assessment.hard[1]);
    const verdict = `已发现 ${assessment.hard.length} 类冲突，先核对${first}，再查${second}。`;
    if (isLookup) return makeLookup(verdict);
    return {
      verdict,
      primaryLabel: `核对${first}`,
      primaryAction: assessment.steps[0]?.action ?? 'access',
      primaryAnchor: assessment.steps[0]?.anchor ?? 'ms-access',
    };
  }

  if (assessment.hard.includes('sublet')) {
    const verdict = '网段有外租托管证据，和双 ISP 住宅描述冲突。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '核对四关证据', primaryAction: 'access', primaryAnchor: 'ms-access' };
  }

  if (assessment.hard.includes('vpnExit')) {
    const verdict = '检出已核实 VPN 出口，注册与使用阶段较易触发地区或风控复核。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '查看证据来源', primaryAction: 'lists', primaryAnchor: 'ms-lists' };
  }

  if (assessment.hard.includes('pool')) {
    const verdict = '检出住宅代理池信号，请核对线路交付类型。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '查看证据来源', primaryAction: 'lists', primaryAnchor: 'ms-lists' };
  }

  if (assessment.hard.includes('vpnHost')) {
    const verdict = '该机房网段承载 VPN 服务，未核实此地址是 VPN 出口。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '查看承载依据', primaryAction: 'access', primaryAnchor: 'ms-access' };
  }

  if (assessment.hard.includes('vps')) {
    const verdict = '这是公共 VPS 机房段，现有证据不支持住宅宽带描述；在 Muse 场景易卡注册或功能受限。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '核对线路类型', primaryAction: 'access', primaryAnchor: 'ms-access' };
  }

  if (assessment.hard.includes('cloud')) {
    const verdict = `这是 ${safeProvider || '云厂商'}机房段，虽可能未命中黑名单，但非住宅宽带。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '核对线路类型', primaryAction: 'access', primaryAnchor: 'ms-access' };
  }

  if (
    assessment.hard.includes('drop') ||
    assessment.hard.includes('multiAbuse') ||
    assessment.hard.includes('abuse')
  ) {
    const rep = lineOf('multiAbuse') ?? lineOf('abuse') ?? lineOf('drop');
    const n = rep?.observation.n ?? 1;
    const verdict = `${n} 个来源记录了滥用信号，先核对名单和时间。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '查看名单记录', primaryAction: 'lists', primaryAnchor: 'ms-lists' };
  }

  if (
    assessment.hard.includes('tor') ||
    assessment.hard.includes('proxy') ||
    assessment.hard.includes('tunnel')
  ) {
    const label = shortConflictLabel(assessment.hard[0]);
    const verdict = `检出${label}，请核对是否符合当前用途。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '查看来源', primaryAction: 'lists', primaryAnchor: 'ms-lists' };
  }

  if (assessment.hard.includes('targetDiff')) {
    const exit = countryNameZh(assessment.country.exit);
    const target = countryNameZh(assessment.country.target);
    const verdict = `当前出口在${exit}，与所选对照地区${target}不同。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '切换对照地区', primaryAction: 'selectRegion', primaryAnchor: 'ms-region' };
  }

  if (assessment.hard.includes('rtc') || assessment.hard.includes('v6')) {
    const first = shortConflictLabel(assessment.hard[0]);
    return {
      verdict: `检出${first}，国际通道与网页主出口不一致。`,
      primaryLabel: '核对跨界出口',
      primaryAction: assessment.hard[0] === 'rtc' ? 'rtc' : 'v6',
      primaryAnchor: 'ms-route',
    };
  }

  if (assessment.hard.includes('gateFail') || assessment.hard.includes('institution')) {
    const verdict = '现有网络归属记录不支持固定住宅宽带描述。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: '核对四关证据', primaryAction: 'access', primaryAnchor: 'ms-access' };
  }

  const topStep = assessment.steps[0];
  const topCause = topStep?.cause ?? null;

  if (topCause === 'dnsAll' || topCause === 'dnsMixed' || topCause === 'dnsOther') {
    return {
      verdict: `检测到${formatMuseRuleTitle(topCause)}，请核对递归解析器路径。`,
      primaryLabel: '复核 DNS',
      primaryAction: topStep.action,
      primaryAnchor: topStep.anchor ?? 'ms-route',
    };
  }

  if (assessment.mode === 'self' && topCause === 'targetDiff' && hasCounted('targetDiff')) {
    const exit = countryNameZh(assessment.country.exit);
    const target = countryNameZh(assessment.country.target);
    return {
      verdict: `当前出口在${exit}，与所选对照地区${target}不同。`,
      primaryLabel: '切换对照地区',
      primaryAction: 'selectRegion',
      primaryAnchor: 'ms-region',
    };
  }

  if (topCause === 'geoSplit') {
    return {
      verdict: '多地理库国家判定存在分歧，请先核对登记国与各定位库差异。',
      primaryLabel: '查看地区分歧',
      primaryAction: 'origin',
      primaryAnchor: 'ms-origin',
    };
  }

  if (topCause === 'clockGap') {
    return {
      verdict: 'Date 与 Intl 时钟不一致，先核对设备时间设置。',
      primaryLabel: '查看时钟依据',
      primaryAction: 'clock',
      primaryAnchor: 'ms-locale-panel',
    };
  }

  if (
    assessment.mode === 'self' &&
    (topCause === 'tzFar' || topCause === 'tzDiff') &&
    (hasCounted('tzFar') || hasCounted('tzDiff'))
  ) {
    const tzLine = lineOf(topCause);
    const gap =
      tzLine?.observation.minutes !== undefined
        ? formatDiffHours(tzLine.observation.minutes, false)
        : '';
    const refCountry =
      assessment.selection.kind === 'manual'
        ? assessment.country.target
        : assessment.country.exit;
    const ref = zoneRefShortName(assessment.zone.referenceZone, refCountry);
    return {
      verdict: `本机与${ref}相差 ${gap}，可核对系统时区或切换对照地区。`,
      primaryLabel: '查看时区依据',
      primaryAction: 'zone',
      primaryAnchor: 'ms-region',
    };
  }

  if (
    topCause === 'driver' ||
    topCause === 'iframe' ||
    topCause === 'headless' ||
    topCause === 'platform'
  ) {
    return {
      verdict: `检测到${formatMuseRuleTitle(topCause)}，先核对浏览器环境再考虑换 IP。`,
      primaryLabel: '查看浏览器详情',
      primaryAction: 'integrity',
      primaryAnchor: 'ms-locale-panel',
    };
  }

  const accUnknown = lineOf('accessUnknown');
  const hasCountedReview = assessment.lines.some(
    (l) => l.severity === 'review' && l.disposition === 'counted',
  );
  if (accUnknown && (topCause === 'accessUnknown' || !hasCountedReview)) {
    const pass = accUnknown.observation.pass ?? 0;
    const verdict = `已有 ${pass} 关支持住宅，仍缺登记或反解证据。`;
    return isLookup
      ? makeLookup(verdict, canQueryRdap)
      : {
          verdict,
          primaryLabel: canQueryRdap ? '补查 RDAP' : '查看四关',
          primaryAction: canQueryRdap ? 'rdap' : 'access',
          primaryAnchor: 'ms-access',
        };
  }

  if (assessment.status === 'partial') {
    const knownText =
      assessment.reviews.length > 0
        ? `${assessment.reviews.length} 项待复核`
        : '暂无明显冲突';
    const verdict = `部分来源未取得结果，已查部分${knownText}。`;
    return isLookup
      ? makeLookup(verdict)
      : {
          verdict,
          primaryLabel: '重新核验缺项',
          primaryAction: 'retest',
          primaryAnchor: null,
        };
  }

  if (isLookup && hasCode('accessOk') && assessment.country.exitInOpenSnapshot === true) {
    return makeLookup('出口位于开放地区快照内且四关支持住宅；独享与账号历史需另向供应商核对。');
  }

  return {
    verdict: '存在待复核差异，请先核对下方证据后再决定是否调整。',
    primaryLabel: isLookup ? '复制脱敏验收单' : '查看详情',
    primaryAction: isLookup ? 'copy' : (topStep?.action ?? 'access'),
    primaryAnchor: isLookup ? null : (topStep?.anchor ?? 'ms-access'),
  };
}

export function formatMuseFaviconProbe(
  probe: MuseFaviconProbeResult | null | undefined,
): { text: string; shortText: string; tone: MuseTone } {
  if (!probe || probe.status === 'idle' || probe.status === 'probing') {
    return {
      text: probe?.status === 'probing' ? 'muse.ai/favicon.ico 探测中…' : '本次未测',
      shortText: probe?.status === 'probing' ? 'muse.ai 探测中…' : 'muse.ai 未测',
      tone: 'neutral',
    };
  }
  if (probe.status === 'reachable' && probe.firstMs !== null) {
    const first = Math.round(probe.firstMs);
    const warm = probe.warmMs !== null ? Math.round(probe.warmMs) : null;
    const tone: MuseTone = first > 2000 ? 'warn' : 'ok';
    return {
      text:
        warm !== null
          ? `冷 ${first}ms / 复用 ${warm}ms（仅测静态资源）`
          : `首请求 ${first}ms（仅测静态资源）`,
      shortText: warm !== null ? `muse.ai 冷 ${first}ms / 复用 ${warm}ms` : `muse.ai ${first}ms`,
      tone,
    };
  }
  if (probe.status === 'timeout') {
    return {
      text: '超时（仅测静态资源，不判地区放行）',
      shortText: 'muse.ai 超时',
      tone: 'warn',
    };
  }
  return {
    text:
      probe.httpStatus !== null
        ? `HTTP ${probe.httpStatus}（仅测静态资源）`
        : '受阻或请求失败（仅测静态资源）',
    shortText: 'muse.ai 受阻',
    tone: 'warn',
  };
}

export interface MuseFormattedFact {
  key: MuseFact['key'];
  label: string;
  value: string;
  tone: MuseTone;
  anchor: MuseAnchor;
  ariaLabel: string;
}

export function formatMuseSixFacts(
  assessment: MuseAssessment,
  report: Readonly<IpReport>,
  residential: ResidentialEvaluationResult,
  dual: ReturnType<typeof classifyDualIsp>,
  lists: ReturnType<typeof summarizeLists>,
  pblCount: number,
  museProbe: MuseFaviconProbeResult | null,
  maskIp: boolean,
): MuseFormattedFact[] {
  const hasCode = (c: MuseCode) => assessment.lines.some((l) => l.code === c);
  const lineOf = (c: MuseCode) => assessment.lines.find((l) => l.code === c);
  const gatesArr = Object.values(residential.gates);
  const passCount = gatesArr.filter((g) => g.status === 'pass').length;
  const failCount = gatesArr.filter((g) => g.status === 'fail').length;
  const unknownCount = gatesArr.filter((g) => g.status === 'unknown').length;

  const formatResidence = (): { label: string; value: string } => {
    const label = assessment.mode === 'lookup' ? '住宅四关' : '线路与住宅';
    if (hasCode('tor')) return { label, value: 'Tor 出口' };
    if (hasCode('proxy')) return { label, value: '代理标记' };
    if (hasCode('pool')) return { label, value: '住宅代理池信号' };
    if (hasCode('vpnExit')) return { label, value: '已核实 VPN 出口' };
    if (hasCode('sublet')) return { label, value: '外租托管反证' };
    if (hasCode('vpnHost')) return { label, value: 'VPN 承载机房' };
    if (hasCode('vps')) return { label, value: '公共 VPS' };
    if (hasCode('cloud')) return { label, value: '机房 · 非住宅' };
    if (hasCode('tunnel')) return { label, value: 'WARP 隧道' };
    if (hasCode('relay')) return { label, value: '隐私中继' };
    if (assessment.mode === 'lookup') {
      if (failCount > 0) return { label, value: `${failCount} 项反证` };
      if (passCount === 4) return { label, value: '4/4 支持' };
      return { label, value: `${passCount} 过 ${unknownCount} 未知` };
    }
    if (hasCode('mobile')) return { label, value: '移动网络' };
    if (hasCode('institution')) return { label, value: '机构 / 专线' };
    if (hasCode('accessOk')) return { label, value: '住宅 4/4' };
    return { label, value: '待补查' };
  };

  const formatDual = (): { label: string; value: string } => {
    const label = '双 ISP';
    if (dual === 'pseudo') return { label, value: '外租托管' };
    if (dual === 'verified') return { label, value: '已核实' };
    return { label, value: '未证实' };
  };

  const formatRegion = (): { label: string; value: string } => {
    const label = assessment.mode === 'lookup' ? '开放地区快照' : '地区与时区';
    const exit = assessment.country.exit ?? '??';
    if (assessment.country.comparison === 'uncertain' || assessment.country.exitInOpenSnapshot === null) {
      return {
        label,
        value:
          report.geo.discrepancyLevel === 'country'
            ? '多库分歧 · 待核'
            : '定位待核实',
      };
    }
    const base =
      assessment.country.exitInOpenSnapshot === false
        ? `${exit} · 非开放快照`
        : assessment.country.comparison === 'target_diff'
          ? `${exit} ≠ ${assessment.country.target}`
          : assessment.country.comparison === 'target_same'
            ? `${exit} = ${assessment.country.target} · 开放`
            : `${exit} · 开放快照`;
    if (assessment.mode === 'lookup') {
      return { label, value: base };
    }
    const d = assessment.zone.deltaMinutes;
    if (d === null) return { label, value: base };
    const clockPending = assessment.lines.some(
      (l) => l.code === 'clockGap' && l.disposition === 'counted',
    );
    const pendingTag = clockPending ? '（待核）' : '';
    if (d === 0) return { label, value: `${base} · 偏移一致${pendingTag}` };
    return { label, value: `${base} · 差 ${formatDiffHours(d, false)}${pendingTag}` };
  };

  const formatOrigin = (): { label: string; value: string } => {
    const label = '原生与多库';
    const reg = normalizeCountryCode(report.nativeCheck.registeredCountry);
    const loc = normalizeCountryCode(report.nativeCheck.locatedCountry);
    if (hasCode('geoSplit')) return { label, value: '国家分歧' };
    if (hasCode('broadcast') && reg && loc) return { label, value: `${reg}→${loc} · 广播` };
    if (hasCode('native') && reg && loc) return { label, value: `${reg}→${loc} · 同国` };
    if (hasCode('city')) return { label, value: `${report.geo.sourceCount} 库 · 城市差` };
    return { label, value: '待核实' };
  };

  const formatLists = (): { label: string; value: string } => {
    const label = assessment.mode === 'lookup' ? '代理与滥用' : '名单与邻居';
    if (hasCode('drop')) return { label, value: '命中 DROP' };
    if (hasCode('multiAbuse')) {
      const n = lineOf('multiAbuse')?.observation.n ?? 2;
      return { label, value: `${n} 源滥用命中` };
    }
    if (hasCode('abuse')) return { label, value: '1 源滥用命中' };
    if (hasCode('weakList')) return { label, value: '弱滥用提示' };
    if (hasCode('heavy')) {
      const n = lineOf('heavy')?.observation.n ?? report.neighbor.flaggedCount;
      return { label, value: `同段 ${n} 个标记` };
    }
    if (lists.answered === 0 && lists.offlineClean === 0 && lists.offlineHits === 0) {
      return { label, value: '未返回' };
    }
    if (pblCount > 0) return { label, value: '无滥用 · PBL+0' };
    if (lists.policyNoticeCount > 0) return { label, value: '无滥用 · 策略+0' };
    return { label, value: `已查 ${lists.answered} 路无滥用` };
  };

  const formatNeighbors = (): { label: string; value: string } => {
    const label = '/24 邻居';
    if (report.version === 6) return { label, value: 'IPv6 不适用' };
    if (!isNeighborDataAvailable(report)) return { label, value: '暂无数据' };
    const n = report.neighbor.flaggedCount;
    return { label, value: n === 0 ? '同 /24 无标记' : `同 /24 有 ${n} 个标记` };
  };

  const formatRoute = (): { label: string; value: string } => {
    const label = '防泄露核查';
    if (hasCode('rtc')) return { label, value: 'WebRTC 多出口' };
    if (hasCode('v6')) return { label, value: 'IPv6 跨区' };
    if (hasCode('dnsAll')) return { label, value: 'DNS 跨区' };
    if (hasCode('dnsOther')) return { label, value: 'DNS 异常' };
    if (hasCode('dnsMixed')) return { label, value: 'DNS 混合' };
    const unprovenLine = lineOf('unproven');
    if (unprovenLine?.observation.familyMismatch === 1) return { label, value: '协议族不同 · 待核' };
    if (hasCode('splitOk')) return { label, value: '正常分流' };
    if (assessment.missing.some((m) => m === 'webrtc' || m === 'dns' || m === 'ipv6')) {
      return { label, value: '部分未测' };
    }
    return { label, value: '未见跨界' };
  };

  const formatIntegrity = (): { label: string; value: string } => {
    const label = '环境与指纹';
    const clk = lineOf('clockGap');
    if (clk) {
      const m = clk.observation.minutes;
      return { label, value: m !== undefined ? `时钟差 ${m}m` : '时钟异常' };
    }
    if (hasCode('driver')) return { label, value: '自动化标记' };
    if (hasCode('iframe')) return { label, value: '原型差异' };
    if (hasCode('headless')) return { label, value: '无头痕迹' };
    if (hasCode('platform')) return { label, value: '平台不一致' };
    if (assessment.missing.includes('browser') || assessment.missing.includes('clock')) {
      return { label, value: '待核实' };
    }
    return { label, value: '未见矛盾' };
  };

  const formatReach = (): { label: string; value: string } => {
    const label = 'muse.ai 连通';
    const p = formatMuseFaviconProbe(museProbe);
    return {
      label,
      value: p.shortText.replace(/^muse\.ai\s*/, '') || '待测',
    };
  };

  const builders: Record<MuseFact['key'], () => { label: string; value: string }> = {
    residence: formatResidence,
    dual: formatDual,
    region: formatRegion,
    origin: formatOrigin,
    lists: formatLists,
    neighbors: formatNeighbors,
    route: formatRoute,
    integrity: formatIntegrity,
    reach: formatReach,
  };

  return assessment.facts.map((fact) => {
    const { label, value } = builders[fact.key]();
    const safeValue = maskFreeText(value, maskIp);
    return {
      key: fact.key,
      label,
      value: safeValue,
      tone: fact.tone,
      anchor: fact.anchor,
      ariaLabel: `${label}：${safeValue}，点击查看依据`,
    };
  });
}

export interface MuseNextStepItem {
  key: string;
  text: string;
  ctaLabel: string;
  action: MuseAction;
  anchor: MuseAnchor | null;
  href?: string;
}

export function formatMuseNextSteps(
  assessment: MuseAssessment,
  rdapSupported: boolean,
  registryNeedsRdap = rdapSupported,
): MuseNextStepItem[] {
  const canQueryRdap = rdapSupported && registryNeedsRdap;
  const items: MuseNextStepItem[] = [];

  for (const step of assessment.steps) {
    const key = `${step.action}:${step.cause ?? 'none'}`;
    switch (step.cause) {
      case 'regionUnsupported':
        items.push({
          key,
          text: `当前出口不在 ${MUSE_OPEN_REGIONS_SNAPSHOT_DATE} 公开开放地区快照内，未开放地区换同国 IP 仍无法通过地区资格。`,
          ctaLabel: '查看地区快照',
          action: 'region',
          anchor: 'ms-region',
        });
        break;
      case 'targetDiff':
        items.push({
          key,
          text: `出口国（${countryNameZh(assessment.country.exit)}）与所选对照地区（${countryNameZh(assessment.country.target)}）不一致。`,
          ctaLabel: '切换对照',
          action: 'selectRegion',
          anchor: 'ms-region',
        });
        break;
      case 'sublet':
        items.push({
          key,
          text: '存在运营商子段外租托管反证，可核对四关证据并导出脱敏单留存退换凭证。',
          ctaLabel: '查看四关',
          action: 'access',
          anchor: 'ms-access',
        });
        break;
      case 'cloud':
      case 'vps':
      case 'vpnHost':
      case 'vpnExit':
      case 'proxy':
      case 'pool':
      case 'tor':
      case 'tunnel':
        items.push({
          key,
          text: `检出${formatMuseRuleTitle(step.cause)}，核对是否符合预期使用场景。`,
          ctaLabel: '核对证据',
          action: step.action,
          anchor: step.anchor,
        });
        break;
      case 'drop':
      case 'multiAbuse':
      case 'abuse':
      case 'weakList':
        items.push({
          key,
          text: '存在公开滥用名单记录，先区分策略提示（Spamhaus PBL +0）与真实恶意命中。',
          ctaLabel: '看名单详情',
          action: 'lists',
          anchor: 'ms-lists',
        });
        break;
      case 'geoSplit':
        items.push({
          key,
          text: '多地理库对出口国判断存在分歧，宜对照 RIR 登记国进一步复核。',
          ctaLabel: '查原生核验',
          action: 'origin',
          anchor: 'ms-origin',
        });
        break;
      case 'rtc':
      case 'v6':
      case 'dnsAll':
      case 'dnsOther':
      case 'dnsMixed':
        items.push({
          key,
          text: `发现${formatMuseRuleTitle(step.cause)}，建议核对分流出口与递归解析器路径。`,
          ctaLabel: '看分流细节',
          action: step.action,
          anchor: 'ms-route',
        });
        break;
      case 'clockGap':
        items.push({
          key,
          text: 'Date 与 Intl 时钟偏差超过 15 分钟，先检查设备时间设置。',
          ctaLabel: '看时钟明细',
          action: 'clock',
          anchor: 'ms-locale-panel',
        });
        break;
      case 'tzDiff':
      case 'tzFar':
        items.push({
          key,
          text: '本机时区与对照地区存在偏移差，可结合自身使用场景复核。',
          ctaLabel: '看时区依据',
          action: 'zone',
          anchor: 'ms-region',
        });
        break;
      case 'driver':
      case 'iframe':
      case 'headless':
      case 'platform':
        items.push({
          key,
          text: `发现${formatMuseRuleTitle(step.cause)}，建议先排查浏览器扩展与环境设置。`,
          ctaLabel: '看环境详情',
          action: 'integrity',
          anchor: 'ms-locale-panel',
        });
        break;
      case 'accessUnknown':
        items.push({
          key,
          text: canQueryRdap
            ? 'RDAP 登记内容尚未取得，可由浏览器直连注册局补查确认网段用途。'
            : '四关住宅证据仍不完整，请结合已知项与供应商资料核对。',
          ctaLabel: canQueryRdap ? '补查 RDAP' : '查看四关',
          action: canQueryRdap ? 'rdap' : 'access',
          anchor: 'ms-access',
        });
        break;
      case 'listsUnknown':
        items.push({
          key,
          text: '实时 DNSBL 与离线名单均未返回，请稍后重测。',
          ctaLabel: '重新核验',
          action: 'retest',
          anchor: null,
        });
        break;
      case 'museTimeout':
      case 'museSlow':
        items.push({
          key,
          text: 'muse.ai/favicon.ico 静态资源响应偏慢或超时（不代表地区放行结果）。',
          ctaLabel: '看连通详情',
          action: 'reach',
          anchor: 'ms-reach',
        });
        break;
      default:
        break;
    }
  }

  return items;
}

export function formatMuseMrz(
  assessment: MuseAssessment,
  report: Readonly<IpReport>,
  maskIp: boolean,
  atMs: number,
): string {
  const modeTag = assessment.mode === 'lookup' ? 'BUY' : 'SELF';
  const cc = normalizeCountryCode(assessment.country.exit) ?? 'XX';
  const regionTag =
    assessment.country.exitInOpenSnapshot === true
      ? 'OPEN'
      : assessment.country.exitInOpenSnapshot === false
        ? 'NOPE'
        : 'PEND';
  const scoreStr = assessment.score !== null ? String(assessment.score).padStart(3, '0') : '---';
  const asn = report.asn.asn ? `AS${report.asn.asn}` : 'AS0';
  const maskedIp = maskFreeText(formatDisplayIp(report.ip, maskIp), maskIp).replace(/[^\x20-\x7e]/g, '');
  const datePart = atMs > 0 ? new Date(atMs).toISOString().slice(0, 10).replace(/-/g, '') : '00000000';
  return `IPQC<<MUSE<<${modeTag}<<${cc}<<${regionTag}<<${scoreStr}<<${asn}<<${datePart}<<${maskedIp}`;
}

export function formatMuseZoneSummaryLine(assessment: MuseAssessment): string | null {
  if (assessment.mode !== 'self') return null;
  const z = assessment.zone;
  if (z.basis === 'unknown' || !z.referenceZone) return '基准时区暂不可用';
  const refOff = z.referenceOffset !== null ? formatOffsetLabel(z.referenceOffset) : '';
  const brOff = z.browserOffset !== null ? formatOffsetLabel(z.browserOffset) : '';
  const gap = z.deltaMinutes !== null ? `相差 ${formatDiffHours(z.deltaMinutes, false)}` : '时差待测';
  const basisLabel = z.basis === 'exitZone' ? '出口时区' : '目标区代表时区';
  return `${basisLabel} ${z.referenceZone}${refOff ? ` (${refOff})` : ''} · 本机 ${brOff || '未知'} · ${gap}`;
}

export function formatMuseLineDetail(line: MuseLine): string {
  const obs = line.observation;
  switch (line.code) {
    case 'regionUnsupported':
      return `${MUSE_OPEN_REGIONS_SOURCE_NOTE}。`;
    case 'regionOpen':
      return `在 ${MUSE_OPEN_REGIONS_SNAPSHOT_DATE} 公开开放地区快照内，实际仍以官方为准。`;
    case 'tzDiff':
    case 'tzFar': {
      const gap = obs.minutes !== undefined ? `相差 ${formatDiffHours(obs.minutes, false)}` : '';
      if (line.disposition === 'merged' && line.mergedInto) {
        return `${gap ? `${gap}，` : ''}已合并入「${formatMuseRuleTitle(line.mergedInto)}」避免重复扣分`;
      }
      if (line.suspendReason === 'clock') return `${gap ? `${gap}，` : ''}时钟存在矛盾，暂不计分`;
      if (line.suspendReason === 'geo_split') return `${gap ? `${gap}，` : ''}多库国家分歧，暂不计分`;
      if (line.suspendReason === 'location_uncertain') return `${gap ? `${gap}，` : ''}定位未确认，暂不计分`;
      return gap;
    }
    case 'museReachable':
    case 'museSlow':
      if (obs.ms !== undefined) {
        return obs.warmMs !== undefined
          ? `冷连接 ${obs.ms}ms / 复用连接 ${obs.warmMs}ms（仅测静态资源，不判地区放行）`
          : `首请求 ${obs.ms}ms（仅测静态资源，不判地区放行）`;
      }
      return '仅测静态资源可达性，不代表地区放行结果。';
    case 'museTimeout':
      return '仅测 favicon.ico 静态资源，超时不代表地区未开放或账号受限。';
    case 'heavy':
    case 'elevated':
    case 'low':
      return obs.n !== undefined
        ? `同 /24 标记 ${obs.n} 个（高置信 ${obs.hi ?? 0}）`
        : '';
    case 'asnContext':
      return obs.n !== undefined ? `ASN 机器人流量占比约 ${obs.n}%（仅背景参考）` : '';
    case 'pbl':
      return '动态宽带邮件策略名单，+0 扣分。';
    default:
      if (line.disposition === 'merged' && line.mergedInto) {
        return `已合并入「${formatMuseRuleTitle(line.mergedInto)}」`;
      }
      return '';
  }
}

export interface MuseRuleDocRow {
  code: string;
  group: string;
  rule: string;
  impact: string;
}

const GROUP_LABELS: Record<MuseGroup, string> = {
  region: '开放地区',
  access: '线路住宅',
  reputation: '黑名单',
  origin: '原生归属',
  neighbors: '同段背景',
  routing: '防泄露',
  clock: '时钟自洽',
  locale: '时区语言',
  integrity: '浏览器',
  reach: '静态连通',
};

export function getMuseApplicableRuleDocs(mode: 'self' | 'lookup'): MuseRuleDocRow[] {
  return getMuseResolvedRuleTable(mode).map((rule) => ({
    code: rule.code,
    group: GROUP_LABELS[rule.group],
    rule: formatMuseRuleTitle(rule.code),
    impact:
      rule.delta === 0 && rule.cap === null
        ? '+0'
        : `${rule.delta}${rule.cap !== null ? ` / ≤${rule.cap}` : ''}`,
  }));
}

export function buildMuseRedactedMarkdownReceipt({
  report,
  isLookup,
  targetRegion,
  residentialResult,
  dualIsp,
  assessment,
  museProbe,
  exportedAt,
  rdapSource,
  rdapCheckedAt,
}: {
  report: IpReport;
  isLookup: boolean;
  targetRegion: string;
  residentialResult: ResidentialEvaluationResult;
  dualIsp: ReturnType<typeof classifyDualIsp>;
  assessment?: MuseAssessment | null;
  museProbe?: MuseFaviconProbeResult | null;
  exportedAt?: string;
  rdapSource?: string | null;
  rdapCheckedAt?: string | null;
}): string {
  const maskedIp = formatDisplayIp(report.ip, true);
  const cleanOrg = report.asn.org ? redactTextStrictly(report.asn.org) : '';
  const asnText =
    [report.asn.asn ? `AS${report.asn.asn}` : null, cleanOrg].filter(Boolean).join(' ') || '未知 ASN';

  const scoreVal = report.score.insufficientEvidence ? null : report.score.value;
  const riskVal = scoreVal !== null ? 100 - scoreVal : null;
  const purityLine =
    scoreVal !== null
      ? `${scoreVal}/100（${report.score.label}）· 换算风险分 ${riskVal}/100`
      : '证据不足（暂不强行打分）';

  const fitLine = (() => {
    if (!assessment) return null;
    const hardNote =
      assessment.status === 'insufficient' || assessment.status === 'pending'
        ? ''
        : `，硬伤 ${assessment.hard.length} 类`;
    if (assessment.score === null) {
      return `暂不评分（证据不足或部分核对${hardNote}）`;
    }
    const capText = assessment.appliedCap !== null ? `，生效上限 ${assessment.appliedCap}` : '';
    return `${assessment.score}/100（小计 ${assessment.subtotal ?? '—'}${capText}${hardNote}，独立计算）`;
  })();

  const openSnapshotLine = (() => {
    if (!assessment) return '待核对';
    const exit = assessment.country.exit ?? '未知';
    if (assessment.country.exitInOpenSnapshot === true) {
      return `${exit} 在 ${MUSE_OPEN_REGIONS_SNAPSHOT_DATE} 公开开放地区快照内（以官方为准）`;
    }
    if (assessment.country.exitInOpenSnapshot === false) {
      return `${exit} 不在 ${MUSE_OPEN_REGIONS_SNAPSHOT_DATE} 公开开放地区快照内`;
    }
    return `${exit}（多库分歧或定位待确认）`;
  })();

  const resLabel = formatResidentialVerdictLabel(residentialResult, false).label;
  const dualLabel = formatDualIspLabel(dualIsp, false).label;
  const gateSummary = Object.values(residentialResult.gates)
    .map((gate, i) => `${GATE_NAMES_ZH[i]}: ${formatGateReasonForReport(gate, report, false)}`)
    .join(' | ');

  const lists = summarizeLists(report, false);
  const pblCount = countPblNotices(report, lists);
  const cleanDnsbl = lists.zones.filter((z) => z.status === 'clean').length;
  const dnsblLine = `${lists.abuseListed} 命中 · ${cleanDnsbl} 未命中 · ${lists.failed} 拒查/超时 · 策略提示 ${lists.policyNoticeCount}（+0${pblCount > 0 ? `，含 Spamhaus PBL ${pblCount}` : ''}）· 离线命中 ${lists.offlineHits} / 不可用 ${lists.offlineUnavailable}`;

  const geoAgreeLine = (() => {
    const dbCount = report.geo.sourceCount ?? 0;
    const level =
      report.geo.discrepancyLevel === 'country'
        ? '国家分歧'
        : report.geo.discrepancyLevel === 'city'
          ? '城市差异'
          : dbCount >= 2
            ? '一致'
            : '单源 / 有限';
    return `${dbCount} 库（${level}）`;
  })();

  const rdapLine = (() => {
    const status = rdapCheckedAt ? 'ok' : (report.registry?.status ?? 'unavailable');
    const src =
      rdapSource ??
      (report.registry?.registry && report.registry.registry !== 'unknown'
        ? report.registry.registry.toUpperCase()
        : null);
    const statusLabel = status === 'ok' ? '已取得' : status === 'unsupported' ? '不支持' : '未取得';
    const timePart = rdapCheckedAt ? ` @ ${new Date(rdapCheckedAt).toISOString()}` : '';
    return `${statusLabel}${src ? ` (${src})` : ''}${timePart}`;
  })();

  const regCountry = report.nativeCheck.registeredCountry ?? '未知';
  const locCountry = report.nativeCheck.locatedCountry ?? '未知';
  const nativeText =
    report.nativeCheck.status === 'native'
      ? `疑似原生（登记 ${regCountry} / 定位 ${locCountry}）`
      : report.nativeCheck.status === 'broadcast'
        ? `广播 IP（登记 ${regCountry} → 定位 ${locCountry}）`
        : '无法判定';

  const neighborText = formatNeighborSummary(report, false);
  const ts = new Date(report.queriedAt).toISOString();
  const expTs = exportedAt ? new Date(exportedAt).toISOString() : ts;
  const freshness = report.dataFreshness.degraded
    ? '部分来源缺失'
    : report.cacheStatus === 'hit'
      ? '含缓存'
      : '实时查询';
  const modeLabel = isLookup ? '指定 IP · 代理验货' : '本机排查';

  const fitHard = assessment
    ? assessment.lines.filter((l) => l.disposition === 'counted' && l.severity === 'hard')
    : [];
  const fitReview = assessment
    ? assessment.lines.filter(
        (l) =>
          (l.disposition === 'counted' && l.severity !== 'hard' && (l.effectiveDelta < 0 || l.effectiveCap !== null)) ||
          l.code === 'museSlow' ||
          l.code === 'museTimeout',
      )
    : [];
  const purityTriggers = report.score.breakdown
    .filter((b) => b.delta < 0 || b.cap !== undefined)
    .map((b) => `- ${redactTextStrictly(b.label)}: ${b.delta}${b.cap !== undefined ? ` (上限 ${b.cap})` : ''}`);

  const lines: string[] = [
    `### Meta Muse 线路验收单（${modeLabel}）`,
    `- **查询 / 导出 (UTC)**：${ts} / ${expTs} · ${freshness}`,
    `- **IP / ASN**：\`${maskedIp}\` · ${asnText}`,
    `- **开放地区快照对照**：${openSnapshotLine}${targetRegion ? `（对照目标：${redactTextStrictly(targetRegion)}）` : ''}`,
    ...(fitLine ? [`- **Muse 场景适配**：${fitLine}`] : []),
    `- **通用 IP 纯净度（独立计算）**：${purityLine}`,
    `- **住宅与双 ISP**：${resLabel} · ${dualLabel}`,
    `  - ${gateSummary}`,
    `- **RDAP 登记核验**：${rdapLine}`,
    `- **原生 / 广播**：${nativeText} · 多库定位：${geoAgreeLine}`,
    `- **黑名单与 DNSBL**：${dnsblLine}`,
    `- **/24 邻居背景**：${neighborText}`,
    ...(!isLookup && museProbe
      ? [`- **muse.ai/favicon.ico 静态探测**：${formatMuseFaviconProbe(museProbe).text}`]
      : []),
    ...(fitHard.length > 0
      ? [
          '',
          '**Muse 场景硬伤**',
          ...fitHard.map(
            (l) =>
              `- ${formatMuseRuleTitle(l.code)}: ${l.effectiveDelta}${l.effectiveCap !== null ? ` (上限 ${l.effectiveCap})` : ''} [${l.scope === 'local' ? '本机' : 'IP'}]`,
          ),
        ]
      : []),
    ...(fitReview.length > 0
      ? [
          '',
          '**复核与参考项**',
          ...fitReview.map(
            (l) =>
              `- ${formatMuseRuleTitle(l.code)}: ${l.effectiveDelta}${l.effectiveCap !== null ? ` (上限 ${l.effectiveCap})` : ''} [${l.scope === 'local' ? '本机' : 'IP'}]`,
          ),
        ]
      : []),
    ...(purityTriggers.length > 0 ? ['', '**通用纯净度触发项**', ...purityTriggers] : []),
    '',
    ...(!isLookup
      ? ['> 本机排查含本机观察（未导出原始时区、语言、解析器、STUN 或指纹值），不能单独作为线路交付反证。']
      : []),
    '> 仅基于公开网络观测，浏览器无法读取 muse.ai 服务端看到的真实 IP；开放地区资格、Waitlist 与年龄/银行卡验证以 Meta 官方为准。出处：[ipqc.cc](https://ipqc.cc/muse)',
  ];

  const scrubbed = redactTextStrictly(lines.join('\n'));
  return scrubbed.split(report.ip).join(maskedIp);
}
