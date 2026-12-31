import { classifyDualIsp } from '@/lib/ai-page/view-model';
import { countryCodeToEnName, formatPurityGradeEn } from '@/lib/en/formatters';
import type { EnPurityView } from '@/lib/en/purity-en-view';
import {
  getTimezoneOffsetMinutes,
  MULTILINGUAL_COUNTRY_MAP,
} from '@/lib/probes/locale-alignment';
import { countryCodeToZh } from '@/lib/probes/utils';
import { formatDisplayIp, maskIpsInText } from '@/components/ui/theme-tokens';
import {
  classifyListedDnsblZone,
  resolveExemptNoticeKind,
  summarizeLists,
} from '@/lib/tools/address';
import {
  formatDiffHours,
  formatOffsetLabel,
  TARGET_MARKETS,
  type MarketMeta,
} from '@/lib/tiktok/market';
import {
  formatRuleTitle,
  type Assessment,
} from '@/lib/tiktok/rules';
import type {
  EgressEndpointResult,
  FullScanState,
  IpReport,
  ResidentialEvaluationResult,
  ResidentialGateResult,
} from '@/types/ipqc';
import { sanitizeEnOrg, sanitizeEnText, sanitizeReportForEn } from './AddressTool';

export { formatDiffHours, formatOffsetLabel, TARGET_MARKETS, type MarketMeta };
export type TikTokToolId = 'tiktok-ip-check' | 'en/tiktok-ip-check';
export type Tone = 'ok' | 'warn' | 'bad' | 'neutral';

export const SAMPLE_PRESETS: ReadonlyArray<{
  ip: string | null;
  zh: string;
  zhShort: string;
  en: string;
  enShort: string;
}> = [
  { ip: null, zh: '重测本机', zhShort: '重测', en: 'Retest IP', enShort: 'Retest' },
  { ip: '52.95.110.1', zh: '52.95.110.1 AWS', zhShort: 'AWS', en: '52.95.110.1 AWS', enShort: 'AWS' },
  { ip: '146.70.116.1', zh: '146.70.116.1 VPN', zhShort: 'VPN', en: '146.70.116.1 VPN', enShort: 'VPN' },
];

export const RESIDENTIAL_REASONS: Record<string, { zh: string; en: string }> = {
  residential_network: { zh: '住宅宽带网络', en: 'Residential broadband ISP' },
  isp_access_candidate: { zh: '运营商接入网', en: 'ISP access network' },
  datacenter_network: { zh: '机房/数据中心网络', en: 'Datacenter / hosting' },
  subleased_hosting_network: { zh: '运营商子段外租机房', en: 'Subleased hosting range' },
  mobile_network: { zh: '移动蜂窝网络', en: 'Mobile carrier' },
  business_network: { zh: '商业/企业专线', en: 'Business / enterprise' },
  education_network: { zh: '教育/科研网络', en: 'Education network' },
  government_network: { zh: '政府机构网络', en: 'Government network' },
  vpn_exit: { zh: '商业 VPN 出口', en: 'Commercial VPN exit' },
  proxy_exit: { zh: '代理出口网段', en: 'Proxy exit range' },
  tor_exit: { zh: 'Tor 匿名出口', en: 'Tor exit node' },
  warp_exit: { zh: 'Cloudflare WARP 出口', en: 'Cloudflare WARP tunnel' },
  apple_private_relay: { zh: '隐私中继出口', en: 'Privacy relay exit' },
  private_or_bogon: { zh: '内网/保留地址', en: 'Private / reserved range' },
  backbone_transit: { zh: '运营商骨干网', en: 'Carrier backbone' },
  unknown_network: { zh: '网络资料不足', en: 'Network role unavailable' },
  registrant_matches_asn_exact: { zh: '登记方与运营方一致', en: 'Registrant matches operator' },
  registrant_matches_asn_alias: { zh: '登记方与运营方同属一家', en: 'Same ISP group' },
  curated_cloud_hosting_registrant: { zh: '登记方为云厂商/机房', en: 'Cloud / hosting registrant' },
  curated_ip_leasing_registrant: { zh: '登记方为地址租赁商', en: 'IP leasing registrant' },
  registry_not_queried: { zh: '待补查注册局', en: 'RDAP pending' },
  registry_unsupported: { zh: '暂不支持查询', en: 'RDAP unsupported' },
  registry_unavailable: { zh: '暂未取得登记记录', en: 'RDAP unavailable' },
  registry_access_keywords: { zh: '含宽带接入标记', en: 'Broadband access markers' },
  registry_hosting_keywords: { zh: '登记含机房用途词', en: 'Hosting markers in record' },
  registry_no_keyword_match: { zh: '接入用途未明确', en: 'Access type unspecified' },
  ptr_ownership_verified: { zh: '已验证家宽反向域名', en: 'Verified residential PTR' },
  ptr_hosting_suffix: { zh: '指向机房域名后缀', en: 'Hosting domain PTR' },
  ptr_missing: { zh: '未查到 PTR 记录', en: 'No PTR record' },
  ptr_not_queried: { zh: '尚未查询 PTR', en: 'PTR pending' },
  ptr_error: { zh: '反向查询失败', en: 'PTR lookup failed' },
};

