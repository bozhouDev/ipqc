/**
 * 纯净度首页「IP 身份页」视图模型
 *
 * 把一次扫描的原始结果整理成首屏要展示的四块：
 * 1. 身份页：一句结论 + 六条固定事实（顺序永远不变，每条带覆盖数）+ 机读行
 * 2. 出口一览：国外站 / 国内站 / IPv6 各看到哪个地址
 * 3. 本机环境四格：WebRTC / DNS / IPv6 / 时区与语言
 * 4. 扣分账单
 *
 * 颜色只有四种含义：ok 正常且证据够、warn 留意、bad 风险、neutral 中性信息或证据少。
 * 只有 1 个来源的"未发现"不能标绿，避免满屏绿色把机房 IP 包装成没事。
 */
import { assessSplitRouting, type SplitRoutingAssessment } from '@/lib/probes/split-routing';
import { getObservedIpv6Detail } from '@/lib/probes/egress';
import {
  getDirectBlacklistHitCount,
  isExternalAbuseOnly,
} from '@/lib/purity/blacklist-fact';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  maskIpsInText,
} from '@/components/ui/theme-tokens';
import type { ExtendedFullScanState } from '@/lib/probes/orchestrator';
import type { FullScanState, IpReport, ScoreBreakdownItem } from '@/types/ipqc';

export type ViewTone = 'ok' | 'warn' | 'bad' | 'neutral';

/** 六条固定事实的键，顺序即展示顺序 */
export type FactKey = 'network' | 'native' | 'blacklist' | 'geo' | 'anonymizer' | 'neighbor';

export interface PurityFact {
  key: FactKey;
  label: string;
  value: string;
  tone: ViewTone;
}

export interface PurityExit {
  key: 'main' | 'domestic' | 'ipv6' | 'all' | 'secondary';
  label: string;
  /** 原始地址（复制、查这个地址时用）；探测中为 null */
  ip: string | null;
  /** 展示用地址：打码后或压缩过的 IPv6 */
  display: string | null;
  note: string;
  tone: 'normal' | 'bad' | 'pending';
  /** 国旗（如 🇺🇸 / 🇨🇳），识别到国家时附在 IP 旁 */
  flag?: string | null;
  /** 地区与运营商简述（如 "美国 · 洛杉矶 · IT7 Networks"），已过滤任何 IP */
  meta?: string | null;
}

export interface PurityEnvCell {
  key: 'webrtc' | 'dns' | 'ipv6' | 'locale';
  label: string;
  tone: ViewTone | 'pending';
  text: string;
}

export interface PurityBillRow {
  label: string;
  /** 展示用分值：−15 / 封顶 78 */
  value: string;
  tone: ViewTone;
}

export interface PurityView {
  /** 一句话结论（只说 IP 本身）；证据不足或还没出结果时为 null */
  verdict: string | null;
  facts: PurityFact[];
  /** 出口一览；查指定 IP 时为空数组 */
  exits: PurityExit[];
  /** 本机环境四格；查指定 IP 时为空数组 */
  env: PurityEnvCell[];
  envSummary: { tone: ViewTone | 'pending'; text: string } | null;
  bill: { rows: PurityBillRow[]; total: number | null } | null;
  /** 截图指纹：IPQC<<ip<<US<<AS25820<<DC<BCAST<CA<<BL0/11<<072<<<<<<20261210 */
  mrz: string | null;
  /** 已核验项数与独立源数 */
  checkedCount: number;
  sourceCount: number;
  split: SplitRoutingAssessment | null;
}

/** 六条事实的固定标签（骨架屏和正式结果共用，顺序不变） */
export const FACT_LABELS: ReadonlyArray<{ key: FactKey; label: string }> = [
  { key: 'network', label: '网络类型' },
  { key: 'native', label: '原生 / 广播' },
  { key: 'blacklist', label: '黑名单' },
  { key: 'geo', label: '多库定位' },
  { key: 'anonymizer', label: '代理 / VPN / Tor 标记' },
  { key: 'neighbor', label: '同网段邻居' },
];

