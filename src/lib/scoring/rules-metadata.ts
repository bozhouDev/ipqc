/**
 * IPQC 公开评分算法单一真源（Single Source of Truth）
 *
 * `src/lib/scoring/engine.ts` 直接读取本文件常量执行扣分与硬上限，
 * `/methodology` 页面直接导入本文件导出的结构化规则表渲染展示，
 * 从根本上杜绝「公开说明」与「代码实现」数字打架。
 */

import type { ScoreGrade, ScoreGradeLabel } from '@/types/ipqc';

export const SCORING_MODEL_VERSION = 'v1.4';

export const MAIL_POLICY_DNSBL_NAMES: ReadonlySet<string> = new Set([
  'SpamCop',
  'Barracuda',
  'UCEPROTECT L1',
  'S5H',
]);

export const ATTACK_DNSBL_NAMES: ReadonlySet<string> = new Set([
  'Blocklist.de',
]);

export const SCORING_CONSTANTS = {
  baseScore: 100,
  minEvidenceCount: 2,

  torExit: {
    delta: -70,
    cap: 30,
  },

  spamhausDrop: {
    delta: -40,
    cap: 25,
  },

  spamhausAsnDrop: {
    delta: -25,
    cap: 40,
  },

  ipsum: {
    extreme: { minHits: 8, delta: -50, cap: 25 },
    critical: { minHits: 5, delta: -30, cap: 42 },
    high: { minHits: 3, delta: -24, cap: 50 },
    low: { minHits: 1, delta: -14, cap: 65 },
  },

  bitwireOutbound: {
    delta: -18,
    overlappedDelta: -6,
    capSolo: 52,
    capWithIpsum: 45,
    capWithIpsumHigh: 38,
  },

  bitwireInbound: {
    delta: -8,
  },

  dnsbl: {
    perHit: 9,
    maxDelta: 22,
    overlappedPerHit: 4,
    overlappedMaxDelta: 8,
    capSingle: 65,
    capSingleOverlapped: 48,
    capMulti: 48,
    capMultiOverlapped: 42,
  },

  vpnConfirmed: {
    delta: -26,
    cap: 58,
  },

  vpnBackboneAsn: {
    delta: -12,
    cap: 72,
  },

  proxyConfirmed: {
    delta: -22,
    cap: 50,
  },

  applePrivateRelay: {
    delta: -14,
    fixedScore: 86,
  },

  datacenter: {
    delta: -15,
  },

  dirtyVps: {
    delta: -8,
    cap: 78,
  },

  mobileCgnat: {
    delta: -6,
  },

  orgNetwork: {
    delta: -3,
  },

  ispUnverified: {
    delta: -4,
  },

  backboneTransit: {
    delta: -15,
  },

  neighbor24: {
    catastrophic: { minFlagged: 128, delta: -35, cap: 30 },
    heavy: { minFlagged: 64, minHigh: 25, delta: -26, cap: 42 },
    high: { minFlagged: 20, minHigh: 10, delta: -18, cap: 55 },
    elevated: { minFlagged: 5, minHigh: 4, delta: -10, cap: 68 },
    minorDc: { minFlagged: 2, delta: -4 },
    ipsumHighAttenuation: 0.55,
  },

  asnPollution: {
    minFlaggedIps: 10,
    veryHigh: { minRate: 0.05, delta: -14, cap: 60 },
    high: { minRate: 0.015, delta: -8, cap: 72 },
    elevated: { minRate: 0.005, delta: -4 },
  },

  broadcastIp: {
    delta: -5,
  },

  geoCountrySplit: {
    delta: -4,
  },
} as const;

export interface ScoringTierMeta {
  grade: Exclude<ScoreGrade, 'insufficient'>;
  label: ScoreGradeLabel;
  shortLabel: string;
  min: number;
  max: number;
  range: string;
  riskMin: number;
  riskMax: number;
  riskRange: string;
  riskLabel: string;
  verdict: string;
  description: string;
}