export const GATE_NAMES_ZH = ['网络角色', '网段归属', '登记内容', '反向解析'] as const;
export const GATE_NAMES_EN = ['Network role', 'Allocation', 'Registry record', 'Reverse DNS'] as const;

export function sanitizeTamperNoteEn(note: string): string {
  const safe = sanitizeEnText(note);
  if (safe) return safe;
  if (/platform/i.test(note)) {
    return 'navigator.platform differs between main window and clean iframe';
  }
  const asciiLead = note.match(/^[A-Za-z0-9._$()]+/)?.[0];
  if (note.includes('非原生') && asciiLead) {
    return `${asciiLead} is not native code`;
  }
  if (note.includes('原型校验') && asciiLead) {
    return `${asciiLead} prototype check failed`;
  }
  return 'Clean-iframe prototype discrepancy detected';
}

export function sanitizeErrorMessage(raw: unknown, en: boolean): string {
  if (en) {
    if (raw instanceof Error && raw.message) {
      const cleaned = sanitizeEnText(raw.message);
      if (cleaned) return cleaned;
    }
    return 'The lookup did not finish. Check your connection and retry.';
  }
  if (raw instanceof Error && raw.name === 'Error' && raw.message) {
    return raw.message;
  }
  return '这次查询未完成，请检查连接后重试。';
}

export function maskCidr24(cidr: string, maskIp: boolean): string {
  if (!maskIp) return cidr;
  const match = cidr.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(\/\d{1,2})$/);
  if (match) return `${match[1]}.${match[2]}.***.0${match[5]}`;
  return maskIpsInText(cidr, true);
}

const IPV4_OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
const IPV4_CIDR_LOOSE_RE = new RegExp(
  `(?<!\\d)(${IPV4_OCTET})\\.(${IPV4_OCTET})\\.(${IPV4_OCTET})\\.(${IPV4_OCTET}|[xX*]{1,3})(\\/\\d{1,2})(?!\\d)`,
  'g',
);
const IPV4_LOOSE_RE = new RegExp(
  `(?<!\\d)(${IPV4_OCTET})\\.(${IPV4_OCTET})\\.(${IPV4_OCTET})\\.(${IPV4_OCTET})(?!\\d)`,
  'g',
);

/** Masks IPv4/IPv6 addresses and IPv4 CIDR prefixes inside arbitrary display text when maskIp is true. */
export function maskFreeText(text: string, maskIp: boolean): string {
  if (!maskIp || !text) return text;
  const out = text
    .replace(IPV4_CIDR_LOOSE_RE, '$1.$2.***.0$5')
    .replace(IPV4_LOOSE_RE, '$1.$2.***.$4');
  return maskIpsInText(out, true);
}

/**
 * Cleans and strictly masks an organization string BEFORE truncating so truncation can never
 * split an unmasked IPv4/IPv6/CIDR into a reconstructible prefix.
 */
export function formatCompactOrg(
  rawOrg: string | null | undefined,
  en: boolean,
  maskIp: boolean,
  maxLen = 26,
): string | null {
  if (!rawOrg) return null;
  const cleaned = en ? sanitizeEnOrg(rawOrg) : rawOrg;
  if (!cleaned) return null;
  const masked = maskFreeText(cleaned.trim(), maskIp);
  if (!masked) return null;
  if (masked.length <= maxLen) return masked;
  const cut = masked.slice(0, maxLen);
  if (!/\s/.test(masked[maxLen] ?? '')) {
    const lastSpace = cut.lastIndexOf(' ');
    if (lastSpace > 0) return cut.slice(0, lastSpace).trim();
  }
  return cut.trim();
}