/** 生成视图时的选项 */
export interface PurityViewOptions {
  /** 页面是否处于打码状态：所有地址（含机读行和说明文字里的地址）都要脱敏 */
  maskIp?: boolean;
  /** 机读行日期；默认取本次检测完成时间，没有再取开始时间，最后才用当前时间 */
  now?: Date;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

/** 国家代码 → 中文名（复用全站映射表；空值返回空串） */
export function countryZh(code: string | null | undefined): string {
  return code ? countryCodeToZhName(code) : '';
}

/** 把长机构名压成短名：去掉括号、常见公司后缀 */
export function shortOrg(org: string | null | undefined): string {
  if (!org) return '';
  return org
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\b(Inc\.?|LLC|Ltd\.?|Limited|Co\.?|Corporation|Corp\.?|GmbH|B\.V\.|S\.A\.)\b/gi, '')
    .replace(/[,.]+\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 从扣分项里找某个 id */
function hasItem(report: IpReport, ids: string[]): ScoreBreakdownItem | undefined {
  return report.score.breakdown.find((b) => ids.includes(b.id));
}

/** IPv6 显示时压缩中段，保留前两组和最后一组 */
export function compactIpv6(ip: string): string {
  if (!ip.includes(':')) return ip;
  const parts = ip.split(':');
  if (parts.length <= 4) return ip;
  return `${parts[0]}:${parts[1]}:…:${parts[parts.length - 1]}`;
}

/* ------------------------------------------------------------------ */
/* 身份页：六条事实                                                    */
/* ------------------------------------------------------------------ */

/** 网络类型的短名词（用于结论句和事实行） */
function typeNoun(report: IpReport): string {
  if (report.ipTypeReasonCode === 'backbone_transit') return '骨干网';
  switch (report.ipType) {
    case 'residential':
      return '家宽';
    case 'isp_unverified':
      return '运营商网络';
    case 'mobile':
      return '移动网络';
    case 'datacenter':
      return '机房';
    case 'business':
      return '商业宽带';
    case 'education':
      return '教育网';
    case 'government':
      return '政府机构';
    default:
      return '';
  }
}

/** 机构提示：机房优先用云厂商名，其余用 ASN 机构短名 */
function orgHint(report: IpReport): string {
  return shortOrg(report.flags.cloudProvider || report.asn.org);
}

/** 网络类型事实 */
function networkFact(report: IpReport): PurityFact {
  if (report.flags.infrastructureKind) {
    return { key: 'network', label: '网络类型', value: report.flags.infrastructureKind === 'public_dns' ? '公共 DNS · Anycast' : 'Anycast / CDN', tone: 'neutral' };
  }
  if (report.ipTypeReasonCode === 'curated_leasing_entity') {
    const entity = shortOrg(report.flags.curatedLeasingEntityName || orgHint(report));
    return {
      key: 'network',
      label: '网络类型',
      value: entity ? `运营商网络 · 疑似转租（${entity}）` : '运营商网络 · 疑似转租',
      tone: 'warn',
    };
  }
  if (report.ipTypeReasonCode === 'asn_drop_unverified') {
    return {
      key: 'network',
      label: '网络类型',
      value: '运营商网络 · 未确认家宽',
      tone: 'warn',
    };
  }
  const noun = typeNoun(report) || '未知类型';
  const isVps = Boolean(hasItem(report, ['high_turnover_vps']));
  const subleaseStatus = report.subleaseInfo?.status;
  const isSubleasedHosting =
    Boolean(hasItem(report, ['subleased_hosting'])) ||
    subleaseStatus === 'subleased_hosting' ||
    (Boolean(report.flags.isSubleased) && subleaseStatus !== 'subleased_org');
  const isSubleasedOrg = subleaseStatus === 'subleased_org';
  const suffix = isVps
    ? '公共 VPS 段'
    : isSubleasedHosting
      ? '外租托管段'
      : isSubleasedOrg
        ? '子段外租'
        : orgHint(report);
  const value = suffix ? `${noun} · ${suffix}` : noun;
  let tone: ViewTone = 'neutral';
  if (report.ipType === 'residential' || report.ipType === 'mobile') tone = 'ok';
  else if (report.ipType === 'datacenter' || isSubleasedHosting) tone = 'warn';
  return { key: 'network', label: '网络类型', value, tone };
}

/** 原生 / 广播事实 */
function nativeFact(report: IpReport): PurityFact {
  const n = report.nativeCheck;
  if (n.status === 'native') {
    return { key: 'native', label: '原生 / 广播', value: `原生 · ${n.registeredCountry ?? n.locatedCountry ?? ''}`.replace(/ · $/, ''), tone: 'ok' };
  }
  if (n.status === 'broadcast') {
    return {
      key: 'native',
      label: '原生 / 广播',
      value: `广播 · ${n.registeredCountry ?? '?'} → ${n.locatedCountry ?? '?'}`,
      tone: 'warn',
    };
  }
  return { key: 'native', label: '原生 / 广播', value: '无法判定', tone: 'neutral' };
}

/** 黑名单事实：带"查了几家" */
function blacklistFact(report: IpReport): PurityFact {
  const f = report.flags;
  const externalAbuseOnly = isExternalAbuseOnly(report);
  const hits = getDirectBlacklistHitCount(report);
  const stats = report.dnsblStats;
  const checked = stats?.succeeded ?? 0;
  if (f.isTor) {
    return { key: 'blacklist', label: '黑名单', value: hits > 0 ? `Tor 出口 · ${hits} 类命中` : 'Tor 出口名单', tone: 'bad' };
  }
  if (hits > 0) {
    return { key: 'blacklist', label: '黑名单', value: checked > 0 ? `${checked} 家 · ${hits} 类命中` : `${hits} 类命中`, tone: 'bad' };
  }
  if (externalAbuseOnly) {
    return { key: 'blacklist', label: '黑名单', value: '外部源标滥用（黑名单未上榜）', tone: 'warn' };
  }
  if (stats?.listed && hits === 0) {
    return { key: 'blacklist', label: '黑名单', value: `${stats.listed} 项记录 · 未扣分`, tone: 'neutral' };
  }
  if (checked >= 3) {
    return { key: 'blacklist', label: '黑名单', value: `${checked} 家 · 0 命中`, tone: 'ok' };
  }
  return { key: 'blacklist', label: '黑名单', value: checked > 0 ? `${checked} 家 · 0 命中` : '离线名单 · 未命中', tone: 'neutral' };
}

/** 多库定位事实 */
function geoFact(report: IpReport): PurityFact {
  const count = report.geo.sourceCount ?? report.geo.sources.length;
  const level = report.geo.discrepancyLevel ?? (report.geo.hasDiscrepancy ? 'country' : 'none');
  if (count <= 1) return { key: 'geo', label: '多库定位', value: '仅 1 个地理源', tone: 'neutral' };
  if (level === 'country') return { key: 'geo', label: '多库定位', value: '国家定位有分歧', tone: 'warn' };
  if (level === 'city') return { key: 'geo', label: '多库定位', value: `${count} 库 · 城市有差异`, tone: 'neutral' };
  return { key: 'geo', label: '多库定位', value: `${count} 库一致`, tone: 'ok' };
}

/** 代理 / VPN / Tor 标记事实：优先复用 report.anonymousNetwork 统一口径，外部源少于 2 个时不标绿 */
function anonymizerFact(report: IpReport): PurityFact {
  const f = report.flags;
  const n = report.externalConsensus?.succeededSources ?? 0;
  const label = '代理 / VPN / Tor 标记';
  const cover = n > 0 ? `${n} 源 · ` : '';

  if (report.anonymousNetwork) {
    const anon = report.anonymousNetwork;
    if (anon.overallState === 'hit') {
      if (f.isTor) return { key: 'anonymizer', label, value: `${cover}Tor 出口`, tone: 'bad' };
      if (f.isProxy || f.isBotProxy) {
        return { key: 'anonymizer', label, value: `${cover}${anon.headline}`, tone: 'bad' };
      }
      if (f.isVpn || f.isWarp) {
        return { key: 'anonymizer', label, value: anon.headline, tone: 'warn' };
      }
      return { key: 'anonymizer', label, value: anon.headline, tone: 'warn' };
    }
    if (anon.overallState === 'hint_only') {
      return { key: 'anonymizer', label, value: anon.headline, tone: 'warn' };
    }
    if (anon.overallState === 'partial_unavailable') {
      return { key: 'anonymizer', label, value: anon.headline || '部分来源本次未查询', tone: 'neutral' };
    }
    // clean：所有启用且适用来源均查完未命中；仍遵守外部源 < 2 不标绿
    if (n === 0) return { key: 'anonymizer', label, value: '未发现 Tor / VPN / 代理', tone: 'neutral' };
    return {
      key: 'anonymizer',
      label,
      value: `${n} 源 · 未发现 Tor / VPN / 代理`,
      tone: n >= 2 ? 'ok' : 'neutral',
    };
  }

  if (f.isTor) return { key: 'anonymizer', label, value: `${cover}Tor 出口`, tone: 'bad' };
  if (f.isProxy || f.isBotProxy) return { key: 'anonymizer', label, value: `${cover}代理标记`, tone: 'bad' };
  if (f.isVpn || f.isWarp) return { key: 'anonymizer', label, value: `${cover}${f.isWarp ? 'WARP 隧道' : 'VPN 标记'}`, tone: 'warn' };
  if (f.isResidentialProxy) return { key: 'anonymizer', label, value: `${cover}住宅代理池信号`, tone: 'warn' };
  if (
    report.dataFreshness.degraded ||
    report.externalConsensus?.sources.some((s) => s.status === 'unavailable')
  ) {
    return { key: 'anonymizer', label, value: '部分来源本次未查询', tone: 'neutral' };
  }
  if (n === 0) return { key: 'anonymizer', label, value: '离线名单 · 未发现', tone: 'neutral' };
  return { key: 'anonymizer', label, value: `${n} 源 · 未发现`, tone: n >= 2 ? 'ok' : 'neutral' };
}

/** 同网段邻居事实 */
function neighborFact(report: IpReport): PurityFact {
  const nb = report.neighbor;
  const label = '同网段邻居';
  if (nb.level === 'unknown' || !nb.cidr24) return { key: 'neighbor', label, value: '暂无数据', tone: 'neutral' };
  const value = `${nb.flaggedCount} / 256 被标记`;
  if (nb.level === 'heavy' || nb.level === 'elevated') return { key: 'neighbor', label, value, tone: 'bad' };
  if (nb.level === 'low') return { key: 'neighbor', label, value, tone: 'warn' };
  return { key: 'neighbor', label, value, tone: 'ok' };
}

/** 六条固定事实（顺序永远不变） */
export function buildFacts(report: IpReport): PurityFact[] {
  return [
    networkFact(report),
    nativeFact(report),
    blacklistFact(report),
    geoFact(report),
    anonymizerFact(report),
    neighborFact(report),
  ];
}

/* ------------------------------------------------------------------ */
/* 一句话结论：只说 IP 本身                                            */
/* ------------------------------------------------------------------ */

export function buildVerdict(report: IpReport): string | null {
  if (report.isPrivate) return null;
  if (report.score.value === null || report.score.insufficientEvidence) {
    return '这个地址可用证据不足，暂不出总分。';
  }
  if (report.flags.infrastructureKind) {
    const role = report.flags.infrastructureKind === 'public_dns' ? '公共 DNS 解析服务' : 'Anycast / CDN 共享基础设施';
    return `这是${role}。各地可能接入不同节点，定位库中的城市无法据此判断实际使用者的位置。`;
  }
  const country = countryZh(report.geo.primary.countryCode);
  const noun = typeNoun(report);
  const hint = orgHint(report);
  const isVps = Boolean(hasItem(report, ['high_turnover_vps']));
  const vpsTail = isVps ? `${hint && /[A-Za-z0-9]$/.test(hint) ? ' ' : ''}公共 VPS 段` : '';
  const subject =
    `${country}${noun ? noun : ''} IP` + (hint || isVps ? `（${hint}${vpsTail}）` : '');

  const f = report.flags;
  const externalAbuseOnly = isExternalAbuseOnly(report);
  const hits = getDirectBlacklistHitCount(report);
  const clauses: string[] = [];
  if (f.isTor) clauses.push(hits > 0 ? `命中公开 Tor 出口名单和 ${hits} 类黑名单` : '命中公开 Tor 出口名单');
  else if (hits > 0) clauses.push(`命中 ${hits} 类黑名单`);
  else if (externalAbuseOnly) clauses.push('外部源标滥用（黑名单未上榜）');
  else if (report.dnsblStats?.listed) clauses.push('有未计入扣分的名单记录');
  else if (!report.dnsblStats?.succeeded) clauses.push('实时名单暂未核实');
  else if (report.dnsblStats.failed) clauses.push('已查名单未见命中，部分未响应');
  else clauses.push('黑名单干净');

  if (report.neighbor.level === 'heavy' || report.neighbor.level === 'elevated') clauses.push('同网段污染较重');

  const n = report.nativeCheck;
  if (n.status === 'broadcast' && n.registeredCountry && n.locatedCountry) {
    clauses.push(`登记在${countryZh(n.registeredCountry)}、定位在${countryZh(n.locatedCountry)}`);
  } else if (n.status === 'native') {
    clauses.push('原生登记');
  }

  const score = report.score.value;
  if (score < 30) clauses.push('风险极高');

  return `${subject}，${clauses.join('，')}。`;
}

/* ------------------------------------------------------------------ */
/* 扣分账单与机读行                                                    */
/* ------------------------------------------------------------------ */

/** 扣分账单：起始分 + 每条扣分 / 封顶 */
export function buildBill(report: IpReport): PurityView['bill'] {
  if (report.score.value === null) return null;
  const rows: PurityBillRow[] = [{ label: '起始', value: String(report.score.baseScore ?? 100), tone: 'neutral' }];
  for (const b of report.score.breakdown) {
    if (b.delta === 0 && typeof b.cap !== 'number') continue;
    const parts: string[] = [];
    if (b.delta !== 0) parts.push(`−${Math.abs(b.delta)}`);
    if (typeof b.cap === 'number') parts.push(`封顶 ${b.cap}`);
    rows.push({
      label: b.label,
      value: parts.join(' · '),
      tone: b.severity === 'critical' || b.severity === 'high' ? 'bad' : 'warn',
    });
  }
  return { rows, total: report.score.value };
}

/** 网络类型的机读代码 */
function typeCode(report: IpReport): string {
  if (report.ipTypeReasonCode === 'backbone_transit') return 'BB';
  const map: Record<string, string> = {
    residential: 'RES', isp_unverified: 'ISP', mobile: 'MOB', datacenter: 'DC',
    business: 'BIZ', education: 'EDU', government: 'GOV',
  };
  return map[report.ipType] ?? 'UNK';
}

/** 机读行：截图之间一眼比对的"指纹" */
export function buildMrz(report: IpReport, displayIp: string, date: Date): string | null {
  if (report.score.value === null) return null;
  const cc = report.geo.primary.countryCode ?? 'XX';
  const asn = report.asn.asn ? `AS${report.asn.asn}` : 'AS0';
  const n = report.nativeCheck;
  const native = n.status === 'native' ? 'NATIVE' : n.status === 'broadcast' ? 'BCAST' : 'UNK';
  const reg = n.registeredCountry ?? cc;
  const bl = `BL${getDirectBlacklistHitCount(report)}/${report.dnsblStats?.succeeded ?? 0}${report.flags.isTor ? '<TOR' : ''}`;
  const score = String(report.score.value).padStart(3, '0');
  const ymd = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  return `IPQC<<${displayIp}<<${cc}<<${asn}<<${typeCode(report)}<${native}<${reg}<<${bl}<<${score}<<<<<<${ymd}`;
}

/* ------------------------------------------------------------------ */
/* 出口一览与本机环境                                                  */
/* ------------------------------------------------------------------ */

/** 地址展示：打码时用全站统一的脱敏格式，不打码时 IPv6 压缩中段 */
function showIp(ip: string, maskIp: boolean): string {
  return maskIp ? formatDisplayIp(ip, true) : compactIpv6(ip);
}

/** 清洗国内出口附注（如 ipip.net 的 "中国 北京 北京 联通" → "北京 · 联通"；短语如 "网易 CDN 回显" 原样保留） */
function formatDomesticMeta(rawNote: string | null | undefined, maskIp: boolean): string {
  if (!rawNote) return '中国大陆';
  const safe = maskIpsInText(rawNote, maskIp).trim();
  if (!safe) return '中国大陆';
  if (!safe.startsWith('中国')) return safe;
  const tokens = safe.split(/\s+/).filter(Boolean);
  const deduped: string[] = [];
  for (const tok of tokens) {
    if (tok === '中国') continue;
    if (deduped[deduped.length - 1] !== tok) deduped.push(tok);
  }
  return deduped.length > 0 ? deduped.join(' · ') : '中国大陆';
}

/** 压缩过长的城市括号副名（如 "Los Angeles (Downtown Los Angeles)" → "Los Angeles"） */
function shortCity(city: string | null | undefined): string {
  if (!city) return '';
  return city.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** 拼主出口地区与运营商简述 */
function formatReportExitMeta(report: IpReport | null | undefined): {
  flag: string | null;
  meta: string | null;
} {
  if (!report) return { flag: null, meta: null };
  const cc = report.geo.primary.countryCode;
  const flag = cc ? countryCodeToFlag(cc) : null;
  const country = report.geo.primary.countryName || countryZh(cc);
  const place = [country, shortCity(report.geo.primary.city || report.geo.primary.region)]
    .filter(Boolean)
    .join(' · ');
  const org = orgHint(report);
  const meta = [place, org].filter(Boolean).join(' · ') || null;
  return { flag, meta };
}

/**
 * 出口一览：按"谁看得到"分组
 * 只用已通过私网拦截的 report.ip 作主出口，不回退 whoami，避免本地开发时露出 127.0.0.1
 */
function buildExits(
  state: FullScanState,
  report: IpReport | null,
  split: SplitRoutingAssessment | null,
  maskIp: boolean,
): PurityExit[] {
  const mainIp = report?.ip ?? null;
  const egress = state.egress?.data ?? null;
  const egressDone = Boolean(state.egress && state.egress.status !== 'running' && state.egress.status !== 'idle');
  if (!mainIp) return [];
  const mainMeta = formatReportExitMeta(report);
  const row = (
    key: PurityExit['key'],
    label: string,
    ip: string,
    note: string,
    tone: PurityExit['tone'] = 'normal',
    extra?: { flag?: string | null; meta?: string | null },
  ): PurityExit => ({
    key,
    label,
    ip,
    display: showIp(ip, maskIp),
    note,
    tone,
    ...(extra?.flag ? { flag: extra.flag } : {}),
    ...(extra?.meta ? { meta: extra.meta } : {}),
  });

  // 多站分流还在跑：主出口先亮，另外两行显示探测中
  if (!egressDone || !split) {
    return [
      row('main', '国外网站', mainIp, '本页评分', 'normal', mainMeta),
      { key: 'domestic', label: '国内网站', ip: null, display: null, note: '', tone: 'pending' },
      { key: 'ipv6', label: 'IPv6', ip: null, display: null, note: '', tone: 'pending' },
    ];
  }

  const rows: PurityExit[] = [];
  const hasSplit = Boolean(split.domesticIpv4);
  rows.push(
    hasSplit
      ? row('main', '国外网站', mainIp, '本页评分', 'normal', mainMeta)
      : row('all', '所有网站', mainIp, '未分流', 'normal', mainMeta),
  );
  if (split.domesticIpv4) {
    const cnEp = egress?.endpoints.find((e) => e.id === 'china' || e.category === 'china');
    const cnCode = cnEp?.country || 'CN';
    rows.push(
      row('domestic', '国内网站', split.domesticIpv4, '国内直连', 'normal', {
        flag: countryCodeToFlag(cnCode),
        meta: formatDomesticMeta(cnEp?.note, maskIp),
      }),
    );
  }

  // IPv6：跨界标红；主出口本身就是这个 IPv6 时不重复列
  const v6 = egress ? getObservedIpv6Detail(egress, report?.geo.primary.countryCode ?? null) : null;
  if (v6?.ip && v6.ip !== mainIp) {
    const v6Extra = {
      flag: v6.countryCode ? countryCodeToFlag(v6.countryCode) : null,
      meta:
        [countryZh(v6.countryCode), v6.providerHint].filter(Boolean).join(' · ') || null,
    };
    if (split.ipv6 === 'cross_border') {
      rows.push(row('ipv6', '国外 IPv6', v6.ip, '跨界', 'bad', v6Extra));
    } else if (v6.scope === 'domestic_only') {
      rows.push(row('ipv6', 'IPv6', v6.ip, '仅国内站', 'normal', v6Extra));
    } else {
      rows.push(row('ipv6', 'IPv6', v6.ip, '双栈', 'normal', v6Extra));
    }
  }

  // 另一协议栈出口（主出口是 IPv6 时常见 IPv4 在这里）：前面没列过才补上
  const sec = (state as ExtendedFullScanState).secondaryStack ?? null;
  if (sec?.ip && !rows.some((r) => r.ip === sec.ip)) {
    const secMeta = formatReportExitMeta(sec.report);
    rows.push(
      row(
        'secondary',
        `IPv${sec.version}`,
        sec.ip,
        sec.scope === 'domestic_only' ? '仅国内站' : '另一协议栈',
        'normal',
        secMeta,
      ),
    );
  }
  return rows;
}

/** 探测是否已结束（成功或失败都算结束） */
function settled(p: { status: string } | null | undefined): boolean {
  return Boolean(p && p.status !== 'running' && p.status !== 'idle');
}

/** 本机环境四格 + 底部一句汇总 */
function buildEnv(
  state: FullScanState,
  report: IpReport | null,
  split: SplitRoutingAssessment | null,
  maskIp: boolean,
): { cells: PurityEnvCell[]; summary: PurityView['envSummary'] } {
  const mainIp = report?.ip ?? '';
  const ip = (raw: string) => showIp(raw, maskIp);
  const cells: PurityEnvCell[] = [];
  // 整体扫描已结束：没跑的探测显示"本次未检测"，不再显示检测中
  const scanDone = state.phase === 'complete' || state.phase === 'error';
  const waiting = (key: PurityEnvCell['key'], label: string): PurityEnvCell =>
    scanDone
      ? { key, label, tone: 'neutral', text: '本次未检测' }
      : { key, label, tone: 'pending', text: '检测中…' };

  // ---- WebRTC ----
  const wr = state.webrtc?.data ?? null;
  if (!settled(state.webrtc)) {
    cells.push(waiting('webrtc', 'WebRTC'));
  } else if (!wr) {
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'neutral', text: '浏览器没有返回结果' });
  } else if (split?.webrtc === 'cross_border' || wr.status === 'critical') {
    const seen = (wr.globalStunIps.filter((a) => a !== mainIp).length > 0 ? wr.globalStunIps.filter((a) => a !== mainIp) : wr.leakedIps).map(ip).join('、');
    const familySuffix = wr.protocolFamilyMismatch ? '（协议族不同，未直接比对）' : '';
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'bad', text: `国外 STUN 看到 ${seen}${familySuffix}` });
  } else if (wr.noticeReason === 'empty_http_exit_list') {
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'neutral', text: '本次尚无可比对的 HTTP 出口地址' });
  } else if (wr.noticeReason === 'exit_in_cn_no_split_compare') {
    cells.push({
      key: 'webrtc',
      label: 'WebRTC',
      tone: 'neutral',
      text: wr.protocolFamilyMismatch
        ? '出口在中国大陆，不做国内外分流比对（协议族不同，未直接比对）'
        : '出口在中国大陆，不做国内外分流比对',
    });
  } else if (wr.noticeReason === 'protocol_family_mismatch') {
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'warn', text: 'STUN 与 HTTP 出口协议族不同，未直接比对' });
  } else if (wr.noticeReason === 'domestic_stun_no_global_response') {
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'warn', text: '国内 STUN 看到另一公网地址；国外节点无返回，无法对照' });
  } else if (wr.noticeReason === 'domestic_stun_with_global_match' || split?.webrtc === 'expected_split') {
    const mainHint = mainIp ? `本次测的国外节点看到 ${ip(mainIp)}` : '本次测的国外节点与出口一致';
    const familySuffix = wr.protocolFamilyMismatch ? '（含协议族不同地址，未直接比对）' : '';
    cells.push({
      key: 'webrtc',
      label: 'WebRTC',
      tone: 'ok',
      text: `${mainHint}；国内 STUN 走直连，符合分流${familySuffix}`,
    });
  } else if (split?.webrtc === 'unproven') {
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'warn', text: '国内 STUN 看到另一公网地址；国外节点无返回，无法对照' });
  } else if (wr.status === 'unknown' && wr.unknownReason) {
    const unknownTextMap: Record<NonNullable<typeof wr.unknownReason>, string> = {
      webrtc_disabled: '浏览器已禁用或不支持 WebRTC，无法判定',
      mdns_only: '仅检测到 mDNS 隐藏候选地址，无法判定',
      private_only: '仅检测到内网候选地址，无法判定',
      all_timeout: 'STUN 探测全部超时，无法判定',
      error: 'WebRTC 探测异常，无法判定',
    };
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'neutral', text: unknownTextMap[wr.unknownReason] });
  } else if (wr.hasMdnsOnly) {
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'ok', text: '只暴露 mDNS 主机名，未暴露公网地址' });
  } else if (wr.protocolFamilyMismatch) {
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'warn', text: '协议族不同，未直接比对' });
  } else {
    cells.push({ key: 'webrtc', label: 'WebRTC', tone: 'ok', text: '没有暴露额外公网地址' });
  }

  // ---- DNS ----
  const dns = state.dns?.data ?? null;
  if (!settled(state.dns)) {
    cells.push(waiting('dns', 'DNS'));
  } else if (!dns || dns.resolvers.length === 0) {
    cells.push({ key: 'dns', label: 'DNS', tone: 'neutral', text: '没有拿到解析服务器' });
  } else if (dns.status === 'critical' || dns.status === 'risk') {
    cells.push({ key: 'dns', label: 'DNS', tone: 'bad', text: maskIpsInText(dns.conclusion, maskIp) });
  } else if (dns.cnLeakScope === 'mixed_split') {
    cells.push({
      key: 'dns',
      label: 'DNS',
      tone: 'warn',
      text: '混合解析（同时含海外与国内 DNS）',
    });
  } else {
    const countries = [...new Set(dns.resolvers.map((r) => countryZh(r.country)).filter(Boolean))];
    const isps = [...new Set(dns.resolvers.map((r) => shortOrg(r.isp)).filter(Boolean))].slice(0, 2);
    cells.push({
      key: 'dns',
      label: 'DNS',
      tone: dns.status === 'notice' ? 'warn' : 'ok',
      text: [countries.join(' / '), isps.join(' / ')].filter(Boolean).join(' · ') || maskIpsInText(dns.conclusion, maskIp),
    });
  }

  // ---- IPv6 ----
  const egress = state.egress?.data ?? null;
  if (!settled(state.egress)) {
    cells.push(waiting('ipv6', 'IPv6'));
  } else {
    const v6 = egress ? getObservedIpv6Detail(egress, report?.geo.primary.countryCode ?? null) : null;
    if (split?.ipv6 === 'cross_border' && v6?.ip) {
      cells.push({
        key: 'ipv6',
        label: 'IPv6',
        tone: 'bad',
        text: `国外双栈站看到 ${ip(v6.ip)}${v6.providerHint ? `（${v6.providerHint}）` : ''}`,
      });
    } else if (split?.ipv6 === 'expected_split') {
      cells.push({ key: 'ipv6', label: 'IPv6', tone: 'ok', text: '仅国内站使用，国外站走 IPv4' });
    } else if (split?.ipv6 === 'unproven') {
      cells.push({ key: 'ipv6', label: 'IPv6', tone: 'warn', text: '国内站测到 IPv6，国外双栈站没有对照结果' });
    } else if (v6?.ip) {
      cells.push({ key: 'ipv6', label: 'IPv6', tone: 'ok', text: '与 IPv4 在同一地区' });
    } else {
      cells.push({ key: 'ipv6', label: 'IPv6', tone: 'neutral', text: '未测到 IPv6 出口' });
    }
  }

  // ---- 时区与语言 ----
  const envReport = state.environment?.data ?? null;
  if (!settled(state.environment)) {
    cells.push(waiting('locale', '时区与语言'));
  } else if (!envReport) {
    cells.push({ key: 'locale', label: '时区与语言', tone: 'neutral', text: '没有拿到本机设置' });
  } else {
    const clock = envReport.items.find((i) => i.id === 'utc_offset');
    const tz = envReport.timezoneAlignment?.browserTimezone ?? envReport.items.find((i) => i.id === 'timezone')?.detectedValue ?? '';
    const lang = envReport.items.find((i) => i.id === 'language')?.detectedValue ?? '';
    const head = [tz, lang].filter(Boolean).join(' · ');
    if (clock?.status === 'severe') {
      cells.push({ key: 'locale', label: '时区与语言', tone: 'bad', text: '本机时钟读数内部矛盾' });
    } else {
      const tzOk = envReport.timezoneAlignment?.status === 'aligned' || envReport.timezoneAlignment?.status === 'offset-match';
      const langOk = envReport.languageAlignment?.status === 'aligned';
      cells.push({
        key: 'locale',
        label: '时区与语言',
        tone: tzOk && langOk ? 'ok' : 'neutral',
        text: `${head}${head ? '，' : ''}${tzOk && langOk ? '与出口一致' : '与出口地区不同'}`,
      });
    }
  }

  // ---- 汇总 ----
  const badCount = cells.filter((c) => c.tone === 'bad').length;
  const pending = cells.some((c) => c.tone === 'pending');
  let summary: PurityView['envSummary'];
  if (badCount > 0) summary = { tone: 'bad', text: `发现 ${badCount} 处跨界泄露，见下方` };
  else if (pending) summary = { tone: 'pending', text: '正在核验网络通道…' };
  else if (cells.every((c) => c.tone === 'ok')) summary = { tone: 'ok', text: '本机环境与出口一致' };
  else summary = { tone: 'neutral', text: '本机未见跨界泄露 · IP 本身的情况见身份页' };

  return { cells, summary };
}