export const SCORING_TIERS: readonly ScoringTierMeta[] = [
  {
    grade: 'extremely_clean',
    label: '极度纯净',
    shortLabel: '极净',
    min: 90,
    max: 100,
    range: '90–100',
    riskMin: 0,
    riskMax: 10,
    riskRange: '0–10',
    riskLabel: '极低风险',
    verdict: '干净',
    description: '未见黑名单与异常记录的高信誉接入网段。',
  },
  {
    grade: 'clean',
    label: '纯净',
    shortLabel: '纯净',
    min: 80,
    max: 89,
    range: '80–89',
    riskMin: 11,
    riskMax: 20,
    riskRange: '11–20',
    riskLabel: '低风险',
    verdict: '干净',
    description: '干净企业云、Anycast 基础设施或合规私密转发，无黑名单。',
  },
  {
    grade: 'moderate',
    label: '中性',
    shortLabel: '中性',
    min: 65,
    max: 79,
    range: '65–79',
    riskMin: 21,
    riskMax: 35,
    riskRange: '21–35',
    riskLabel: '轻度风控',
    verdict: '中性',
    description: '公共 VPS 机房、跨区广播或零星邻居波动，未命中黑名单。',
  },
  {
    grade: 'mild_risk',
    label: '偏杂',
    shortLabel: '偏杂',
    min: 50,
    max: 64,
    range: '50–64',
    riskMin: 36,
    riskMax: 50,
    riskRange: '36–50',
    riskLabel: '中度风控',
    verdict: '偏杂',
    description: '高频代理承载网段、单源黑名单或同段轻度污染。',
  },
  {
    grade: 'risky',
    label: '风险偏高',
    shortLabel: '较高',
    min: 30,
    max: 49,
    range: '30–49',
    riskMin: 51,
    riskMax: 70,
    riskRange: '51–70',
    riskLabel: '高风险',
    verdict: '风险偏高',
    description: '商业 VPN 出口、开放代理、多源黑名单或同段显著污染。',
  },
  {
    grade: 'high_risk',
    label: '极高风险',
    shortLabel: '极高',
    min: 0,
    max: 29,
    range: '0–29',
    riskMin: 71,
    riskMax: 100,
    riskRange: '71–100',
    riskLabel: '极高风险',
    verdict: '极高风险',
    description: 'Tor 出口、Spamhaus DROP 或多源高危黑名单重度命中，易触发严格风控。',
  },
] as const;

export type ScoringRuleGroup =
  | 'hard_cap'
  | 'reputation'
  | 'type_origin'
  | 'exemption';

export interface ScoringRuleMeta {
  id: string;
  group: ScoringRuleGroup;
  signal: string;
  delta: string;
  cap: string;
  /** 对应 engine.ts 数值常量（便于自动化一致性测试） */
  numericDelta: number;
  numericCap: number | null;
  source: string;
  reason: string;
}

const C = SCORING_CONSTANTS;