/** Formats a residential gate reason consistently with evidence strength (e.g., never asserts VPN exit for backbone ASN). */
export function formatGateReasonForReport(
  gate: ResidentialGateResult,
  report: Readonly<IpReport>,
  en: boolean,
): string {
  if (gate.reasonCode === 'vpn_exit') {
    const kind = report.flags.vpnLabelKind;
    if (kind === 'verified_exit') {
      return en ? 'Verified VPN exit' : '已核实 VPN 出口';
    }
    if (kind === 'server_entry') {
      return en ? 'VPN server entry (exit unverified)' : 'VPN 服务器入口（未核实出口）';
    }
    if (kind === 'external_labeled') {
      return en ? 'External VPN label (exit unverified)' : '外部标注 VPN（未核实出口）';
    }
    if (report.score.breakdown.some((b) => b.id === 'vpn_backbone_asn')) {
      return en ? 'VPN hosting network (exit unverified)' : 'VPN 承载机房网段（未核实出口）';
    }
    return en ? 'VPN-related flag (exit unverified)' : 'VPN 相关标记（未核实出口）';
  }
  const entry = RESIDENTIAL_REASONS[gate.reasonCode];
  if (entry) return en ? entry.en : entry.zh;
  if (gate.status === 'pass') return en ? 'Supports residential' : '支持住宅';
  if (gate.status === 'fail') return en ? 'Counter-evidence' : '存在反证';
  return en ? 'Insufficient evidence' : '证据不足';
}

/** Hard redaction for receipts: ALWAYS masks raw IPv4/IPv6 & /24 prefixes regardless of UI toggle. */
export function redactTextStrictly(text: string): string {
  const out = maskFreeText(text, true);
  return out.replace(IPV4_LOOSE_RE, '$1.$2.***.***');
}

export function buildLookupScanState(report: IpReport): FullScanState {
  return {
    phase: 'complete',
    mode: 'lookup',
    targetIp: report.ip,
    progress: 100,
    whoami: null,
    ipReport: report,
    egress: null,
    webrtc: null,
    dns: null,
    environment: null,
    platforms: { claude: null, chatgpt: null, gemini: null },
    suggestions: [],
    headline: '',
    historyDiff: null,
    feedbackToken: null,
    startedAt: report.queriedAt,
    completedAt: report.queriedAt,
  };
}

export function countPblNotices(
  report: Readonly<IpReport>,
  lists: ReturnType<typeof summarizeLists>,
): number {
  return lists.zones.filter(
    (z) =>
      z.status === 'listed' &&
      classifyListedDnsblZone(z, report) === 'policy_notice' &&
      resolveExemptNoticeKind(z, report) === 'pbl',
  ).length;
}

function scrubReceiptExternal(value: string): string {
  const noCtrl = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const noLinks = noCtrl.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  return redactTextStrictly(noLinks);
}

function extractPrimaryLangBase(lang: string | null | undefined): string | null {
  if (!lang) return null;
  const base = lang.trim().replace(/_/g, '-').split('-')[0]?.toLowerCase();
  return base || null;
}

export interface MarketMatchResult {
  countryTone: Tone;
  countryText: string;
  tzText: string | null;
  tzTone: Tone | null;
  langText: string | null;
  langTone: Tone | null;
}