/* ------------------------------------------------------------------ */
/* 汇总入口                                                            */
/* ------------------------------------------------------------------ */

/** 已核验项数：IP 信号 + 已结束的本机通道 + 有回应的出口站点（与明细区口径接近） */
function countChecked(state: FullScanState, report: IpReport | null): number {
  let n = report?.signals.length ?? 0;
  n += report?.dnsblStats?.succeeded ?? 0;
  if (state.mode === 'self') {
    n += [state.webrtc, state.dns, state.egress, state.environment].filter(settled).length;
    n += state.egress?.data?.endpoints.filter((e) => e.status !== 'unknown' || Boolean(e.ip)).length ?? 0;
  }
  return n;
}

/** 机读行日期：优先本次检测完成时间，保证同一次结果截图的指纹一致 */
function scanDate(state: FullScanState, fallback?: Date): Date {
  const iso = state.completedAt ?? state.startedAt;
  const d = iso ? new Date(iso) : null;
  if (d && !Number.isNaN(d.getTime())) return d;
  return fallback ?? new Date();
}

/**
 * 从扫描状态生成首屏视图
 * @param report 已经过私网拦截的有效报告（与工作台的 effectiveReport 同源）
 * @param options 打码开关与机读行日期
 */
export function buildPurityView(
  state: FullScanState,
  report: IpReport | null,
  options: PurityViewOptions = {},
): PurityView {
  const maskIp = Boolean(options.maskIp);
  const isSelf = state.mode === 'self';
  const split =
    isSelf && report
      ? assessSplitRouting({
          mainIp: report.ip,
          mainCountry: report.geo.primary.countryCode ?? null,
          webrtc: state.webrtc?.data ?? null,
          egress: state.egress?.data ?? null,
        })
      : null;

  const env = isSelf ? buildEnv(state, report, split, maskIp) : { cells: [], summary: null };
  // 机读行里的地址：打码时把 * 换成 X，保持机读行只有字母数字和分隔符
  const mrzIp = report ? (maskIp ? formatDisplayIp(report.ip, true).replace(/\*/g, 'X') : report.ip) : '';

  return {
    verdict: report ? buildVerdict(report) : null,
    facts: report ? buildFacts(report) : [],
    exits: isSelf ? buildExits(state, report, split, maskIp) : [],
    env: env.cells,
    envSummary: env.summary,
    bill: report ? buildBill(report) : null,
    mrz: report ? buildMrz(report, mrzIp, scanDate(state, options.now)) : null,
    checkedCount: countChecked(state, report),
    sourceCount: report?.score.evidenceCount ?? 0,
    split,
  };
}
