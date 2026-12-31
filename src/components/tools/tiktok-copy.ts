/**
 * Bilingual display copy, six-fact formatters, verdict templates, next-step guidance,
 * MRZ builder, and rule-doc strings for the TikTok scenario workbench.
 * Strictly zero CJK in EN outputs, zero forbidden words, zero version strings.
 */
import { countryCodeToEnName } from '@/lib/en/formatters';
import { countryCodeToZh } from '@/lib/probes/utils';
import { formatDisplayIp } from '@/components/ui/theme-tokens';
import type { classifyDualIsp } from '@/lib/ai-page/view-model';
import type { summarizeLists } from '@/lib/tools/address';
import type { IpReport, ResidentialEvaluationResult } from '@/types/ipqc';
import {
  formatDiffHours,
  formatOffsetLabel,
  normalizeCountryCode,
} from '@/lib/tiktok/market';
import {
  formatRuleTitle,
  getResolvedRuleTable,
  SELLER_EXEMPT_HOSTING_CODES,
  TK_GAUGE_TIERS,
  type Action,
  type Anchor,
  type Assessment,
  type Code,
  type Fact,
  type Group,
  type Line,
  type Tier,
  type Tone,
} from '@/lib/tiktok/rules';
export { formatRuleTitle };
import {
  isNeighborDataAvailable,
  maskFreeText,
  RESIDENTIAL_REASONS,
} from './tiktok-view';

function countryName(code: string | null | undefined, en: boolean): string {
  const cc = normalizeCountryCode(code);
  if (!cc) return en ? 'Unknown' : '未知';
  return en ? countryCodeToEnName(cc) : countryCodeToZh(cc);
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `${n} ${one}` : `${n} ${many}`;
}

export function formatTierLabels(
  tier: Tier | null,
  status: Assessment['status'] | 'error',
  en: boolean,
): {
  orbLabel: string;
  fullLabel: string;
  range: string | null;
} {
  if (status === 'pending') {
    return {
      orbLabel: en ? 'Checking' : '核对中',
      fullLabel: en ? 'Checking' : '核对中',
      range: null,
    };
  }
  if (status === 'error') {
    return {
      orbLabel: en ? 'Failed' : '未完成',
      fullLabel: en ? 'Check failed' : '未完成',
      range: null,
    };
  }
  if (status === 'partial' && tier === null) {
    return {
      orbLabel: en ? 'Partial' : '待补证',
      fullLabel: en ? 'Partial coverage' : '待补证 · 未出总分',
      range: null,
    };
  }
  if (tier === null) {
    return {
      orbLabel: en ? 'No score' : '暂无分',
      fullLabel: en ? 'Not scored' : '暂不评分',
      range: null,
    };
  }
  const meta = TK_GAUGE_TIERS[tier];
  return {
    orbLabel: en ? meta.enShort : meta.zhShort,
    fullLabel: en ? meta.en : meta.zh,
    range: meta.range,
  };
}

export function formatSpinePurpose(mode: 'self' | 'lookup', en: boolean): string {
  if (mode === 'lookup') return en ? 'Residential fit' : '住宅验货';
  return en ? 'Self fit' : '本机适配';
}

export function formatKickerSummary(
  assessment: Assessment,
  en: boolean,
): { left: string; right: string } {
  const left =
    assessment.mode === 'lookup'
      ? en
        ? 'TikTok · IP order audit'
        : 'TikTok · 住宅验货'
      : assessment.market.kind === 'seller'
        ? en
          ? 'TikTok · Seller Center'
          : 'TikTok · 跨境后台'
        : en
          ? 'TikTok · Self-check'
          : 'TikTok · 本机排查';

  if (assessment.status === 'pending') {
    return { left, right: en ? 'Checking…' : '核对中…' };
  }
  if (assessment.status === 'insufficient') {
    return {
      left,
      right:
        assessment.hard.length > 0
          ? en
            ? `${plural(assessment.hard.length, 'confirmed conflict', 'confirmed conflicts')} · partial`
            : `已确认 ${assessment.hard.length} 类冲突 · 其余待查`
          : en
            ? 'Not enough evidence'
            : '证据不足 · 待查',
    };
  }

  const parts: string[] = [];
  if (assessment.hard.length > 0) {
    parts.push(
      en
        ? plural(assessment.hard.length, 'conflict', 'conflicts')
        : `${assessment.hard.length} 类硬伤`,
    );
  }
  if (assessment.reviews.length > 0) {
    const isSeller = assessment.mode === 'self' && assessment.market.kind === 'seller';
    const allSellerExempt =
      isSeller &&
      assessment.reviews.every((c) => SELLER_EXEMPT_HOSTING_CODES.has(c));
    parts.push(
      allSellerExempt
        ? en
          ? plural(assessment.reviews.length, 'exempt note', 'exempt notes')
          : `${assessment.reviews.length} 项跨境豁免提示`
        : en
          ? plural(assessment.reviews.length, 'review', 'reviews')
          : `${assessment.reviews.length} 项复核`,
    );
  }
  if (assessment.status === 'partial') {
    parts.push(en ? 'Partial coverage' : '部分核对');
  }
  if (parts.length === 0) {
    parts.push(en ? 'Checks aligned' : '已测项较一致');
  }
  return { left, right: parts.join(' · ') };
}

function shortConflictLabel(code: Code, en: boolean): string {
  switch (code) {
    case 'tor': return en ? 'Tor exit' : 'Tor 出口';
    case 'proxy': return en ? 'proxy signal' : '代理标记';
    case 'vpnExit': return en ? 'verified VPN exit' : 'VPN 出口';
    case 'sublet': return en ? 'hosting sublease' : '外租托管';
    case 'pool': return en ? 'residential proxy pool' : '住宅代理池信号';
    case 'vpnHost': return en ? 'VPN-hosting network' : 'VPN 承载机房';
    case 'tunnel': return en ? 'WARP tunnel' : 'WARP 隧道';
    case 'vps': return en ? 'public VPS range' : '公共 VPS 机房';
    case 'cloud': return en ? 'datacenter range' : '机房网段';
    case 'gateFail': return en ? 'residential counter-evidence' : '住宅反证';
    case 'institution': return en ? 'non-residential network' : '非住宅专线/机构网';
    case 'mobile': return en ? 'mobile network' : '移动网络';
    case 'drop': return en ? 'DROP listing' : 'DROP 名单命中';
    case 'multiAbuse': return en ? 'multi-source abuse' : '多源滥用命中';
    case 'abuse': return en ? 'abuse listing' : '滥用名单命中';
    case 'targetDiff': return en ? 'market mismatch' : '目标市场不符';
    case 'rtc': return en ? 'WebRTC split' : 'WebRTC 跨界';
    case 'v6': return en ? 'IPv6 split' : 'IPv6 跨区';
    case 'dnsAll': return en ? 'DNS leak' : 'DNS 跨区';
    case 'clockGap': return en ? 'clock mismatch' : '时钟矛盾';
    case 'tzFar':
    case 'tzDiff': return en ? 'time-zone gap' : '时区差异';
    case 'broadcast': return en ? 'broadcast routing' : '广播 IP';
    case 'geoSplit': return en ? 'geo conflict' : '国家分歧';
    default: return en ? 'flagged signal' : '风险项';
  }
}