export const SCORING_RULES_TABLE: readonly ScoringRuleMeta[] = [
  // ── 强硬上限与高危黑名单 ──
  {
    id: 'tor_exit',
    group: 'hard_cap',
    signal: 'Tor 匿名出口节点',
    delta: `${C.torExit.delta}`,
    cap: `≤ ${C.torExit.cap}`,
    numericDelta: C.torExit.delta,
    numericCap: C.torExit.cap,
    source: 'SecOps Tor Exit List (MIT)',
    reason: '公开 Tor 出口节点在几乎所有主流网站与 AI 平台都会触发拦截或高强度验证。',
  },
  {
    id: 'spamhaus_drop',
    group: 'hard_cap',
    signal: 'Spamhaus DROP 极恶意网段',
    delta: `${C.spamhausDrop.delta}`,
    cap: `≤ ${C.spamhausDrop.cap}`,
    numericDelta: C.spamhausDrop.delta,
    numericCap: C.spamhausDrop.cap,
    source: 'Spamhaus DROP',
    reason: '被盗用或纯恶意租用网段，属于最高级别黑名单。',
  },
  {
    id: 'spamhaus_asndrop',
    group: 'hard_cap',
    signal: 'Spamhaus ASN-DROP 恶意自治系统',
    delta: `${C.spamhausAsnDrop.delta}`,
    cap: `≤ ${C.spamhausAsnDrop.cap}`,
    numericDelta: C.spamhausAsnDrop.delta,
    numericCap: C.spamhausAsnDrop.cap,
    source: 'Spamhaus ASN-DROP',
    reason: '所属整个自治系统被 Spamhaus ASN-DROP 收录，整网信誉极差。',
  },
  {
    id: 'ipsum_extreme',
    group: 'hard_cap',
    signal: `IPsum 极高危黑名单（≥ ${C.ipsum.extreme.minHits} 情报源）`,
    delta: `${C.ipsum.extreme.delta}`,
    cap: `≤ ${C.ipsum.extreme.cap}`,
    numericDelta: C.ipsum.extreme.delta,
    numericCap: C.ipsum.extreme.cap,
    source: 'stamparm/ipsum (Unlicense)',
    reason: '同时出现在 8 个及以上独立恶意情报源中，属于高危扫描或攻击源。',
  },
  {
    id: 'ipsum_critical',
    group: 'hard_cap',
    signal: `IPsum 高危黑名单（${C.ipsum.critical.minHits}–7 情报源）`,
    delta: `${C.ipsum.critical.delta}`,
    cap: `≤ ${C.ipsum.critical.cap}`,
    numericDelta: C.ipsum.critical.delta,
    numericCap: C.ipsum.critical.cap,
    source: 'stamparm/ipsum (Unlicense)',
    reason: '同时被 5–7 个独立威胁情报源收录，存在高频扫描或滥用历史。',
  },
  {
    id: 'ipsum_high',
    group: 'hard_cap',
    signal: `IPsum 多源黑名单（${C.ipsum.high.minHits}–4 情报源）`,
    delta: `${C.ipsum.high.delta}`,
    cap: `≤ ${C.ipsum.high.cap}`,
    numericDelta: C.ipsum.high.delta,
    numericCap: C.ipsum.high.cap,
    source: 'stamparm/ipsum (Unlicense)',
    reason: '被 3–4 个公开黑名单交叉确认的异常主机，信誉明显受损。',
  },
  {
    id: 'ipsum_low',
    group: 'reputation',
    signal: 'IPsum 轻度命中（1–2 情报源）',
    delta: `${C.ipsum.low.delta}`,
    cap: `≤ ${C.ipsum.low.cap}`,
    numericDelta: C.ipsum.low.delta,
    numericCap: C.ipsum.low.cap,
    source: 'stamparm/ipsum (Unlicense)',
    reason: '命中 1–2 个公开黑名单，存在近期扫描或轻度滥用记录。',
  },
  {
    id: 'bitwire_outbound',
    group: 'reputation',
    signal: 'Bitwire 恶意出站封禁名单',
    delta: `${C.bitwireOutbound.delta}（叠 IPsum≥3 折减为 ${C.bitwireOutbound.overlappedDelta}）`,
    cap: `≤ ${C.bitwireOutbound.capSolo}（叠 IPsum ≤ ${C.bitwireOutbound.capWithIpsum} / ≤ ${C.bitwireOutbound.capWithIpsumHigh}）`,
    numericDelta: C.bitwireOutbound.delta,
    numericCap: C.bitwireOutbound.capSolo,
    source: 'bitwire-it/ipblocklist (MIT)',
    reason: '收录于实时恶意出站/C2 封禁名单；与 IPsum≥3 同现时按相关源边际衰减防重复扣分。',
  },
  {
    id: 'bitwire_inbound',
    group: 'reputation',
    signal: 'Bitwire 入站扫描记录（未命中 IPsum 时）',
    delta: `${C.bitwireInbound.delta}`,
    cap: '无硬上限',
    numericDelta: C.bitwireInbound.delta,
    numericCap: null,
    source: 'bitwire-it/ipblocklist (MIT)',
    reason: '出现在公开入站扫描日志中，仅作轻度扣分，且不计入同 /24 邻居污染。',
  },
  {
    id: 'realtime_dnsbl',
    group: 'reputation',
    signal: '实时 DNSBL 黑名单（5 源并发）',
    delta: `-${C.dnsbl.perHit}/家（上限 -${C.dnsbl.maxDelta}；叠 IPsum≥3 为 -${C.dnsbl.overlappedPerHit}/家 上限 -${C.dnsbl.overlappedMaxDelta}）`,
    cap: `单家 ≤ ${C.dnsbl.capSingle} / 多家 ≤ ${C.dnsbl.capMulti}`,
    numericDelta: -C.dnsbl.perHit,
    numericCap: C.dnsbl.capSingle,
    source: 'Cloudflare DoH 实时 DNSBL',
    reason: '实时核验 SpamCop、Barracuda、Blocklist.de、UCEPROTECT L1 与 S5H；与 IPsum≥3 重叠时边际衰减。',
  },
  {
    id: 'dnsbl_residential_exempt',
    group: 'exemption',
    signal: '接入网段单家邮件策略 DNSBL 误报豁免',
    delta: '0',
    cap: '不触发上限',
    numericDelta: 0,
    numericCap: null,
    source: 'Cloudflare DoH 实时 DNSBL',
    reason: '宽带与未确认运营商接入网动态拨号段常被单家邮件策略列表（Barracuda / SpamCop / UCEPROTECT L1 / S5H）默认屏蔽直发 SMTP；仅当属于接入网络、离线黑名单全清白且仅命中 1 家邮件策略列表时免扣分提示。攻击/扫描类名单（如 Blocklist.de）与骨干网/机房均不豁免。',
  },
  {
    id: 'proxy_confirmed',
    group: 'hard_cap',
    signal: '代理 Bot 网段 / 开放代理',
    delta: `${C.proxyConfirmed.delta}`,
    cap: `≤ ${C.proxyConfirmed.cap}`,
    numericDelta: C.proxyConfirmed.delta,
    numericCap: C.proxyConfirmed.cap,
    source: 'avastel-bot-ips-lists (MIT)',
    reason: '命中公开代理 Bot 或开放代理情报，高概率触发风控拦截。',
  },
  {
    id: 'vpn_confirmed',
    group: 'hard_cap',
    signal: '确认商业 VPN 出口',
    delta: `${C.vpnConfirmed.delta}`,
    cap: `≤ ${C.vpnConfirmed.cap}`,
    numericDelta: C.vpnConfirmed.delta,
    numericCap: C.vpnConfirmed.cap,
    source: 'Joe12387 VPN Lists (CC0)',
    reason: '已知主流商业 VPN 共享出口节点（Mullvad / NordVPN / ProtonVPN 等）。',
  },
  {
    id: 'vpn_backbone_asn',
    group: 'reputation',
    signal: '高频 VPN / 机场承载网络 ASN',
    delta: `${C.vpnBackboneAsn.delta}`,
    cap: `≤ ${C.vpnBackboneAsn.cap}`,
    numericDelta: C.vpnBackboneAsn.delta,
    numericCap: C.vpnBackboneAsn.cap,
    source: 'IPQC ASN 特征库',
    reason: '所属 ASN 大量承载商业 VPN 或公共代理节点（如 M247、Datacamp）。',
  },
  // ── 同 /24 邻居污染 ──
  {
    id: 'neighbor_catastrophic',
    group: 'hard_cap',
    signal: `同 /24 网段过半沦陷（≥ ${C.neighbor24.catastrophic.minFlagged} 个异常邻居）`,
    delta: `${C.neighbor24.catastrophic.delta}（本 IP 已 IPsum≥5 时按 ×0.55 衰减）`,
    cap: `≤ ${C.neighbor24.catastrophic.cap}`,
    numericDelta: C.neighbor24.catastrophic.delta,
    numericCap: C.neighbor24.catastrophic.cap,
    source: 'ipsum + bitwire 出站 + Tor /24 聚合',
    reason: '同一 IPv4 /24 网段超半数地址命中高置信黑名单，整段连坐风险极高。',
  },
  {
    id: 'neighbor_heavy',
    group: 'hard_cap',
    signal: `同 /24 网段重度污染（≥ ${C.neighbor24.heavy.minFlagged} 邻居或高危 ≥ ${C.neighbor24.heavy.minHigh}）`,
    delta: `${C.neighbor24.heavy.delta}（IPsum≥5 按 ×0.55）`,
    cap: `≤ ${C.neighbor24.heavy.cap}`,
    numericDelta: C.neighbor24.heavy.delta,
    numericCap: C.neighbor24.heavy.cap,
    source: 'ipsum + bitwire 出站 + Tor /24 聚合',
    reason: '同网段存在大量黑名单邻居，极易受网段连坐影响。',
  },
  {
    id: 'neighbor_high',
    group: 'reputation',
    signal: `同 /24 网段显著污染（≥ ${C.neighbor24.high.minFlagged} 邻居或高危 ≥ ${C.neighbor24.high.minHigh}）`,
    delta: `${C.neighbor24.high.delta}（IPsum≥5 按 ×0.55）`,
    cap: `≤ ${C.neighbor24.high.cap}`,
    numericDelta: C.neighbor24.high.delta,
    numericCap: C.neighbor24.high.cap,
    source: 'ipsum + bitwire 出站 + Tor /24 聚合',
    reason: '同网段异常邻居比例偏高，整体信誉受损。',
  },
  {
    id: 'neighbor_elevated',
    group: 'reputation',
    signal: `同 /24 网段存在多个异常邻居（≥ ${C.neighbor24.elevated.minFlagged} 邻居）`,
    delta: `${C.neighbor24.elevated.delta}（IPsum≥5 按 ×0.55）`,
    cap: `≤ ${C.neighbor24.elevated.cap}`,
    numericDelta: C.neighbor24.elevated.delta,
    numericCap: C.neighbor24.elevated.cap,
    source: 'ipsum + bitwire 出站 + Tor /24 聚合',
    reason: '同网段存在多台主机近期触发恶意黑名单。',
  },
  {
    id: 'neighbor_minor_dc',
    group: 'reputation',
    signal: `机房同 /24 零星异常邻居（≥ ${C.neighbor24.minorDc.minFlagged} 邻居）`,
    delta: `${C.neighbor24.minorDc.delta}`,
    cap: '无硬上限',
    numericDelta: C.neighbor24.minorDc.delta,
    numericCap: null,
    source: 'ipsum + bitwire 出站 + Tor /24 聚合',
    reason: '机房共享段内出现零星高置信恶意邻居。',
  },
  // ── 自研 ASN 污染密度 ──
  {
    id: 'asn_pollution',
    group: 'reputation',
    signal: '自研机房 ASN 污染密度（≥5% / ≥1.5% / ≥0.5%）',
    delta: `${C.asnPollution.veryHigh.delta} / ${C.asnPollution.high.delta} / ${C.asnPollution.elevated.delta}`,
    cap: `≤ ${C.asnPollution.veryHigh.cap} / ≤ ${C.asnPollution.high.cap} / 无上限`,
    numericDelta: C.asnPollution.veryHigh.delta,
    numericCap: C.asnPollution.veryHigh.cap,
    source: 'IPQC 自研 ASN 污染指数（ipsum + bitwire + VPN）',
    reason: '仅针对机房网段且该 ASN 命中 ≥10 个风险 IP 时生效，按污染地址占该 ASN 宣告 IPv4 比例透明阶梯扣分。',
  },
  // ── 网络类型、归属与豁免 ──
  {
    id: 'datacenter_type',
    group: 'type_origin',
    signal: '数据中心 / 云机房 / 公共 Anycast 基础设施',
    delta: `${C.datacenter.delta}`,
    cap: '无严厉上限（干净云约 85 分）',
    numericDelta: C.datacenter.delta,
    numericCap: null,
    source: 'detect-radar (MIT) + rezmoss (CC0) + ipverse',
    reason: '机房 IP 不会暴力扣成低分，但在 AI 平台网络评估中仍如实标记为机房风险信号。',
  },
  {
    id: 'high_turnover_vps',
    group: 'type_origin',
    signal: '高频公共 VPS 机房段（叠加在机房基础上）',
    delta: `${C.dirtyVps.delta}（合计 ${C.datacenter.delta + C.dirtyVps.delta}）`,
    cap: `≤ ${C.dirtyVps.cap}`,
    numericDelta: C.dirtyVps.delta,
    numericCap: C.dirtyVps.cap,
    source: 'IPQC 机房风控特征库',
    reason: '高复用公共 VPS 厂商段（如 Vultr / DO / 搬瓦工 / Contabo 等）历史代理与自动化触发率高于常规企业云。',
  },
  {
    id: 'mobile_cgnat',
    group: 'type_origin',
    signal: '移动蜂窝网络（CGNAT 共享出口）',
    delta: `${C.mobileCgnat.delta}`,
    cap: '无硬上限（干净移动约 94 分）',
    numericDelta: C.mobileCgnat.delta,
    numericCap: null,
    source: '移动运营商 ASN 与特征库',
    reason: '蜂窝网络多位用户共享公网出口，纯净度高但偶有波动，仅作轻度扣分。',
  },
  {
    id: 'backbone_transit',
    group: 'type_origin',
    signal: '纯骨干转接 / 批发传输 / IXP 网络（非住宅家宽）',
    delta: `${C.backboneTransit.delta}`,
    cap: '无硬上限（干净骨干约 85 分）',
    numericDelta: C.backboneTransit.delta,
    numericCap: null,
    source: 'PeeringDB / CAIDA / IPQC 骨干 ASN 名单',
    reason: '纯骨干转接或互联网交换中心不面向个人提供家宽接入，直接替代常规商业宽带扣分；不标为机房也不叠扣仅针对机房的污染项。',
  },
  {
    id: 'isp_unverified',
    group: 'type_origin',
    signal: '运营商网络 · 未确认家宽',
    delta: `${C.ispUnverified.delta}`,
    cap: '无硬上限（干净时约 96 分）',
    numericDelta: C.ispUnverified.delta,
    numericCap: null,
    source: 'ipverse/as-metadata + Cloudflare DoH PTR',
    reason: '所属 ASN 登记为运营商（ISP），但暂缺家庭宽带接入段（access_provider）、白名单或正向回验 PTR 归属证据，仅作轻微区分扣分；仍享单家邮件策略 DNSBL 豁免。',
  },
  {
    id: 'org_network',
    group: 'type_origin',
    signal: '商业专线 / 教育机构 / 政府网络',
    delta: `${C.orgNetwork.delta}`,
    cap: '无硬上限',
    numericDelta: C.orgNetwork.delta,
    numericCap: null,
    source: 'ipverse/as-metadata (CC0)',
    reason: '机构多人共用出口，作轻微扣分。',
  },
  {
    id: 'broadcast_ip',
    group: 'type_origin',
    signal: '跨区广播 IP（RIR 登记国 ≠ 地理定位国）',
    delta: `${C.broadcastIp.delta}`,
    cap: '无硬上限',
    numericDelta: C.broadcastIp.delta,
    numericCap: null,
    source: '五大 RIR Delegated 离线登记库',
    reason: '登记国与定位国不一致，部分按注册地校验的服务可能降权；公共 Anycast 基础设施豁免此项。',
  },
  {
    id: 'geo_country_split',
    group: 'type_origin',
    signal: '多地理库国家定位分歧',
    delta: `${C.geoCountrySplit.delta}`,
    cap: '无硬上限',
    numericDelta: C.geoCountrySplit.delta,
    numericCap: null,
    source: 'DB-IP Lite + sapics/user-country + ipwho.is',
    reason: '仅当多个地理库对“国家”判断不一致时扣分；同国不同城或同城括号子区写法不扣分。',
  },
  {
    id: 'apple_private_relay',
    group: 'exemption',
    signal: 'Apple iCloud 私密转发豁免',
    delta: `${C.applePrivateRelay.delta}（固定 ${C.applePrivateRelay.fixedScore} 分）`,
    cap: '豁免机房与商业代理重扣',
    numericDelta: C.applePrivateRelay.delta,
    numericCap: null,
    source: 'Apple Private Relay Egress CSV',
    reason: '命中苹果官方 Private Relay 出口且无 Tor / IPsum 恶意记录时，按合规隐私中继轻扣至 86 分。',
  },
  {
    id: 'anycast_exemption',
    group: 'exemption',
    signal: '全球 Anycast 公共基础设施豁免（如 1.1.1.1 / 8.8.8.8 / 9.9.9.9）',
    delta: `${C.datacenter.delta}（固定约 85 分）`,
    cap: '豁免单点原生/广播与单源 VPN 误报',
    numericDelta: C.datacenter.delta,
    numericCap: null,
    source: 'Anycast 公共基础设施规则',
    reason: '全球多节点同时宣告的公共 DNS / CDN 边缘不适用单坐标原生/广播判断，也不采信单源误报。',
  },
] as const;