export function evaluateMarketMatch({
  marketCode,
  exitCountry,
  isSelf,
  browserTz,
  browserLang,
  en,
}: {
  marketCode: string;
  exitCountry: string | null;
  isSelf: boolean;
  browserTz: string | null;
  browserLang: string | null;
  en: boolean;
}): MarketMatchResult | null {
  if (!marketCode) return null;
  const market = TARGET_MARKETS.find((m) => m.code === marketCode);
  if (!market) return null;

  const upperExit = exitCountry?.trim().toUpperCase() || null;
  let countryTone: Tone = 'neutral';
  let countryText = en
    ? `Exit country unknown (target ${market.code})`
    : `出口国未知（目标 ${market.code}）`;
  if (upperExit && upperExit !== 'XX' && upperExit !== 'ZZ' && upperExit !== 'T1') {
    if (upperExit === market.code) {
      countryTone = 'ok';
      countryText = en ? `Exit ${upperExit} = ${market.code}` : `出口 ${upperExit} = ${market.code}`;
    } else {
      countryTone = 'warn';
      countryText = en ? `Exit ${upperExit} ≠ ${market.code}` : `出口 ${upperExit} ≠ ${market.code}`;
    }
  }

  // Lookup mode strictly omits browser timezone delta and language comparison.
  if (!isSelf) {
    return { countryTone, countryText, tzText: null, tzTone: null, langText: null, langTone: null };
  }

  let tzText: string | null = null;
  let tzTone: Tone | null = null;
  if (browserTz) {
    const now = new Date();
    const browserOffset = getTimezoneOffsetMinutes(browserTz, now);
    const targetOffsets = market.timeZones
      .map((tz) => getTimezoneOffsetMinutes(tz, now))
      .filter((v): v is number => v !== null);
    if (browserOffset !== null && targetOffsets.length > 0) {
      const minDelta = Math.min(...targetOffsets.map((t) => Math.abs(browserOffset - t)));
      if (minDelta === 0) {
        tzTone = 'ok';
        tzText = en
          ? `TZ aligned (${formatOffsetLabel(browserOffset)})`
          : `时区偏移一致 ${formatOffsetLabel(browserOffset)}`;
      } else if (minDelta <= 60) {
        tzTone = 'ok';
        tzText = en
          ? `${formatDiffHours(minDelta, true)} gap (within tolerance)`
          : `相差 ${formatDiffHours(minDelta, false)}（容差内）`;
      } else {
        tzTone = 'warn';
        tzText = en
          ? `TZ gap ${formatDiffHours(minDelta, true)}`
          : `时差 ${formatDiffHours(minDelta, false)}`;
      }
    }
  }

  let langText: string | null = null;
  let langTone: Tone | null = null;
  const expectedLangs = MULTILINGUAL_COUNTRY_MAP[market.code] ?? [];
  const baseLang = extractPrimaryLangBase(browserLang);
  if (baseLang && expectedLangs.length > 0) {
    if (expectedLangs.includes(baseLang)) {
      langTone = 'ok';
      langText = en ? `Lang ${browserLang} fits` : `语言 ${browserLang} 匹配`;
    } else {
      langTone = 'neutral';
      langText = en
        ? `Lang ${browserLang} (common: ${expectedLangs.join('/')})`
        : `语言 ${browserLang}（常见 ${expectedLangs.join('/')}）`;
    }
  }

  return { countryTone, countryText, tzText, tzTone, langText, langTone };
}

export function formatResidentialVerdictLabel(
  res: ResidentialEvaluationResult,
  en: boolean,
): { label: string; tone: Tone } {
  if (res.verdict === '真住宅') {
    return { label: en ? 'Verified residential' : '4 关支持住宅', tone: 'ok' };
  }
  if (res.verdict === '不是住宅') {
    return { label: en ? 'Not residential' : '非住宅 / 有反证', tone: 'bad' };
  }
  return { label: en ? 'Unconfirmed' : '无法确认', tone: 'warn' };
}

export function formatDualIspLabel(
  status: ReturnType<typeof classifyDualIsp>,
  en: boolean,
): { label: string; tone: Tone } {
  if (status === 'verified') {
    return { label: en ? 'Dual ISP verified' : '双 ISP 已核实', tone: 'ok' };
  }
  if (status === 'pseudo') {
    return { label: en ? 'Pseudo dual ISP' : '伪双 ISP（外租）', tone: 'bad' };
  }
  return { label: en ? 'Dual ISP inconclusive' : '双 ISP 证据不足', tone: 'neutral' };
}

export function formatCountryLabel(code: string | null | undefined, en: boolean): string {
  if (!code) return en ? 'Unknown' : '未知';
  const upper = code.trim().toUpperCase();
  if (!upper || upper === 'XX' || upper === 'ZZ' || upper === 'T1') {
    return en ? 'Unknown' : '未知';
  }
  return en ? `${upper} (${countryCodeToEnName(upper)})` : `${upper} · ${countryCodeToZh(upper)}`;
}

export function isNeighborDataAvailable(report: IpReport): boolean {
  return (
    report.version === 4 &&
    report.neighbor.level !== 'unknown' &&
    Boolean(report.neighbor.cidr24)
  );
}

export function formatNeighborFact(report: IpReport, en: boolean): string {
  if (report.version === 6) return en ? 'N/A (IPv6)' : 'IPv6 不适用';
  if (!isNeighborDataAvailable(report)) return en ? 'Unavailable' : '暂无数据';
  return en
    ? `${report.neighbor.flaggedCount} flagged in /24`
    : `同 /24 有 ${report.neighbor.flaggedCount} 个被标记`;
}

export function formatNeighborSummary(report: IpReport, en: boolean): string {
  if (report.version === 6) return en ? 'N/A for IPv6' : 'IPv6 不适用';
  if (!isNeighborDataAvailable(report)) return en ? 'Unavailable' : '暂无数据';
  const n = report.neighbor.flaggedCount;
  const hi = report.neighbor.highConfidenceCount;
  return en
    ? `${n} flagged in /24 (${hi} high-conf)`
    : `同 /24 有 ${n} 个地址被标记（高置信 ${hi}）`;
}