export interface VerdictAndAction {
  verdict: string;
  primaryLabel: string;
  primaryAction: Action;
  primaryAnchor: Anchor | null;
  secondaryLabel?: string;
  secondaryAction?: Action;
  secondaryAnchor?: Anchor | null;
}

function zoneRefShortName(referenceZone: string | null, exitCc: string | null, en: boolean): string {
  if (referenceZone && referenceZone.includes('/')) {
    const city = referenceZone.split('/').pop()?.replace(/_/g, ' ') ?? '';
    if (city === 'Los Angeles') return en ? 'Los Angeles' : '洛杉矶';
    if (city === 'New York') return en ? 'New York' : '纽约';
    if (city === 'Tokyo') return en ? 'Tokyo' : '东京';
    if (city === 'London') return en ? 'London' : '伦敦';
    if (city === 'Singapore') return en ? 'Singapore' : '新加坡';
    if (city === 'Berlin') return en ? 'Berlin' : '柏林';
    if (city === 'Paris') return en ? 'Paris' : '巴黎';
    return city;
  }
  return countryName(exitCc, en);
}

export function formatVerdictAndPrimaryAction(
  assessment: Assessment,
  report: Readonly<IpReport>,
  en: boolean,
  rdapSupported: boolean,
  maskIp: boolean,
  registryNeedsRdap = rdapSupported,
): VerdictAndAction {
  const canQueryRdap = rdapSupported && registryNeedsRdap;
  const safeProvider = (() => {
    const raw = report.flags.cloudProvider || '';
    if (!raw) return '';
    return maskFreeText(raw, maskIp);
  })();

  const hasCode = (c: Code) =>
    assessment.lines.some(
      (l) => l.code === c && (l.disposition === 'counted' || l.disposition === 'note' || l.disposition === 'exempt'),
    );
  const hasCounted = (c: Code) =>
    assessment.lines.some((l) => l.code === c && l.disposition === 'counted');
  const lineOf = (c: Code) => assessment.lines.find((l) => l.code === c);

  const isLookup = assessment.mode === 'lookup';
  const makeLookup = (verdict: string, useRdap = false): VerdictAndAction =>
    useRdap && canQueryRdap
      ? {
          verdict,
          primaryLabel: en ? 'Check RDAP' : '补查 RDAP',
          primaryAction: 'rdap',
          primaryAnchor: 'tk-access',
          secondaryLabel: en ? 'Copy receipt' : '复制举证单',
          secondaryAction: 'copy',
          secondaryAnchor: null,
        }
      : {
          verdict,
          primaryLabel: en ? 'Copy redacted receipt' : '复制脱敏举证单',
          primaryAction: 'copy',
          primaryAnchor: null,
          secondaryLabel: en ? 'Review gates' : '查看四关',
          secondaryAction: 'access',
          secondaryAnchor: 'tk-access',
        };

  if (assessment.status === 'pending') {
    return {
      verdict: en
        ? 'Checking your connection and browser signals…'
        : '正在完成本机与浏览器核对，请稍候…',
      primaryLabel: '',
      primaryAction: 'access',
      primaryAnchor: null,
    };
  }

  if (assessment.status === 'insufficient') {
    if (assessment.cause === 'infrastructure') {
      return {
        verdict: en
          ? 'Shared DNS or CDN edge infrastructure. Not scored as a residential IP.'
          : '这是公共 DNS 或 CDN 共享基础设施，不按个人住宅线路评分。',
        primaryLabel: isLookup
          ? en ? 'Copy redacted receipt' : '复制脱敏举证单'
          : en ? 'Review network role' : '查看网络角色',
        primaryAction: isLookup ? 'copy' : 'access',
        primaryAnchor: isLookup ? null : 'tk-access',
      };
    }
    const known = assessment.hard[0] ? shortConflictLabel(assessment.hard[0], en) : null;
    return {
      verdict: known
        ? en
          ? `Not enough evidence to score. Confirmed: ${known}.`
          : `证据不足，暂不评分。已确认：${known}。`
        : en
          ? 'Not enough evidence to score. Missing independent network or reputation checks.'
          : '证据不足，暂不评分。缺少足够的独立网络或信誉来源。',
      primaryLabel: en ? 'Retry check' : '重新核验',
      primaryAction: 'retest',
      primaryAnchor: null,
      ...(isLookup
        ? {
            secondaryLabel: en ? 'Copy receipt' : '复制已知事实',
            secondaryAction: 'copy' as const,
            secondaryAnchor: null,
          }
        : {}),
    };
  }

  // Self Seller Center exception (never masks independent non-exempt issues like webdriver/clock/DNS/abuse)
  const hasNonExemptSellerReview =
    assessment.mode === 'self' &&
    assessment.market.kind === 'seller' &&
    assessment.reviews.some((c) => !SELLER_EXEMPT_HOSTING_CODES.has(c));
  if (
    assessment.mode === 'self' &&
    assessment.market.kind === 'seller' &&
    assessment.hard.length === 0 &&
    !hasNonExemptSellerReview
  ) {
    return {
      verdict: en
        ? 'For cross-border sellers, signing in from the registered region can be expected.'
        : '已按跨境后台核对，注册地与销售市场不同可属正常情况。',
      primaryLabel: en ? 'Review checks' : '查看已核项目',
      primaryAction: 'access',
      primaryAnchor: 'tk-access',
    };
  }

  // Self complete & zero issues
  if (assessment.canStop) {
    return {
      verdict: en
        ? 'No clear network or browser issue surfaced. Pause IP changes for now.'
        : '本次没发现明显网络或本机异常，先别反复换 IP。',
      primaryLabel: en ? 'Check other causes' : '查看其他排查项',
      primaryAction: 'other',
      primaryAnchor: null,
    };
  }

  // Multiple independent hard conflicts
  if (assessment.hard.length >= 2) {
    const first = shortConflictLabel(assessment.hard[0], en);
    const second = shortConflictLabel(assessment.hard[1], en);
    const verdict = en
      ? `${assessment.hard.length} conflicts found. Check ${first}, then ${second}.`
      : `已发现 ${assessment.hard.length} 类冲突，先核对${first}，再查${second}。`;
    if (isLookup) return makeLookup(verdict);
    return {
      verdict,
      primaryLabel: en ? `Check ${first}` : `核对${first}`,
      primaryAction: assessment.steps[0]?.action ?? 'access',
      primaryAnchor: assessment.steps[0]?.anchor ?? 'tk-access',
    };
  }

  // Single hard conflict templates
  if (assessment.hard.includes('sublet')) {
    const verdict = en
      ? 'Hosting sublease evidence contradicts a dual-ISP residential claim.'
      : '网段有外租托管证据，和双 ISP 住宅描述冲突。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Review gates' : '核对四关证据', primaryAction: 'access', primaryAnchor: 'tk-access' };
  }

  if (assessment.hard.includes('vpnExit')) {
    const verdict = en
      ? 'Verified VPN exit detected. Check the service description.'
      : '检出已核实 VPN 出口，请核对交付类型。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Review sources' : '查看证据来源', primaryAction: 'lists', primaryAnchor: 'tk-lists' };
  }

  if (assessment.hard.includes('pool')) {
    const verdict = en
      ? 'Residential proxy pool signal detected. Check the service description.'
      : '检出住宅代理池信号，请核对交付类型。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Review sources' : '查看证据来源', primaryAction: 'lists', primaryAnchor: 'tk-lists' };
  }

  if (assessment.hard.includes('vpnHost')) {
    const verdict = en
      ? 'This network hosts VPN services. This IP is not verified as a VPN exit.'
      : '该机房网段承载 VPN 服务，未核实此地址是 VPN 出口。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Review hosting evidence' : '查看承载依据', primaryAction: 'access', primaryAnchor: 'tk-access' };
  }

  if (
    assessment.hard.includes('vps') &&
    assessment.mode === 'self' &&
    hasCounted('broadcast') &&
    (hasCounted('tzFar') || hasCounted('tzDiff'))
  ) {
    const reg = countryName(report.nativeCheck.registeredCountry, en);
    const loc = countryName(report.nativeCheck.locatedCountry, en);
    const tzLine = lineOf('tzFar') ?? lineOf('tzDiff');
    const gap = tzLine?.observation.minutes !== undefined ? formatDiffHours(tzLine.observation.minutes, en) : '';
    const refCountry =
      assessment.market.kind === 'manual' ? assessment.country.target : assessment.country.exit;
    const ref = zoneRefShortName(assessment.zone.referenceZone, refCountry, en);
    const verdict = en
      ? `This VPS is registered in ${reg}. Your clock is ${gap} from ${ref}.`
      : `公共 VPS 登记在${reg}、定位在${loc}，本机与${ref}相差 ${gap}。`;
    return {
      verdict,
      primaryLabel: en ? 'Check network type' : '核对线路类型',
      primaryAction: 'access',
      primaryAnchor: 'tk-access',
    };
  }

  if (assessment.hard.includes('vps')) {
    const verdict = en
      ? 'Public VPS hosting range contradicts a residential IP claim.'
      : '这是公共 VPS 机房段，现有证据不支持住宅宽带描述。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Check network type' : '核对线路类型', primaryAction: 'access', primaryAnchor: 'tk-access' };
  }

  if (assessment.hard.includes('cloud')) {
    const providerLabel = safeProvider ? `${safeProvider} ` : '';
    const verdict = en
      ? `This ${providerLabel}datacenter range contradicts a residential IP claim.`
      : `这是 ${safeProvider || '云厂商'}机房段，现有证据不支持住宅宽带描述。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Check network type' : '核对线路类型', primaryAction: 'access', primaryAnchor: 'tk-access' };
  }

  if (
    assessment.hard.includes('drop') ||
    assessment.hard.includes('multiAbuse') ||
    assessment.hard.includes('abuse')
  ) {
    const rep = lineOf('multiAbuse') ?? lineOf('abuse') ?? lineOf('drop');
    const n = rep?.observation.n ?? 1;
    const verdict = en
      ? `${plural(n, 'abuse source', 'abuse sources')} flagged this IP. Review records and dates.`
      : `${n} 个来源记录了滥用信号，先核对名单和时间。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Review records' : '查看名单记录', primaryAction: 'lists', primaryAnchor: 'tk-lists' };
  }

  if (assessment.hard.includes('tor') || assessment.hard.includes('proxy') || assessment.hard.includes('tunnel')) {
    const label = shortConflictLabel(assessment.hard[0], en);
    const verdict = en
      ? `${label} detected. Check whether this matches your intended setup.`
      : `检出${label}，请核对是否符合当前用途。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Review sources' : '查看来源', primaryAction: 'lists', primaryAnchor: 'tk-lists' };
  }

  if (assessment.hard.includes('targetDiff')) {
    const exit = countryName(assessment.country.exit, en);
    const target = countryName(assessment.country.target, en);
    const verdict = en
      ? `Exit is in ${exit}, outside your selected market of ${target}.`
      : `当前出口在${exit}，与所选 ${target} 不同，请先确认用途。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Change market' : '更改对照', primaryAction: 'selectMarket', primaryAnchor: 'tk-market' };
  }

  if (assessment.hard.includes('rtc') || assessment.hard.includes('v6')) {
    const first = shortConflictLabel(assessment.hard[0], en);
    const verdict = en
      ? `${first} detected. Global probes did not match the main web exit.`
      : `检出${first}，国际通道与网页主出口不一致。`;
    return {
      verdict,
      primaryLabel: en ? 'Check routing' : '核对跨界出口',
      primaryAction: assessment.hard[0] === 'rtc' ? 'rtc' : 'v6',
      primaryAnchor: 'tk-route',
    };
  }

  if (assessment.hard.includes('gateFail') || assessment.hard.includes('institution')) {
    const verdict = en
      ? 'Available network records do not support a residential broadband claim.'
      : '现有网络归属记录不支持固定住宅宽带描述。';
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Review gates' : '核对四关证据', primaryAction: 'access', primaryAnchor: 'tk-access' };
  }

  // Review / partial / align states — strictly follow settled steps[0] priority so paused/lower-priority tz never hijacks the CTA.
  const topStep = assessment.steps[0];
  const topCause = topStep?.cause ?? null;

  if (topCause === 'dnsAll' || topCause === 'dnsMixed' || topCause === 'dnsOther') {
    return {
      verdict: en
        ? `${formatRuleTitle(topCause, true)}. Review responding resolvers below.`
        : `检测到${formatRuleTitle(topCause, false)}，请核对递归解析器路径。`,
      primaryLabel: en ? 'Check DNS' : '复核 DNS',
      primaryAction: topStep.action,
      primaryAnchor: topStep.anchor ?? 'tk-route',
    };
  }

  if (assessment.mode === 'self' && topCause === 'targetDiff' && hasCounted('targetDiff')) {
    const exit = countryName(assessment.country.exit, en);
    const target = countryName(assessment.country.target, en);
    return {
      verdict: en
        ? `Exit is in ${exit}, outside your selected market of ${target}.`
        : `当前出口在${exit}，与所选 ${target} 不同，请先确认用途。`,
      primaryLabel: en ? 'Change market' : '更改对照',
      primaryAction: topStep.action,
      primaryAnchor: topStep.anchor ?? 'tk-market',
    };
  }

  if (topCause === 'clockGap') {
    return {
      verdict: en
        ? 'Date and Intl clocks disagree. Check device time before changing IPs.'
        : 'Date 与 Intl 时钟不一致，先核对设备时间设置。',
      primaryLabel: en ? 'Clock details' : '查看时钟依据',
      primaryAction: topStep.action,
      primaryAnchor: topStep.anchor ?? 'tk-locale-panel',
    };
  }

  if (
    assessment.mode === 'self' &&
    (topCause === 'tzFar' || topCause === 'tzDiff') &&
    (hasCounted('tzFar') || hasCounted('tzDiff'))
  ) {
    const tzLine = lineOf(topCause);
    const gap = tzLine?.observation.minutes !== undefined ? formatDiffHours(tzLine.observation.minutes, en) : '';
    const refCountry =
      assessment.market.kind === 'manual' ? assessment.country.target : assessment.country.exit;
    const ref = zoneRefShortName(assessment.zone.referenceZone, refCountry, en);
    return {
      verdict: en
        ? `Your UTC offset differs by ${gap} from ${ref}. Check the comparison.`
        : `本机与${ref}相差 ${gap}，请确认这个对照是否适合你。`,
      primaryLabel: en ? 'Review time zones' : '查看时区依据',
      primaryAction: topStep.action,
      primaryAnchor: topStep.anchor ?? 'tk-market',
    };
  }

  if (
    topCause === 'driver' ||
    topCause === 'iframe' ||
    topCause === 'headless' ||
    topCause === 'platform'
  ) {
    return {
      verdict: en
        ? `${formatRuleTitle(topCause, true)} found. Inspect browser settings before changing IPs.`
        : `检测到${formatRuleTitle(topCause, false)}，先核对浏览器环境再考虑换 IP。`,
      primaryLabel: en ? 'Inspect browser' : '查看浏览器详情',
      primaryAction: topStep.action,
      primaryAnchor: topStep.anchor ?? 'tk-locale-panel',
    };
  }

  const accUnknown = lineOf('accessUnknown');
  const hasCountedReview = assessment.lines.some(
    (l) => l.severity === 'review' && l.disposition === 'counted',
  );
  if (accUnknown && (topCause === 'accessUnknown' || !hasCountedReview)) {
    const pass = accUnknown.observation.pass ?? 0;
    const verdict = en
      ? `${pass} checks support residential access. Registry or PTR remains unverified.`
      : `已有 ${pass} 关支持住宅，仍缺登记或反解证据。`;
    return isLookup
      ? makeLookup(verdict, canQueryRdap)
      : {
          verdict,
          primaryLabel: canQueryRdap ? (en ? 'Check RDAP' : '补查 RDAP') : (en ? 'Review gates' : '查看四关'),
          primaryAction: canQueryRdap ? 'rdap' : 'access',
          primaryAnchor: 'tk-access',
        };
  }

  if (assessment.status === 'partial') {
    const missLabel = en ? 'Some checks' : '部分来源';
    const knownText =
      assessment.reviews.length > 0
        ? en ? `${plural(assessment.reviews.length, 'item', 'items')} need review` : `${assessment.reviews.length} 项待复核`
        : en ? 'no major conflict seen so far' : '暂无明显冲突';
    const verdict = en
      ? `${missLabel} were unavailable; ${knownText}.`
      : `${missLabel}未取得结果，已查部分${knownText}。`;
    return isLookup
      ? makeLookup(verdict)
      : { verdict, primaryLabel: en ? 'Retest missing checks' : '重新核验缺项', primaryAction: 'retest', primaryAnchor: null };
  }

  if (isLookup && hasCode('accessOk')) {
    return makeLookup(
      en
        ? 'All four checks support residential access. Confirm exclusivity and history with the seller.'
        : '四关均支持住宅属性，独享和使用历史仍需向供应商核对。',
    );
  }

  return {
    verdict: en
      ? 'Review the flagged differences below before changing your setup.'
      : '存在待复核差异，请先核对下方证据后再决定是否调整。',
    primaryLabel: isLookup
      ? en ? 'Copy redacted receipt' : '复制脱敏举证单'
      : en ? 'Review details' : '查看详情',
    primaryAction: isLookup ? 'copy' : (topStep?.action ?? 'access'),
    primaryAnchor: isLookup ? null : (topStep?.anchor ?? 'tk-access'),
  };
}