export interface ScoringDataSourceMeta {
  name: string;
  purpose: string;
  license: string;
}

export const SCORING_DATA_SOURCES: readonly ScoringDataSourceMeta[] = [
  {
    name: 'DB-IP Lite',
    purpose: 'IPv4 / IPv6 国家与城市地理定位（主离线地理库）',
    license: 'CC BY 4.0（全站页脚署名回链）',
  },
  {
    name: 'sapics/ip-location-db (origin-asn & user-country)',
    purpose: 'ASN 号、路由前缀与第二离线地理交叉对照库',
    license: 'PDDL v1.0',
  },
  {
    name: 'ipverse/as-metadata (as.json)',
    purpose: 'ASN 机构分类（住宅 ISP / 托管机房 / 商业 / 教育 / 政府）',
    license: 'CC0-1.0',
  },
  {
    name: '五大 RIR Delegated 统计文件',
    purpose: 'ARIN / RIPE / APNIC / LACNIC / AFRINIC 离线登记国（原生/广播判定，不实时刷 RDAP）',
    license: '公开注册数据',
  },
  {
    name: 'stamparm/ipsum',
    purpose: '多情报源聚合恶意黑名单（含命中次数、/24 邻居污染与 ASN 污染指数）',
    license: 'Unlicense',
  },
  {
    name: 'bitwire-it/ipblocklist',
    purpose: '高置信恶意出站（C2/Botnet）与入站扫描封禁清单',
    license: 'MIT',
  },
  {
    name: 'Spamhaus DROP & ASN-DROP',
    purpose: '被盗用/极恶意网段与自治系统黑名单（离线每日更新）',
    license: 'Spamhaus Free Fair Use',
  },
  {
    name: 'antoinevastel/avastel-bot-ips-lists',
    purpose: '高频代理 Bot 活跃段清单',
    license: 'MIT',
  },
  {
    name: 'SecOps-Institute/Tor-IP-Addresses',
    purpose: 'Tor 出口节点清单（严格区分出口与普通中继）',
    license: 'MIT',
  },
  {
    name: 'Joe12387/open-source-vpn-ip-lists',
    purpose: '10 家主流商业 VPN 公开出口清单（Mullvad / NordVPN / ProtonVPN 等）',
    license: 'CC0-1.0',
  },
  {
    name: 'harrisonwang/detect-radar & rezmoss 云网段库',
    purpose: '主流云厂商、托管商与数据中心网段识别',
    license: 'MIT / CC0-1.0',
  },
  {
    name: 'Apple Private Relay Egress CSV',
    purpose: '苹果私密转发中继识别与误伤豁免',
    license: 'Apple 公开名单',
  },
  {
    name: 'ipwho.is / GeoJS + Cloudflare DoH 实时 DNSBL',
    purpose: '合规免费在线地理验证与 5 家实时 DNSBL 核验（绝不使用非商用 ip-api.com 免费版或违约源）',
    license: '允许免费商用 / 公开 DNSBL',
  },
] as const;