export function evaluateBlacklistTone(stats: {
  abuseListed: number;
  answered: number;
  policyNoticeCount: number;
  offlineHits: number;
}): Tone {
  if (stats.abuseListed > 0 || stats.offlineHits > 0) return 'bad';
  if (stats.policyNoticeCount > 0) return 'neutral';
  if (stats.answered >= 2) return 'ok';
  return 'neutral';
}

export function evaluateEnvIntegrityTone(params: {
  loaded: boolean;
  failed: boolean;
  clockSevere: boolean;
  webdriver: boolean;
  headlessCount: number;
  platformMismatch: boolean;
  tamperDetected: boolean;
}): { tone: Tone; summaryZh: string; summaryEn: string } {
  if (params.failed) {
    return {
      tone: 'neutral',
      summaryZh: '本次未检测',
      summaryEn: 'Not checked this run',
    };
  }
  if (!params.loaded) {
    return {
      tone: 'neutral',
      summaryZh: '等待本地检查',
      summaryEn: 'Pending local check',
    };
  }
  const issuesZh: string[] = [];
  const issuesEn: string[] = [];
  if (params.clockSevere) {
    issuesZh.push('Date/Intl 时钟差 >15 分钟');
    issuesEn.push('Date/Intl clock gap >15m');
  }
  if (params.webdriver) {
    issuesZh.push('webdriver 为 true');
    issuesEn.push('webdriver is true');
  }
  if (params.headlessCount > 0) {
    issuesZh.push(`检测到 ${params.headlessCount} 项无头痕迹`);
    issuesEn.push(`${params.headlessCount} headless hint(s)`);
  }
  if (params.platformMismatch) {
    issuesZh.push('平台标识不一致');
    issuesEn.push('Platform mismatch');
  }
  if (params.tamperDetected) {
    issuesZh.push('原型与 iframe 不一致');
    issuesEn.push('Clean-iframe prototype discrepancy');
  }
  if (issuesZh.length > 0) {
    return {
      tone: params.clockSevere || params.tamperDetected || params.webdriver ? 'bad' : 'warn',
      summaryZh: issuesZh.join(' · '),
      summaryEn: issuesEn.join(' · '),
    };
  }
  return {
    tone: 'neutral',
    summaryZh: '未见时钟冲突、自动化或原型篡改',
    summaryEn: 'No clock gap, automation, or prototype mismatch seen',
  };
}

export function formatTiktokProbe(
  ep: EgressEndpointResult | undefined,
  en: boolean,
  isRunning: boolean,
): { text: string; tone: Tone } {
  if (!ep) {
    return {
      text: isRunning
        ? en
          ? 'Probing robots.txt'
          : '探测中…'
        : en
          ? 'Not checked'
          : '本次未检测',
      tone: 'neutral',
    };
  }
  if (ep.reachable) {
    const ms = Math.round(ep.latencyMs);
    return {
      text: en ? `robots.txt · ${ms} ms (no-cors)` : `robots.txt · ${ms} ms（no-cors）`,
      tone: ms > 1500 ? 'warn' : 'ok',
    };
  }
  return {
    text: en ? 'Timed out / blocked' : '超时 / 受阻',
    tone: 'warn',
  };
}

/**
 * Always produces a strictly redacted Markdown receipt (ignores UI show/hide IP toggle).
 * Never echoes raw IPv4/IPv6, unmasked /24 prefixes, or raw Self-mode local TZ/STUN/fingerprint data.
 */