export interface FormattedFact {
  key: Fact['key'];
  label: string;
  value: string;
  tone: Tone;
  anchor: Anchor;
  ariaLabel: string;
}

export function formatSixFacts(
  assessment: Assessment,
  report: Readonly<IpReport>,
  residential: ResidentialEvaluationResult,
  dual: ReturnType<typeof classifyDualIsp>,
  lists: ReturnType<typeof summarizeLists>,
  pblCount: number,
  maskIp: boolean,
  en: boolean,
): FormattedFact[] {
  const hasCode = (c: Code) => assessment.lines.some((l) => l.code === c);
  const lineOf = (c: Code) => assessment.lines.find((l) => l.code === c);
  const gatesArr = Object.values(residential.gates);
  const passCount = gatesArr.filter((g) => g.status === 'pass').length;
  const failCount = gatesArr.filter((g) => g.status === 'fail').length;
  const unknownCount = gatesArr.filter((g) => g.status === 'unknown').length;

  const formatResidence = (): { label: string; value: string } => {
    const label =
      assessment.mode === 'lookup'
        ? en ? 'Residential' : '住宅四关'
        : en ? 'Network type' : '线路与住宅';
    if (assessment.mode === 'lookup') {
      if (hasCode('tor')) return { label, value: en ? 'Tor exit' : 'Tor 出口' };
      if (hasCode('pool')) return { label, value: en ? 'Proxy pool signal' : '住宅代理池信号' };
      if (hasCode('vpnExit')) return { label, value: en ? 'Verified VPN exit' : '已核实 VPN 出口' };
      if (hasCode('sublet')) return { label, value: en ? 'Subleased hosting' : '外租托管反证' };
      if (hasCode('cloud') || hasCode('vps') || hasCode('vpnHost')) {
        return { label, value: en ? 'Hosting evidence' : '机房反证' };
      }
      if (failCount > 0) return { label, value: en ? `${failCount} fail, ${passCount} pass` : `${failCount} 项反证` };
      if (passCount === 4) return { label, value: en ? '4/4 support' : '4/4 支持' };
      return { label, value: en ? `${passCount} pass, ${unknownCount} unknown` : `${passCount} 过 ${unknownCount} 未知` };
    }
    if (hasCode('tor')) return { label, value: en ? 'Tor exit' : 'Tor 出口' };
    if (hasCode('proxy')) return { label, value: en ? 'Proxy signal' : '代理标记' };
    if (hasCode('vpnExit')) return { label, value: en ? 'Verified VPN exit' : '已核实 VPN 出口' };
    if (hasCode('pool')) return { label, value: en ? 'Proxy pool signal' : '住宅代理池信号' };
    if (hasCode('sublet')) return { label, value: en ? 'Subleased hosting' : '外租托管' };
    if (hasCode('vpnHost')) return { label, value: en ? 'VPN hosting range' : 'VPN 承载机房' };
    if (hasCode('vps')) return { label, value: en ? 'Public VPS' : '公共 VPS' };
    if (hasCode('cloud')) return { label, value: en ? 'Datacenter' : '机房 · 非住宅' };
    if (hasCode('tunnel')) return { label, value: en ? 'WARP tunnel' : 'WARP 隧道' };
    if (hasCode('relay')) return { label, value: en ? 'Privacy relay' : '隐私中继' };
    if (hasCode('mobile')) return { label, value: en ? 'Mobile network' : '移动网络' };
    if (hasCode('institution')) return { label, value: en ? 'Business / Org' : '机构 / 专线' };
    if (hasCode('accessOk')) return { label, value: en ? 'Home 4/4' : '住宅 4/4' };
    return { label, value: en ? 'Unverified' : '待补查' };
  };

  const formatDual = (): { label: string; value: string } => {
    const label = en ? 'Dual ISP' : '双 ISP';
    if (dual === 'pseudo') return { label, value: en ? 'Subleased hosting' : '外租托管' };
    if (dual === 'verified') return { label, value: en ? 'Verified' : '已核实' };
    return { label, value: en ? 'Unconfirmed' : '未证实' };
  };

  const formatOrigin = (): { label: string; value: string } => {
    const label = en ? 'Registry & geo' : assessment.mode === 'lookup' ? '原生与多库' : '登记与定位';
    const reg = normalizeCountryCode(report.nativeCheck.registeredCountry);
    const loc = normalizeCountryCode(report.nativeCheck.locatedCountry);
    if (hasCode('geoSplit')) return { label, value: en ? 'Country split' : '国家分歧' };
    if (hasCode('broadcast') && reg && loc) {
      return { label, value: en ? `${reg}→${loc} · Broadcast` : `${reg}→${loc} · 广播` };
    }
    if (hasCode('native') && reg && loc) {
      return { label, value: en ? `${reg}→${loc} · Same country` : `${reg}→${loc} · 同国` };
    }
    if (hasCode('city')) {
      return { label, value: en ? `${report.geo.sourceCount} DBs · City diff` : `${report.geo.sourceCount} 库 · 城市差` };
    }
    return { label, value: en ? 'Unconfirmed' : '待核实' };
  };

  const formatMarket = (): { label: string; value: string } => {
    const label =
      assessment.mode === 'lookup'
        ? en ? 'Target market' : '交付市场'
        : en ? 'Market & time' : '市场与时区';
    const exit = assessment.country.exit ?? '??';
    if (assessment.mode === 'lookup') {
      if (assessment.market.kind === 'none') {
        return { label, value: en ? `${exit} · No target` : `${exit} · 未指定` };
      }
      if (assessment.country.comparison === 'same') {
        return { label, value: `${exit} = ${assessment.country.target}` };
      }
      if (assessment.country.comparison === 'different') {
        return { label, value: `${exit} ≠ ${assessment.country.target}` };
      }
      const tgt = assessment.country.target ?? '??';
      return {
        label,
        value: en ? `Pending · Target ${tgt}` : `定位待核 · 目标 ${tgt}`,
      };
    }
    if (assessment.market.kind === 'seller') {
      return { label, value: en ? 'Seller Center' : '跨境后台' };
    }
    const prefix =
      assessment.market.kind === 'auto'
        ? en ? `Auto ${exit}` : `自动 ${exit}`
        : assessment.country.comparison === 'same'
          ? `${exit} = ${assessment.country.target}`
          : assessment.country.comparison === 'different'
            ? `${exit} ≠ ${assessment.country.target}`
            : en
              ? `Pending · Target ${assessment.country.target ?? '??'}`
              : `定位待核 · 目标 ${assessment.country.target ?? '??'}`;
    const d = assessment.zone.deltaMinutes;
    if (d === null) return { label, value: prefix };
    const clockPending = assessment.lines.some(
      (l) => l.code === 'clockGap' && l.disposition === 'counted',
    );
    const pendingTag = clockPending ? (en ? ' (pending)' : '（待核）') : '';
    if (d === 0) return { label, value: en ? `${prefix} · 0m gap${pendingTag}` : `${prefix} · 偏移一致${pendingTag}` };
    const gap = formatDiffHours(d, en);
    return { label, value: en ? `${prefix} · ${gap} gap${pendingTag}` : `${prefix} · 差 ${gap}${pendingTag}` };
  };

  const formatRoute = (): { label: string; value: string } => {
    const label = en ? 'Exit checks' : '跨界核查';
    if (hasCode('rtc')) return { label, value: en ? 'Extra STUN IP' : 'WebRTC 多出口' };
    if (hasCode('v6')) return { label, value: en ? 'IPv6 split' : 'IPv6 跨区' };
    if (hasCode('dnsAll')) return { label, value: en ? 'DNS cross-region' : 'DNS 跨区' };
    if (hasCode('dnsOther')) return { label, value: en ? 'DNS mismatch' : 'DNS 异常' };
    if (hasCode('dnsMixed')) return { label, value: en ? 'Mixed DNS' : 'DNS 混合' };
    const unprovenLine = lineOf('unproven');
    if (unprovenLine?.observation.familyMismatch === 1) {
      return { label, value: en ? 'Cross-family STUN' : '协议族不同 · 待核' };
    }
    if (hasCode('splitOk')) return { label, value: en ? 'Expected split' : '正常分流' };
    if (assessment.missing.some((m) => m === 'webrtc' || m === 'dns' || m === 'ipv6')) {
      return { label, value: en ? 'Partial' : '部分未测' };
    }
    return { label, value: en ? 'No conflict' : '未见跨界' };
  };

  const formatIntegrity = (): { label: string; value: string } => {
    const label = en ? 'Browser checks' : '时钟与浏览器';
    const clk = lineOf('clockGap');
    if (clk) {
      const m = clk.observation.minutes;
      return {
        label,
        value:
          m !== undefined
            ? en ? `Clock gap ${m}m` : `时钟差 ${m}m`
            : en ? 'Clock mismatch' : '时钟异常',
      };
    }
    if (hasCode('driver')) return { label, value: en ? 'Automation flag' : '自动化标记' };
    if (hasCode('iframe')) return { label, value: en ? 'Prototype mismatch' : '原型差异' };
    if (hasCode('headless')) return { label, value: en ? 'Headless hint' : '无头痕迹' };
    if (hasCode('platform')) return { label, value: en ? 'Platform mismatch' : '平台不一致' };
    if (assessment.missing.includes('browser') || assessment.missing.includes('clock')) {
      return { label, value: en ? 'Unverified' : '待核实' };
    }
    return { label, value: en ? 'No conflict' : '未见矛盾' };
  };

  const formatLists = (): { label: string; value: string } => {
    const label =
      assessment.mode === 'lookup'
        ? en ? 'Proxy & abuse' : '代理与滥用'
        : en ? 'Abuse & subnet' : '名单与邻居';
    const nbShort =
      report.version === 6
        ? en ? 'N/A' : '不适用'
        : isNeighborDataAvailable(report)
          ? en ? `${report.neighbor.flaggedCount} flagged` : `邻居 ${report.neighbor.flaggedCount}`
          : en ? 'Unavailable' : '暂无数据';

    const abuseRep = lineOf('drop') ?? lineOf('multiAbuse') ?? lineOf('abuse');
    const listsUnavailable = hasCode('listsUnknown');
    const abuseCount = lists.abuseListed + lists.offlineHits;
    const partialLists =
      !listsUnavailable &&
      (lists.answered < 2 || !lists.offlineAvailable || lists.offlineUnavailable > 0) &&
      abuseCount === 0;
    const anonSignal = hasCode('pool')
      ? en ? 'Proxy pool' : '代理池'
      : hasCode('vpnExit')
        ? en ? 'VPN exit' : 'VPN 出口'
        : hasCode('vpnHost')
          ? en ? 'VPN host' : 'VPN 承载'
          : hasCode('tor')
            ? en ? 'Tor exit' : 'Tor 出口'
            : hasCode('proxy')
              ? en ? 'Proxy signal' : '代理标记'
              : hasCode('tunnel')
                ? en ? 'WARP tunnel' : 'WARP 隧道'
                : hasCode('relay')
                  ? en ? 'Privacy relay' : '隐私中继'
                  : hasCode('vpnLabel')
                    ? en ? 'VPN label' : 'VPN 标记'
                    : null;

    const abusePart = hasCode('drop')
      ? en ? 'DROP hit' : 'DROP 命中'
      : abuseRep
        ? en ? `${abuseRep.observation.n ?? 1} abuse hits` : `${abuseRep.observation.n ?? 1} 项滥用`
        : hasCode('weakList')
          ? en ? 'Weak abuse hint' : '弱滥用提示'
          : listsUnavailable
            ? en ? 'Lists N/A' : '名单待查'
            : partialLists
              ? en ? '0 hits (partial)' : '0 滥用（部分未回）'
              : pblCount > 0 && abuseCount === 0
                ? en ? 'PBL +0' : 'PBL +0'
                : en ? `${abuseCount} abuse hits` : `${abuseCount} 滥用`;

    const prefix = anonSignal
      ? `${anonSignal} · ${abusePart}`
      : hasCode('drop')
        ? en ? 'DROP hit' : 'DROP 命中'
        : abuseRep
          ? en ? `${abuseRep.observation.n ?? 1} abuse hits` : `${abuseRep.observation.n ?? 1} 项滥用`
          : hasCode('weakList')
            ? en ? 'Weak abuse hint' : '弱滥用提示'
            : listsUnavailable
              ? en ? 'Lists N/A' : '名单待查'
              : partialLists
                ? en ? 'Partial · 0 hits' : '部分未回 · 0 滥用'
                : pblCount > 0 && abuseCount === 0
                  ? en ? 'PBL +0' : 'PBL +0'
                  : en ? `${abuseCount} hits` : `滥用 ${abuseCount}`;

    if (assessment.mode === 'lookup') {
      return { label, value: prefix };
    }
    return { label, value: `${prefix} · ${nbShort}` };
  };

  const formatNeighbors = (): { label: string; value: string } => {
    const label = en ? '/24 neighbors' : '同段邻居';
    if (report.version === 6) return { label, value: en ? 'N/A (IPv6)' : 'IPv6 不适用' };
    if (!isNeighborDataAvailable(report)) return { label, value: en ? 'Unavailable' : '暂无数据' };
    return {
      label,
      value: en
        ? `${report.neighbor.flaggedCount} flagged`
        : `同段 ${report.neighbor.flaggedCount} 个标记`,
    };
  };

  return assessment.facts.map((fact) => {
    const info =
      fact.key === 'residence'
        ? formatResidence()
        : fact.key === 'dual'
          ? formatDual()
          : fact.key === 'origin'
            ? formatOrigin()
            : fact.key === 'market'
              ? formatMarket()
              : fact.key === 'route'
                ? formatRoute()
                : fact.key === 'integrity'
                  ? formatIntegrity()
                  : fact.key === 'lists'
                    ? formatLists()
                    : formatNeighbors();
    const safeVal = maskFreeText(info.value, maskIp);
    return {
      key: fact.key,
      label: info.label,
      value: safeVal,
      tone: fact.tone,
      anchor: fact.anchor,
      ariaLabel: `${info.label}: ${safeVal}`,
    };
  });
}

export interface FormattedStep {
  key: string;
  text: string;
  ctaLabel: string;
  action: Action;
  anchor: Anchor | null;
  href?: string;
  externalHint?: string;
  showSellerBtn?: boolean;
}

export function formatNextSteps(
  assessment: Assessment,
  en: boolean,
  rdapSupported: boolean,
  registryNeedsRdap = rdapSupported,
): FormattedStep[] {
  const isLookup = assessment.mode === 'lookup';
  const canQueryRdap = rdapSupported && registryNeedsRdap;
  const out: FormattedStep[] = [];

  for (const step of assessment.steps) {
    const code = step.cause;
    let text = '';
    let ctaLabel = en ? 'Review' : '查看';
    let resolvedAction: Action = step.action;
    let resolvedAnchor: Anchor | null = step.anchor;
    let href: string | undefined;
    let showSellerBtn = false;

    switch (code) {
      case 'cloud':
      case 'vps':
      case 'institution':
      case 'mobile':
      case 'gateFail':
        text = isLookup
          ? en
            ? 'Compare the network type with the order. Save the dated evidence.'
            : '对照订单上的网络类型，保留本次时间和反证。'
          : en
            ? 'Check the current network type and save dated evidence if unexpected.'
            : '核对当前网络归属，若非自用机房或专线，保留时间与依据排查上游。';
        ctaLabel = en ? 'Review gates' : '查看四关';
        break;
      case 'sublet':
        text = en
          ? 'Compare the registrant with the operator. Ask the seller to clarify.'
          : '核对直接登记方与实际运营方，要求供应商说明。';
        ctaLabel = en ? 'Review allocation' : '看归属';
        href = en ? '/en/residential-ip-check' : '/residential-ip-check';
        break;
      case 'accessUnknown':
        if (canQueryRdap) {
          text = en
            ? 'Check the registry record before accepting a residential claim.'
            : '先补查登记记录，再决定是否按住宅验收。';
          ctaLabel = en ? 'Check RDAP' : '补查 RDAP';
          resolvedAction = 'rdap';
          resolvedAnchor = 'tk-access';
        } else if (!registryNeedsRdap) {
          text = en
            ? 'Registry record is already present; PTR or another gate remains unverified.'
            : '登记记录已取得，仍缺反解（PTR）或其他核验项。';
          ctaLabel = en ? 'Review gates' : '查看四关';
          resolvedAction = 'access';
          resolvedAnchor = 'tk-access';
        } else {
          text = en
            ? 'Registry lookup is unavailable for this IP. Confirm ownership with the seller.'
            : '此地址暂不支持补查登记记录，需向供应商核实归属。';
          ctaLabel = en ? 'Review gates' : '查看四关';
          resolvedAction = 'access';
          resolvedAnchor = 'tk-access';
        }
        break;
      case 'geoSplit':
      case 'broadcast':
      case 'geoUnknown':
        text = en
          ? 'Compare registration, location sources, and the promised country.'
          : '对照登记国、实际定位来源与交付地区。';
        ctaLabel = en ? 'Review geo' : '核对位置';
        href = en ? undefined : '/native-ip-check';
        break;
      case 'tor':
      case 'proxy':
      case 'vpnExit':
      case 'vpnHost':
      case 'vpnLabel':
      case 'pool':
      case 'tunnel':
      case 'relay':
        text = en
          ? 'Check whether evidence identifies a network, server, or verified exit.'
          : '看证据指向承载商、入口还是已核实出口。';
        ctaLabel = en ? 'Review sources' : '查来源';
        break;
      case 'drop':
      case 'multiAbuse':
      case 'abuse':
      case 'weakList':
        text = en
          ? 'Separate direct hits from subnet records. Check sources and dates.'
          : '区分本地址命中与同段背景，核对来源和日期。';
        ctaLabel = en ? 'Review lists' : '查名单';
        href = en ? '/en/ip-blacklist-check' : '/ip-blacklist-check';
        break;
      case 'heavy':
      case 'elevated':
      case 'low':
        text = en
          ? 'Subnet neighbors carry flags. Separate shared range background from direct hits.'
          : '同网段存在标记，请区分共享背景与本地址自身命中。';
        ctaLabel = en ? 'Review subnet' : '查邻居';
        break;
      case 'targetDiff':
        text = isLookup
          ? en
            ? 'Confirm the delivered country matches your target market.'
            : '核对交付国家是否与目标市场一致。'
          : en
            ? 'Confirm the intended market. Select Seller Center for cross-border access.'
            : '核对交付国家或实际用途，跨境后台可改用专用对照。';
        ctaLabel = en ? 'Change market' : '改市场';
        showSellerBtn = assessment.mode === 'self';
        break;
      case 'tzDiff':
      case 'tzFar':
        text = en
          ? 'Check the device time zone and reference basis.'
          : '核对设备所在时区和对照基准。';
        ctaLabel = en ? 'View offsets' : '时区依据';
        showSellerBtn = assessment.mode === 'self';
        break;
      case 'rtc':
        text = en
          ? 'Compare global STUN with the web exit. Retest in this browser.'
          : '对照国际 STUN 与网页出口，再用同一浏览器复测。';
        ctaLabel = en ? 'Check WebRTC' : '复核 WebRTC';
        href = en ? '/en/ip-leak-test' : '/webrtc-leak-test';
        break;
      case 'dnsAll':
      case 'dnsMixed':
      case 'dnsOther':
        text = en
          ? 'Review responding resolvers and distinguish mixed routing.'
          : '确认哪些解析器回答，区分混合解析与单一路径。';
        ctaLabel = en ? 'Check DNS' : '复核 DNS';
        href = en ? '/en/ip-leak-test' : '/dns-leak-test';
        break;
      case 'v6':
        text = en
          ? 'Compare IPv4 and IPv6 locations on a repeat test.'
          : '分别核对双栈回显国家，确认是否持续。';
        ctaLabel = en ? 'Check IPv6' : '复核 IPv6';
        href = en ? '/en/ipv6-test' : '/ipv6-test';
        break;
      case 'clockGap':
        text = en
          ? 'Review system time and the browser clock, then recheck the gap.'
          : '核对系统自动时间与浏览器时钟，重测差值。';
        ctaLabel = en ? 'Clock details' : '时钟依据';
        break;
      case 'driver':
      case 'iframe':
      case 'headless':
      case 'platform':
        text = en
          ? 'Review expected automation, extensions, and device policy.'
          : '核查是否为预期的测试环境、浏览器扩展或设备策略。';
        ctaLabel = en ? 'Inspect browser' : '查详情';
        href = en ? '/en/browser-fingerprint-test' : '/browser-fingerprint-test';
        break;
      case 'slow':
      case 'timeout':
        text = en
          ? 'Static file check only. For LIVE issues, check upload speed and jitter.'
          : '仅能判断静态请求情况。直播卡顿另测上行带宽与抖动。';
        if (!en) {
          ctaLabel = '测上行与抖动';
          href = '/network-boost';
        } else {
          ctaLabel = 'Review request';
        }
        break;
      case 'listsUnknown':
      default:
        text = en
          ? 'Review missing sources and retry the same address later.'
          : '查看缺少的来源，稍后用同一地址重试。';
        ctaLabel = en ? 'Retry' : '重测';
        break;
    }

    out.push({
      key: `${resolvedAction}-${code ?? 'none'}`,
      text,
      ctaLabel,
      action: resolvedAction,
      anchor: resolvedAnchor,
      href,
      externalHint:
        isLookup && href
          ? en ? 'Re-enter this IP on the next page' : '新页面需重新输入该地址'
          : undefined,
      showSellerBtn,
    });
  }

  return out;
}