export function buildRedactedMarkdownReceipt({
  report,
  en,
  isLookup,
  targetMarket,
  residentialResult,
  dualIsp,
  enView,
  assessment,
  exportedAt,
  rdapSource,
  rdapCheckedAt,
}: {
  report: IpReport;
  en: boolean;
  isLookup: boolean;
  targetMarket: string;
  residentialResult: ResidentialEvaluationResult;
  dualIsp: ReturnType<typeof classifyDualIsp>;
  enView: EnPurityView | null;
  assessment?: Assessment | null;
  exportedAt?: string;
  rdapSource?: string | null;
  rdapCheckedAt?: string | null;
}): string {
  const safeReport = en ? sanitizeReportForEn(report) : report;
  const maskedIp = formatDisplayIp(safeReport.ip, true);
  const asnOrgRaw = en ? sanitizeEnOrg(safeReport.asn.org) : safeReport.asn.org;
  const asnOrg = asnOrgRaw ? scrubReceiptExternal(asnOrgRaw) : '';
  const asnText =
    [safeReport.asn.asn ? `AS${safeReport.asn.asn}` : null, asnOrg].filter(Boolean).join(' ') ||
    (en ? 'Unknown ASN' : '未知 ASN');

  const scoreVal = safeReport.score.insufficientEvidence ? null : safeReport.score.value;
  const riskVal = scoreVal !== null ? 100 - scoreVal : null;
  const gradeLabel = en
    ? formatPurityGradeEn(safeReport.score.grade).label
    : safeReport.score.label;
  const purityLine =
    scoreVal !== null
      ? en
        ? `${scoreVal}/100 (${gradeLabel}) · Risk Score ${riskVal}/100`
        : `${scoreVal}/100（${gradeLabel}）· 换算风险分 ${riskVal}/100`
      : en
        ? 'Insufficient Evidence (not scored)'
        : '证据不足（暂不强行打分）';

  const fitLine = (() => {
    if (!assessment) return null;
    const hardNote =
      assessment.status === 'insufficient' || assessment.status === 'pending'
        ? ''
        : en
          ? `, ${assessment.hard.length} hard conflict${assessment.hard.length === 1 ? '' : 's'}`
          : `，硬伤 ${assessment.hard.length} 类`;
    if (assessment.score === null) {
      return en
        ? `Not scored (partial or insufficient evidence${hardNote})`
        : `暂不评分（证据不足或部分核对${hardNote}）`;
    }
    const capText =
      assessment.appliedCap !== null
        ? en
          ? `, applied cap ${assessment.appliedCap}`
          : `，生效上限 ${assessment.appliedCap}`
        : '';
    return en
      ? `${assessment.score}/100 (subtotal ${assessment.subtotal ?? 'N/A'}${capText}${hardNote}, scored separately)`
      : `${assessment.score}/100（小计 ${assessment.subtotal ?? '—'}${capText}${hardNote}，独立计算）`;
  })();

  const resLabel = formatResidentialVerdictLabel(residentialResult, en).label;
  const dualLabel = formatDualIspLabel(dualIsp, en).label;
  const gateSummary = Object.values(residentialResult.gates)
    .map((gate, i) => {
      const name = en ? GATE_NAMES_EN[i] : GATE_NAMES_ZH[i];
      const reason = formatGateReasonForReport(gate, safeReport, en);
      return `${name}: ${reason}`;
    })
    .join(' | ');

  const geoAgreeLine = (() => {
    const dbCount = safeReport.geo.sourceCount ?? 0;
    const level =
      safeReport.geo.discrepancyLevel === 'country'
        ? en ? 'Country split' : '国家分歧'
        : safeReport.geo.discrepancyLevel === 'city'
          ? en ? 'City diff' : '城市差异'
          : dbCount >= 2
            ? en ? 'Consistent' : '一致'
            : en ? 'Single / limited source' : '单源 / 有限';
    return en ? `${dbCount} DBs (${level})` : `${dbCount} 库（${level}）`;
  })();

  const rdapLine = (() => {
    const status = rdapCheckedAt ? 'ok' : (safeReport.registry?.status ?? 'unavailable');
    const src =
      rdapSource ??
      (safeReport.registry?.registry && safeReport.registry.registry !== 'unknown'
        ? safeReport.registry.registry.toUpperCase()
        : null);
    const cleanSrc = src ? scrubReceiptExternal(src) : '';
    const statusLabel =
      status === 'ok'
        ? en ? 'queried' : '已取得'
        : status === 'unsupported'
          ? en ? 'unsupported' : '不支持'
          : en ? 'unavailable' : '未取得';
    const timePart = rdapCheckedAt ? ` @ ${new Date(rdapCheckedAt).toISOString()}` : '';
    return `${statusLabel}${cleanSrc ? ` (${cleanSrc})` : ''}${timePart}`;
  })();

  const lists = summarizeLists(safeReport, en);
  const pblCount = countPblNotices(safeReport, lists);
  const cleanDnsbl = lists.zones.filter((z) => z.status === 'clean').length;
  const regCountry = safeReport.nativeCheck.registeredCountry ?? (en ? 'Unknown' : '未知');
  const locCountry = safeReport.nativeCheck.locatedCountry ?? (en ? 'Unknown' : '未知');
  const nativeText =
    safeReport.nativeCheck.status === 'native'
      ? en
        ? `Likely native (${regCountry} = ${locCountry})`
        : `疑似原生（登记 ${regCountry} / 定位 ${locCountry}）`
      : safeReport.nativeCheck.status === 'broadcast'
        ? en
          ? `Broadcast IP (${regCountry} -> ${locCountry})`
          : `广播 IP（登记 ${regCountry} → 定位 ${locCountry}）`
        : en
          ? 'Undetermined'
          : '无法判定';

  const neighborText = formatNeighborSummary(safeReport, en);

  const formatEnTriggerLabel = (raw: string, id: string): string => {
    const redacted = scrubReceiptExternal(raw);
    if (/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u.test(redacted)) {
      return id.replace(/_/g, ' ');
    }
    return sanitizeEnText(redacted) || id.replace(/_/g, ' ');
  };

  const purityTriggers = en
    ? enView
      ? enView.ledgerRows
          .filter((r) => r.delta < 0 || r.cap !== undefined)
          .map(
            (r) =>
              `- ${formatEnTriggerLabel(r.label, r.id)}: ${r.delta}${r.cap !== undefined ? ` (cap ${r.cap})` : ''}`,
          )
      : safeReport.score.breakdown
          .filter((b) => b.delta < 0 || b.cap !== undefined)
          .map(
            (b) =>
              `- ${formatEnTriggerLabel(b.label, b.id)}: ${b.delta}${b.cap !== undefined ? ` (cap ${b.cap})` : ''}`,
          )
    : safeReport.score.breakdown
        .filter((b) => b.delta < 0 || b.cap !== undefined)
        .map(
          (b) =>
            `- ${scrubReceiptExternal(b.label)}: ${b.delta}${b.cap !== undefined ? ` (上限 ${b.cap})` : ''}`,
        );

  const formatFitLineItem = (l: Assessment['lines'][number]): string => {
    const title = formatRuleTitle(l.code, en);
    const scopeTag =
      l.scope === 'local'
        ? en ? 'local' : '本机'
        : en ? 'IP' : 'IP';
    if (l.disposition === 'merged' && l.mergedInto) {
      const targetTitle = formatRuleTitle(l.mergedInto, en);
      return en
        ? `- ${title}: merged into ${targetTitle} [${scopeTag}]`
        : `- ${title}：已合并入「${targetTitle}」[${scopeTag}]`;
    }
    if (l.disposition === 'exempt') {
      const pauseReason =
        l.suspendReason === 'clock'
          ? en ? 'paused: clock conflict' : '时钟矛盾，暂待核'
          : l.suspendReason === 'geo_split'
            ? en ? 'paused: country split' : '国家分歧，暂待核'
            : l.suspendReason === 'location_uncertain'
              ? en ? 'paused: location unverified' : '定位待核，暂停计分'
              : null;
      return en
        ? `- ${title}: +0${pauseReason ? ` (${pauseReason})` : ' exempt'} [${scopeTag}]`
        : `- ${title}：+0${pauseReason ? `（${pauseReason}）` : ' 豁免 / 提示'} [${scopeTag}]`;
    }
    const capText =
      l.effectiveCap !== null
        ? en ? ` (cap ${l.effectiveCap})` : ` (上限 ${l.effectiveCap})`
        : '';
    return `- ${title}: ${l.effectiveDelta}${capText} [${scopeTag}]`;
  };

  const fitHard = assessment
    ? assessment.lines.filter((l) => l.disposition === 'counted' && l.severity === 'hard')
    : [];
  const fitReview = assessment
    ? assessment.lines.filter(
        (l) =>
          (l.disposition === 'counted' && l.severity !== 'hard' && (l.effectiveDelta < 0 || l.effectiveCap !== null)) ||
          (l.disposition === 'note' && (l.code === 'slow' || l.code === 'timeout')),
      )
    : [];
  const fitMerged = assessment
    ? assessment.lines.filter((l) => l.disposition === 'merged' && l.mergedInto)
    : [];
  const fitExempt = assessment
    ? assessment.lines.filter((l) => l.disposition === 'exempt')
    : [];

  const ts = new Date(safeReport.queriedAt).toISOString();
  const expTs = exportedAt ? new Date(exportedAt).toISOString() : ts;
  const freshness = safeReport.dataFreshness.degraded
    ? en ? 'Partial' : '部分来源缺失'
    : safeReport.cacheStatus === 'hit'
      ? en ? 'Cached' : '含缓存'
      : en ? 'Live' : '实时查询';
  const modeLabel = isLookup
    ? en ? 'IP lookup · Residential order' : '指定 IP · 住宅验货'
    : en ? 'Self-check' : '本机排查';
  const sourceUrl = en
    ? 'https://ipqc.cc/en/tiktok-ip-check'
    : 'https://ipqc.cc/tiktok-ip-check';

  const dnsblLine = en
    ? `${lists.abuseListed} listed · ${cleanDnsbl} clean · ${lists.failed} refused/error · ${lists.policyNoticeCount} policy notices (+0${pblCount > 0 ? `, incl. ${pblCount} Spamhaus PBL` : ''}) · offline ${lists.offlineHits} hit / ${lists.offlineUnavailable} unavailable`
    : `${lists.abuseListed} 命中 · ${cleanDnsbl} 未命中 · ${lists.failed} 拒查/超时 · 策略提示 ${lists.policyNoticeCount}（+0${pblCount > 0 ? `，含 Spamhaus PBL ${pblCount}` : ''}）· 离线命中 ${lists.offlineHits} / 不可用 ${lists.offlineUnavailable}`;

  const rawLines = en
    ? [
        `### TikTok Network Receipt (${modeLabel})`,
        `- **Checked / Exported (UTC)**: ${ts} / ${expTs} · ${freshness}`,
        `- **IP / ASN**: \`${maskedIp}\` · ${asnText}`,
        ...(targetMarket ? [`- **Target Market**: ${scrubReceiptExternal(targetMarket)}`] : []),
        ...(fitLine ? [`- **TikTok Fit Score**: ${fitLine}`] : []),
        `- **General IP Purity (separate)**: ${purityLine}`,
        `- **Residential (4 Gates)**: ${resLabel} · ${dualLabel}`,
        `  - ${gateSummary}`,
        `- **RDAP Registry**: ${rdapLine}`,
        `- **Native / Broadcast**: ${nativeText} · Multi-DB geo: ${geoAgreeLine}`,
        `- **Blacklists & DNSBL**: ${dnsblLine}`,
        `- **/24 Neighbors**: ${neighborText}`,
        ...(fitHard.length > 0 ? ['', '**TikTok Hard Conflicts**', ...fitHard.map(formatFitLineItem)] : []),
        ...(fitReview.length > 0 ? ['', '**TikTok Review / Context**', ...fitReview.map(formatFitLineItem)] : []),
        ...(fitMerged.length > 0 ? ['', '**Merged Evidence**', ...fitMerged.map(formatFitLineItem)] : []),
        ...(fitExempt.length > 0 ? ['', '**Exempt / Zero-Penalty Notices**', ...fitExempt.map(formatFitLineItem)] : []),
        ...(purityTriggers.length > 0 ? ['', '**General Purity Triggers**', ...purityTriggers] : []),
        '',
        ...(!isLookup
          ? ['> Self-check includes local observations (no raw TZ, language, resolver, STUN, or fingerprint exported). These do not establish a supplier issue.']
          : []),
        `> Public network observations only. No proof of exclusivity, account status, or distribution. Source: [ipqc.cc](${sourceUrl})`,
      ]
    : [
        `### TikTok 线路验收单（${modeLabel}）`,
        `- **查询 / 导出 (UTC)**：${ts} / ${expTs} · ${freshness}`,
        `- **IP / ASN**：\`${maskedIp}\` · ${asnText}`,
        ...(targetMarket ? [`- **目标市场**：${scrubReceiptExternal(targetMarket)}`] : []),
        ...(fitLine ? [`- **TikTok 场景适配**：${fitLine}`] : []),
        `- **通用 IP 纯净度（独立计算）**：${purityLine}`,
        `- **住宅与双 ISP**：${resLabel} · ${dualLabel}`,
        `  - ${gateSummary}`,
        `- **RDAP 登记核验**：${rdapLine}`,
        `- **原生 / 广播**：${nativeText} · 多库定位：${geoAgreeLine}`,
        `- **黑名单与 DNSBL**：${dnsblLine}`,
        `- **/24 邻居背景**：${neighborText}`,
        ...(fitHard.length > 0 ? ['', '**场景硬伤**', ...fitHard.map(formatFitLineItem)] : []),
        ...(fitReview.length > 0 ? ['', '**复核与参考项**', ...fitReview.map(formatFitLineItem)] : []),
        ...(fitMerged.length > 0 ? ['', '**已合并项**', ...fitMerged.map(formatFitLineItem)] : []),
        ...(fitExempt.length > 0 ? ['', '**豁免与零扣分提示**', ...fitExempt.map(formatFitLineItem)] : []),
        ...(purityTriggers.length > 0 ? ['', '**通用纯净度触发项**', ...purityTriggers] : []),
        '',
        ...(!isLookup
          ? ['> 本机排查含本机观察（未导出原始时区、语言、解析器、STUN 或指纹值），不能单独作为线路交付反证。']
          : []),
        `> 依据本次公开网络观测，不能证明独享、账号状态或流量结果。出处：[ipqc.cc](${sourceUrl})`,
      ];

  const joined = rawLines.join('\n');
  const scrubbed = redactTextStrictly(joined);
  return scrubbed.split(safeReport.ip).join(maskedIp);
}