export function formatSuspendReason(
  reason: Line['suspendReason'],
  en: boolean,
): string | null {
  if (reason === 'clock') {
    return en
      ? 'Paused (+0) while Date/Intl clock conflicts'
      : '时钟自相矛盾，时差暂按待核计 +0';
  }
  if (reason === 'geo_split') {
    return en
      ? 'Paused (+0) due to multi-DB country split'
      : '多库存在国家分歧，自动时差暂按待核计 +0';
  }
  if (reason === 'location_uncertain') {
    return en
      ? 'Paused (+0) while exit country is unverified'
      : '出口定位待核，时差暂按待核计 +0';
  }
  return null;
}

export function formatLineDetail(line: Line, en: boolean): string {
  const parts: string[] = [];
  if (line.observation.minutes !== undefined && line.code !== 'clockGap') {
    parts.push(formatDiffHours(line.observation.minutes, en));
  }
  if (line.code === 'clockGap' && line.observation.minutes !== undefined) {
    parts.push(en ? `gap ${line.observation.minutes}m` : `相差 ${line.observation.minutes} 分钟`);
  }
  if ((line.code === 'reachable' || line.code === 'slow') && line.observation.ms !== undefined) {
    parts.push(`${line.observation.ms} ms`);
  }
  if (line.code === 'pbl' && line.observation.n !== undefined) {
    parts.push(en ? `${line.observation.n} notice(s), +0` : `${line.observation.n} 条，计 0 扣分`);
  }
  if (line.code === 'policy' && line.observation.n !== undefined) {
    parts.push(en ? `${line.observation.n} exempt, +0` : `${line.observation.n} 条豁免，计 0 扣分`);
  }
  if (line.code === 'low' || line.code === 'elevated' || line.code === 'heavy') {
    parts.push(
      en
        ? `${line.observation.n ?? 0} flagged (${line.observation.hi ?? 0} high-conf)`
        : `${line.observation.n ?? 0} 个标记（高置信 ${line.observation.hi ?? 0}）`,
    );
  }
  if (line.observation.familyMismatch === 1) {
    parts.push(
      line.code === 'rtc'
        ? en
          ? 'Same-family STUN mismatch scored (cross-family candidate not scored)'
          : '同协议族 STUN 差异计分（跨协议族候选不计分）'
        : en
          ? 'Cross-family STUN (not comparable)'
          : '协议族不同，无法同族对照',
    );
  }
  if (line.disposition === 'merged' && line.mergedInto) {
    parts.push(
      en
        ? `Included in ${formatRuleTitle(line.mergedInto, true)}`
        : `合并计入「${formatRuleTitle(line.mergedInto, false)}」`,
    );
  } else if (line.disposition === 'exempt') {
    const pauseNote = formatSuspendReason(line.suspendReason, en);
    parts.push(
      pauseNote ??
        (SELLER_EXEMPT_HOSTING_CODES.has(line.code)
          ? en ? 'Seller Center exempt (+0)' : '跨境后台豁免（+0）'
          : en ? 'Exempt (+0)' : '豁免 / 参考（+0）'),
    );
  } else if (line.disposition === 'unavailable') {
    parts.push(en ? 'Unavailable (not penalized)' : '暂不可用（不扣分）');
  }
  if (line.sources.length > 0) {
    parts.push(line.sources.join(' + '));
  }
  return parts.join(' · ');
}

export function formatTikTokMrz(
  assessment: Assessment,
  report: Readonly<IpReport>,
  maskIp: boolean,
  atMs: number,
): string {
  const mode = assessment.mode === 'lookup' ? 'LOOKUP' : 'SELF';
  const fit = assessment.score !== null ? String(assessment.score).padStart(3, '0') : 'NA';
  const ip = assessment.purity !== null ? String(assessment.purity).padStart(3, '0') : 'NA';
  const market =
    assessment.mode === 'self'
      ? assessment.market.kind === 'seller'
        ? 'SELLER'
        : assessment.market.kind === 'auto'
          ? `AUTO-${assessment.country.exit ?? 'XX'}`
          : `TARGET-${assessment.country.target ?? 'XX'}`
      : assessment.market.kind === 'none'
        ? 'NONE'
        : `TARGET-${assessment.country.target ?? 'XX'}`;
  const hard =
    assessment.status === 'insufficient' || assessment.status === 'pending'
      ? 'H?'
      : `H${assessment.hard.length}`;
  const rawDisp = formatDisplayIp(report.ip, maskIp);
  const mrzIp = maskIp ? rawDisp.replace(/\*/g, 'X') : rawDisp;
  const cc = assessment.country.exit ?? 'XX';
  const asn = report.asn.asn ? `AS${report.asn.asn}` : 'AS0';
  const d = new Date(atMs);
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `IPQC<<TK<<${mode}<<FIT${fit}<<IP${ip}<<${market}<<${hard}<<${mrzIp}<<${cc}<<${asn}<<${ymd}`;
}

export function formatZoneSummaryLine(
  assessment: Assessment,
  en: boolean,
): string | null {
  if (assessment.mode !== 'self') return null;
  if (assessment.market.kind === 'seller') {
    return en
      ? 'Signing in from your registered region is expected. Store-market comparisons are off.'
      : '从注册地登录跨境后台很常见，本次不按销售市场核对所在地。';
  }
  const z = assessment.zone;
  if (z.basis === 'unknown' || z.deltaMinutes === null) {
    return en ? 'Time zone reference unavailable.' : '暂缺有效参考时区。';
  }
  const refCountry =
    assessment.market.kind === 'manual' ? assessment.country.target : assessment.country.exit;
  const refLabel = zoneRefShortName(z.referenceZone, refCountry, en);
  const bOff = z.browserOffset !== null ? formatOffsetLabel(z.browserOffset) : '—';
  const rOff = z.referenceOffset !== null ? formatOffsetLabel(z.referenceOffset) : '—';
  const gap = formatDiffHours(z.deltaMinutes, en);
  const basisNote =
    z.basis === 'exitZone'
      ? en ? `Ref: ${refLabel} (${rOff})` : `参考 ${refLabel}（${rOff}）`
      : en ? `Nearest ${refCountry ?? ''} ref (${rOff})` : `最近参考 ${refLabel}（${rOff}）`;
  const locPendingSuffix =
    assessment.market.kind === 'manual' && assessment.country.comparison === 'uncertain'
      ? en ? ' · IP location pending' : ' · 出口定位待核'
      : '';
  const clockPendingSuffix = assessment.lines.some(
    (l) => l.code === 'clockGap' && l.disposition === 'counted',
  )
    ? en ? ' · Clock mismatch: time-zone gap pending' : ' · 时钟自相矛盾，时差暂待复核'
    : '';
  const extraSuffix = `${locPendingSuffix}${clockPendingSuffix}`;
  if (z.deltaMinutes === 0) {
    return en
      ? `Same UTC offset (${bOff}) · ${basisNote}${extraSuffix}`
      : `偏移一致 ${bOff} · ${basisNote}${extraSuffix}`;
  }
  if (z.deltaMinutes <= 60) {
    return en
      ? `${gap} gap (within tolerance) · ${bOff} vs ${basisNote}${extraSuffix}`
      : `相差 ${gap}（容差内）· 本机 ${bOff} vs ${basisNote}${extraSuffix}`;
  }
  return en
    ? `${gap} apart · ${bOff} vs ${basisNote}${extraSuffix}`
    : `相差 ${gap} · 本机 ${bOff} vs ${basisNote}${extraSuffix}`;
}

const RULE_GROUP_LABEL: Record<Group, readonly [string, string]> = {
  access: ['网络角色', 'Network role'],
  origin: ['归属定位', 'Origin & geo'],
  reputation: ['信誉名单', 'Reputation'],
  neighbors: ['同段邻居', 'Subnets'],
  market: ['目标市场', 'Market'],
  locale: ['时区与语言', 'Locale'],
  routing: ['跨界通道', 'Routing'],
  clock: ['时钟校验', 'Clock'],
  integrity: ['浏览器特征', 'Browser'],
  reach: ['静态可达', 'Reachability'],
};

export function getApplicableRuleDocs(
  mode: 'self' | 'lookup',
  isSeller: boolean,
  en: boolean,
): Array<{ code: Code; group: string; rule: string; impact: string }> {
  return getResolvedRuleTable(mode, isSeller).map((r) => {
    const groupPair = RULE_GROUP_LABEL[r.group];
    const deltaStr = r.delta === 0 ? '+0' : String(r.delta);
    const capStr = r.cap !== null ? (en ? `, cap ${r.cap}` : `，上限 ${r.cap}`) : en ? ', no cap' : '，无上限';
    const noteStr =
      r.noteKind === 'seller_exempt'
        ? en ? ' (Seller Center exempt)' : '（跨境后台豁免）'
        : r.noteKind === 'self_info'
          ? en ? ' (info only in Self)' : '（本机仅提示）'
          : r.noteKind === 'exempt'
            ? en ? ' (exempt)' : '（豁免）'
            : '';
    return {
      code: r.code,
      group: en ? groupPair[1] : groupPair[0],
      rule: `${formatRuleTitle(r.code, en)}${noteStr}`,
      impact: `${deltaStr}${capStr}`,
    };
  });
}

export function formatResidentialReason(reasonCode: string, status: string, en: boolean): string {
  const entry = RESIDENTIAL_REASONS[reasonCode];
  if (entry) return en ? entry.en : entry.zh;
  if (status === 'pass') return en ? 'Supports residential' : '支持住宅';
  if (status === 'fail') return en ? 'Counter-evidence' : '存在反证';
  return en ? 'Insufficient evidence' : '证据不足';
}
