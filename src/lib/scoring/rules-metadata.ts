/**
 * IPQC 公开评分算法单一真源（Single Source of Truth）
 *
 * `src/lib/scoring/engine.ts` 直接读取本文件常量执行扣分与硬上限，
 * `/methodology` 页面直接导入本文件导出的结构化规则表渲染展示，
 * 从根本上杜绝「公开说明」与「代码实现」数字打架。
 */

import type {
  DnsblCategory,
  ScoreGrade,
  ScoreGradeLabel,
} from '@/types/ipqc';

export const SCORING_MODEL_VERSION = 'v1.8';

export type DnsblZoneId =
  | 'spamcop'
  | 'barracuda'
  | 'blocklist_de'
  | 'uceprotect'
  | 's5h'
  | 'dronebl'
  | 'zerospam'
  | 'dan_torexit'
  | 'justspam'
  | 'spamhaus_zen'
  | 'spamrats_auth';

export interface DnsblZoneMeta {
  id: DnsblZoneId;
  zone: string;
  name: string;
  defaultCategory: DnsblCategory;
  defaultTtlMs: number;
  knownCodes: readonly string[];
}

export interface DnsblRuleEntry {
  zoneId: DnsblZoneId;
  zone: string;
  name: string;
  code: string;
  category: DnsblCategory;
  label: string;
  deltaWeight: number;
  canCap: boolean;
  exemptOnAccessSingle: boolean;
  includeInAiActiveBlacklist: boolean;
  ttlMs: number;
  meaning: string;
}

const DEFAULT_DNSBL_TTL_MS = 36 * 60 * 60 * 1000;
const TOR_EXIT_DNSBL_TTL_MS = 30 * 60 * 1000;

function makeCodeRange(prefix: string, start: number, end: number): string[] {
  const out: string[] = [];
  for (let i = start; i <= end; i++) {
    out.push(`${prefix}.${i}`);
  }
  return out;
}

const BLOCKLIST_DE_CODES = makeCodeRange('127.0.0', 2, 23);
const ZEROSPAM_CODES = makeCodeRange('127.0.0', 2, 9);

const BLOCKLIST_DE_MEANINGS: Record<string, string> = {
  '127.0.0.2': 'Blocklist.de 恶意攻击源（全量清单）',
  '127.0.0.3': 'Blocklist.de SSH 暴力破解攻击源',
  '127.0.0.4': 'Blocklist.de 邮件服务攻击源',
  '127.0.0.5': 'Blocklist.de Apache / Web 攻击源',
  '127.0.0.6': 'Blocklist.de IMAP 暴力破解攻击源',
  '127.0.0.7': 'Blocklist.de FTP 暴力破解攻击源',
  '127.0.0.8': 'Blocklist.de SIP / VoIP 攻击源',
  '127.0.0.9': 'Blocklist.de 恶意自动化 Bot 攻击源',
  '127.0.0.10': 'Blocklist.de 高频强力攻击源 (strongips)',
  '127.0.0.11': 'Blocklist.de IRC Bot 攻击源',
  '127.0.0.12': 'Blocklist.de 登录暴力破解攻击源',
};

const DRONEBL_CODE_SPECS: ReadonlyArray<{
  code: string;
  category: DnsblCategory;
  deltaWeight: number;
  canCap: boolean;
  includeInAiActiveBlacklist: boolean;
  meaning: string;
}> = [
  // 开放代理 / 滥用 VPN (proxy_abuse)
  {
    code: '127.0.0.8',
    category: 'proxy_abuse',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '开放 SOCKS 代理节点（DroneBL 127.0.0.8）',
  },
  {
    code: '127.0.0.9',
    category: 'proxy_abuse',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '开放 HTTP 代理节点（DroneBL 127.0.0.9）',
  },
  {
    code: '127.0.0.10',
    category: 'proxy_abuse',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '代理链 / 开放代理节点（DroneBL 127.0.0.10）',
  },
  {
    code: '127.0.0.11',
    category: 'proxy_abuse',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '开放网页代理 / 匿名代理（DroneBL 127.0.0.11）',
  },
  {
    code: '127.0.0.14',
    category: 'proxy_abuse',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '开放 Wingate 代理节点（DroneBL 127.0.0.14）',
  },
  {
    code: '127.0.0.19',
    category: 'proxy_abuse',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '滥用 VPN / 匿名代理出口（DroneBL 127.0.0.19）',
  },
  // 攻击 / 肉鸡 (attack)
  {
    code: '127.0.0.3',
    category: 'attack',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: 'IRC 僵尸肉鸡（DroneBL 127.0.0.3）',
  },
  {
    code: '127.0.0.5',
    category: 'attack',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '恶意自动化肉鸡（DroneBL 127.0.0.5）',
  },
  {
    code: '127.0.0.6',
    category: 'attack',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '未知蠕虫或恶意僵尸主机（DroneBL 127.0.0.6）',
  },
  {
    code: '127.0.0.7',
    category: 'attack',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: 'DDoS 攻击肉鸡（DroneBL 127.0.0.7）',
  },
  {
    code: '127.0.0.13',
    category: 'attack',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '暴力破解攻击源（DroneBL 127.0.0.13）',
  },
  {
    code: '127.0.0.16',
    category: 'attack',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '自动化入侵/蠕虫攻击源（DroneBL 127.0.0.16）',
  },
  {
    code: '127.0.0.18',
    category: 'attack',
    deltaWeight: 1,
    canCap: true,
    includeInAiActiveBlacklist: true,
    meaning: '攻击/异常肉鸡行为（DroneBL 127.0.0.18）',
  },
  // 单独标明中文含义且不触发重度封顶
  {
    code: '127.0.0.12',
    category: 'proxy_abuse',
    deltaWeight: 0.5,
    canCap: false,
    includeInAiActiveBlacklist: false,
    meaning: '开放解析器（Open DNS Resolver，不触发重度封顶）',
  },
  {
    code: '127.0.0.15',
    category: 'attack',
    deltaWeight: 0.5,
    canCap: false,
    includeInAiActiveBlacklist: false,
    meaning: '受损网关（Compromised Gateway，不触发重度封顶）',
  },
  {
    code: '127.0.0.17',
    category: 'attack',
    deltaWeight: 0.3,
    canCap: false,
    includeInAiActiveBlacklist: false,
    meaning: '实验性 botnet 启发式标记（不触发重度封顶）',
  },
];

/** Spamhaus ZEN 精确返回码映射（严格区分 SBL/CSS、XBL 住宅代理肉鸡、DROP 与 0 扣分 PBL 动态段策略） */
const SPAMHAUS_ZEN_CODE_SPECS: ReadonlyArray<{
  code: string;
  category: DnsblCategory;
  label: string;
  deltaWeight: number;
  canCap: boolean;
  exemptOnAccessSingle: boolean;
  includeInAiActiveBlacklist: boolean;
  meaning: string;
}> = [
  {
    code: '127.0.0.2',
    category: 'attack',
    label: 'Spamhaus SBL 恶意源',
    deltaWeight: 1.5,
    canCap: true,
    exemptOnAccessSingle: false,
    includeInAiActiveBlacklist: true,
    meaning: 'Spamhaus SBL 确认恶意发送源/基础设施（127.0.0.2）',
  },
  {
    code: '127.0.0.3',
    category: 'attack',
    label: 'Spamhaus CSS 雪靴滥用源',
    deltaWeight: 1.5,
    canCap: true,
    exemptOnAccessSingle: false,
    includeInAiActiveBlacklist: true,
    meaning: 'Spamhaus CSS 自动化低信誉/雪靴滥用源（127.0.0.3）',
  },
  ...makeCodeRange('127.0.0', 4, 7).map((code) => ({
    code,
    category: 'proxy_abuse' as const,
    label: 'Spamhaus XBL 肉鸡/商业住宅代理节点',
    deltaWeight: 2,
    canCap: true,
    exemptOnAccessSingle: false,
    includeInAiActiveBlacklist: true,
    meaning: `Spamhaus XBL 感染主机/木马肉鸡或商业住宅代理节点（${code}）`,
  })),
  {
    code: '127.0.0.9',
    category: 'attack',
    label: 'Spamhaus DROP 极恶意网段（ZEN）',
    deltaWeight: 2,
    canCap: true,
    exemptOnAccessSingle: false,
    includeInAiActiveBlacklist: true,
    meaning: 'Spamhaus DROP 被盗用或纯恶意网段（127.0.0.9，与离线 DROP 去重）',
  },
  {
    code: '127.0.0.10',
    category: 'policy_info',
    label: 'Spamhaus PBL 动态拨号策略提示',
    deltaWeight: 0,
    canCap: false,
    exemptOnAccessSingle: true,
    includeInAiActiveBlacklist: false,
    meaning: 'Spamhaus PBL 策略提示：运营商声明的动态拨号禁直发网段（127.0.0.10，非恶意黑名单）',
  },
  {
    code: '127.0.0.11',
    category: 'policy_info',
    label: 'Spamhaus PBL 动态拨号策略提示',
    deltaWeight: 0,
    canCap: false,
    exemptOnAccessSingle: true,
    includeInAiActiveBlacklist: false,
    meaning: 'Spamhaus PBL 策略提示：Spamhaus 维护的动态/宽带禁直发策略段（127.0.0.11，非恶意黑名单）',
  },
];

const SPAMRATS_AUTH_CODE_SPECS: ReadonlyArray<{
  code: string;
  category: DnsblCategory;
  label: string;
  deltaWeight: number;
  canCap: boolean;
  exemptOnAccessSingle: boolean;
  includeInAiActiveBlacklist: boolean;
  meaning: string;
}> = [
  {
    code: '127.0.0.43',
    category: 'attack',
    label: 'SpamRATS Auth 认证攻击源',
    deltaWeight: 1,
    canCap: true,
    exemptOnAccessSingle: false,
    includeInAiActiveBlacklist: true,
    meaning: 'SpamRATS Auth 登录/认证暴力破解攻击源（127.0.0.43）',
  },
];

export const DNSBL_ZONES_META: readonly DnsblZoneMeta[] = [
  {
    id: 'spamcop',
    zone: 'bl.spamcop.net',
    name: 'SpamCop',
    defaultCategory: 'mail_policy',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: ['127.0.0.2'],
  },
  {
    id: 'barracuda',
    zone: 'b.barracudacentral.org',
    name: 'Barracuda',
    defaultCategory: 'mail_policy',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: ['127.0.0.2'],
  },
  {
    id: 'blocklist_de',
    zone: 'bl.blocklist.de',
    name: 'Blocklist.de',
    defaultCategory: 'attack',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: BLOCKLIST_DE_CODES,
  },
  {
    id: 'uceprotect',
    zone: 'dnsbl-1.uceprotect.net',
    name: 'UCEPROTECT L1',
    defaultCategory: 'mail_policy',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: ['127.0.0.2'],
  },
  {
    id: 's5h',
    zone: 'all.s5h.net',
    name: 'S5H',
    defaultCategory: 'mail_policy',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: ['127.0.0.2'],
  },
  {
    id: 'dronebl',
    zone: 'dnsbl.dronebl.org',
    name: 'DroneBL',
    defaultCategory: 'attack',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: DRONEBL_CODE_SPECS.map((s) => s.code),
  },
  {
    id: 'zerospam',
    zone: 'bl.0spam.org',
    name: '0spam',
    defaultCategory: 'mail_policy',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: ZEROSPAM_CODES,
  },
  {
    id: 'dan_torexit',
    zone: 'torexit.dan.me.uk',
    name: 'dan.me.uk Tor Exit',
    defaultCategory: 'tor_exit',
    defaultTtlMs: TOR_EXIT_DNSBL_TTL_MS,
    knownCodes: ['127.0.0.100'],
  },
  {
    id: 'justspam',
    zone: 'dnsbl.justspam.org',
    name: 'JustSpam',
    defaultCategory: 'mail_policy',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: ['127.0.0.2'],
  },
] as const;

/** 仅由服务端独立 Unbound 递归解析器查询（严禁经公共 DoH 转发）的 DNSBL 元数据 */
export const UNBOUND_DNSBL_ZONES_META: readonly DnsblZoneMeta[] = [
  {
    id: 'spamhaus_zen',
    zone: 'zen.spamhaus.org',
    name: 'Spamhaus ZEN',
    defaultCategory: 'attack',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: SPAMHAUS_ZEN_CODE_SPECS.map((s) => s.code),
  },
  {
    id: 'spamrats_auth',
    zone: 'auth.spamrats.com',
    name: 'SpamRATS Auth',
    defaultCategory: 'attack',
    defaultTtlMs: DEFAULT_DNSBL_TTL_MS,
    knownCodes: SPAMRATS_AUTH_CODE_SPECS.map((s) => s.code),
  },
] as const;

/** 全量 DNSBL 元数据（含 DoH 合规源与 Unbound 直连源，供规则查表共用） */
export const ALL_DNSBL_ZONES_META: readonly DnsblZoneMeta[] = [
  ...DNSBL_ZONES_META,
  ...UNBOUND_DNSBL_ZONES_META,
] as const;

export const DNSBL_RULES_TABLE: readonly DnsblRuleEntry[] = [
  {
    zoneId: 'spamcop',
    zone: 'bl.spamcop.net',
    name: 'SpamCop',
    code: '127.0.0.2',
    category: 'mail_policy',
    label: 'SpamCop 邮件策略黑名单',
    deltaWeight: 1,
    canCap: true,
    exemptOnAccessSingle: true,
    includeInAiActiveBlacklist: true,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: 'SpamCop 垃圾邮件发送源黑名单（127.0.0.2）',
  },
  {
    zoneId: 'barracuda',
    zone: 'b.barracudacentral.org',
    name: 'Barracuda',
    code: '127.0.0.2',
    category: 'mail_policy',
    label: 'Barracuda 邮件信誉黑名单',
    deltaWeight: 1,
    canCap: true,
    exemptOnAccessSingle: true,
    includeInAiActiveBlacklist: true,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: 'Barracuda 邮件信誉屏蔽列表（127.0.0.2）',
  },
  ...BLOCKLIST_DE_CODES.map((code): DnsblRuleEntry => ({
    zoneId: 'blocklist_de',
    zone: 'bl.blocklist.de',
    name: 'Blocklist.de',
    code,
    category: 'attack',
    label: 'Blocklist.de 攻击与暴力破解黑名单',
    deltaWeight: 1,
    canCap: true,
    exemptOnAccessSingle: false,
    includeInAiActiveBlacklist: true,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning:
      BLOCKLIST_DE_MEANINGS[code] ??
      `Blocklist.de 攻击/暴力破解黑名单（${code}）`,
  })),
  {
    zoneId: 'uceprotect',
    zone: 'dnsbl-1.uceprotect.net',
    name: 'UCEPROTECT L1',
    code: '127.0.0.2',
    category: 'mail_policy',
    label: 'UCEPROTECT L1 邮件黑名单',
    deltaWeight: 1,
    canCap: true,
    exemptOnAccessSingle: true,
    includeInAiActiveBlacklist: true,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: 'UCEPROTECT Level 1 邮件策略黑名单（127.0.0.2）',
  },
  {
    zoneId: 's5h',
    zone: 'all.s5h.net',
    name: 'S5H',
    code: '127.0.0.2',
    category: 'mail_policy',
    label: 'S5H 邮件反垃圾黑名单',
    deltaWeight: 1,
    canCap: true,
    exemptOnAccessSingle: true,
    includeInAiActiveBlacklist: true,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: 'S5H 邮件策略黑名单（127.0.0.2）',
  },
  ...DRONEBL_CODE_SPECS.map((spec): DnsblRuleEntry => ({
    zoneId: 'dronebl',
    zone: 'dnsbl.dronebl.org',
    name: 'DroneBL',
    code: spec.code,
    category: spec.category,
    label:
      spec.category === 'proxy_abuse'
        ? 'DroneBL 开放代理/滥用出口'
        : 'DroneBL 攻击/僵尸网络',
    deltaWeight: spec.deltaWeight,
    canCap: spec.canCap,
    exemptOnAccessSingle: false,
    includeInAiActiveBlacklist: spec.includeInAiActiveBlacklist,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: spec.meaning,
  })),
  ...ZEROSPAM_CODES.map((code): DnsblRuleEntry => ({
    zoneId: 'zerospam',
    zone: 'bl.0spam.org',
    name: '0spam',
    code,
    category: 'mail_policy',
    label: '0spam 邮件策略黑名单',
    deltaWeight: 1,
    canCap: true,
    exemptOnAccessSingle: true,
    includeInAiActiveBlacklist: true,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: `0spam 垃圾邮件发送源黑名单（${code}）`,
  })),
  {
    zoneId: 'dan_torexit',
    zone: 'torexit.dan.me.uk',
    name: 'dan.me.uk Tor Exit',
    code: '127.0.0.100',
    category: 'tor_exit',
    label: 'dan.me.uk Tor 匿名出口（实时 DNSBL）',
    deltaWeight: 0,
    canCap: false,
    exemptOnAccessSingle: false,
    includeInAiActiveBlacklist: false,
    ttlMs: TOR_EXIT_DNSBL_TTL_MS,
    meaning: '实时 Tor 匿名出口节点（dan.me.uk 127.0.0.100）',
  },
  {
    zoneId: 'justspam',
    zone: 'dnsbl.justspam.org',
    name: 'JustSpam',
    code: '127.0.0.2',
    category: 'mail_policy',
    label: 'JustSpam 邮件策略黑名单',
    deltaWeight: 1,
    canCap: true,
    exemptOnAccessSingle: true,
    includeInAiActiveBlacklist: true,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: 'JustSpam 垃圾邮件策略黑名单（127.0.0.2）',
  },
  ...SPAMHAUS_ZEN_CODE_SPECS.map((spec): DnsblRuleEntry => ({
    zoneId: 'spamhaus_zen',
    zone: 'zen.spamhaus.org',
    name: 'Spamhaus ZEN',
    code: spec.code,
    category: spec.category,
    label: spec.label,
    deltaWeight: spec.deltaWeight,
    canCap: spec.canCap,
    exemptOnAccessSingle: spec.exemptOnAccessSingle,
    includeInAiActiveBlacklist: spec.includeInAiActiveBlacklist,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: spec.meaning,
  })),
  ...SPAMRATS_AUTH_CODE_SPECS.map((spec): DnsblRuleEntry => ({
    zoneId: 'spamrats_auth',
    zone: 'auth.spamrats.com',
    name: 'SpamRATS Auth',
    code: spec.code,
    category: spec.category,
    label: spec.label,
    deltaWeight: spec.deltaWeight,
    canCap: spec.canCap,
    exemptOnAccessSingle: spec.exemptOnAccessSingle,
    includeInAiActiveBlacklist: spec.includeInAiActiveBlacklist,
    ttlMs: DEFAULT_DNSBL_TTL_MS,
    meaning: spec.meaning,
  })),
];

const DNSBL_RULE_BY_KEY = new Map<string, DnsblRuleEntry>();
const DNSBL_RULES_BY_ZONE_ID = new Map<DnsblZoneId, DnsblRuleEntry[]>();
const DNSBL_META_BY_KEY = new Map<string, DnsblZoneMeta>();

for (const meta of ALL_DNSBL_ZONES_META) {
  DNSBL_META_BY_KEY.set(meta.id.toLowerCase(), meta);
  DNSBL_META_BY_KEY.set(meta.name.toLowerCase(), meta);
  DNSBL_META_BY_KEY.set(meta.zone.toLowerCase(), meta);
}

for (const rule of DNSBL_RULES_TABLE) {
  DNSBL_RULE_BY_KEY.set(`${rule.zoneId}:${rule.code}`, rule);
  const existing = DNSBL_RULES_BY_ZONE_ID.get(rule.zoneId) ?? [];
  existing.push(rule);
  DNSBL_RULES_BY_ZONE_ID.set(rule.zoneId, existing);
}

export function getDnsblZoneMeta(zoneIdOrName: string): DnsblZoneMeta | null {
  if (!zoneIdOrName) return null;
  return DNSBL_META_BY_KEY.get(zoneIdOrName.trim().toLowerCase()) ?? null;
}

export function getDnsblRule(zoneId: string, code: string): DnsblRuleEntry | null {
  const meta = getDnsblZoneMeta(zoneId);
  if (!meta) return null;
  return DNSBL_RULE_BY_KEY.get(`${meta.id}:${code.trim()}`) ?? null;
}

export interface ResolvedDnsblZoneRules {
  zoneId: DnsblZoneId | null;
  name: string;
  category: DnsblCategory;
  matchedRules: DnsblRuleEntry[];
  deltaWeight: number;
  canCap: boolean;
  exemptOnAccessSingle: boolean;
  includeInAiActiveBlacklist: boolean;
  ttlMs: number;
  meaning: string;
}

const CATEGORY_SEVERITY_ORDER: readonly DnsblCategory[] = [
  'tor_exit',
  'attack',
  'proxy_abuse',
  'mail_policy',
  'policy_info',
];

function pickDominantCategory(categories: DnsblCategory[]): DnsblCategory {
  for (const cat of CATEGORY_SEVERITY_ORDER) {
    if (categories.includes(cat)) return cat;
  }
  return categories[0] ?? 'policy_info';
}

/**
 * 依据 DNSBL_RULES_TABLE 统一解析某个 zone 命中的分类、权重、封顶资格、豁免资格与 AI 活跃黑名单资格。
 * - 若为未登记 zone 或提供了返回码但全部未知：安全降级为 policy_info（0 扣分、不封顶、不进 AI 黑名单）。
 * - 若同一查询同时返回多个码（如 Spamhaus ZEN `[127.0.0.4, 127.0.0.11]`）：
 *   忽略无害 policy_info 码掩盖，确保 XBL/SBL 等实质恶意码完整生效。
 * - 若未提供 codes（兼容旧缓存仅存名称的情况）：除 Spamhaus ZEN 强制要求返回码外，其余按该 zone 默认规则解析。
 */
export function resolveDnsblZoneRules(
  zoneIdOrName: string,
  codes?: readonly string[],
): ResolvedDnsblZoneRules {
  const meta = getDnsblZoneMeta(zoneIdOrName);
  if (!meta) {
    return {
      zoneId: null,
      name: zoneIdOrName,
      category: 'policy_info',
      matchedRules: [],
      deltaWeight: 0,
      canCap: false,
      exemptOnAccessSingle: true,
      includeInAiActiveBlacklist: false,
      ttlMs: DEFAULT_DNSBL_TTL_MS,
      meaning: `${zoneIdOrName} 未登记 DNSBL 信号（降级不扣分）`,
    };
  }

  const normalizedCodes = (codes ?? []).map((c) => c.trim()).filter(Boolean);
  const matchedRules: DnsblRuleEntry[] = [];
  for (const c of normalizedCodes) {
    const r = DNSBL_RULE_BY_KEY.get(`${meta.id}:${c}`);
    if (r) matchedRules.push(r);
  }

  // 提供了具体返回码，但没有任何一条命中已登记码表 -> 严禁按 attack 兜底，一律降级为 0 扣分
  if (normalizedCodes.length > 0 && matchedRules.length === 0) {
    return {
      zoneId: meta.id,
      name: meta.name,
      category: 'policy_info',
      matchedRules: [],
      deltaWeight: 0,
      canCap: false,
      exemptOnAccessSingle: true,
      includeInAiActiveBlacklist: false,
      ttlMs: meta.defaultTtlMs,
      meaning: `${meta.name} 返回未收录状态码（${normalizedCodes.join(', ')}，降级不扣分）`,
    };
  }

  if (matchedRules.length > 0) {
    const actionableRules = matchedRules.filter((r) => r.category !== 'policy_info');
    const effectiveRules = actionableRules.length > 0 ? actionableRules : matchedRules;
    const category = pickDominantCategory(effectiveRules.map((r) => r.category));
    const deltaWeight = Math.max(...effectiveRules.map((r) => r.deltaWeight));
    const canCap = effectiveRules.some((r) => r.canCap);
    const exemptOnAccessSingle = effectiveRules.every((r) => r.exemptOnAccessSingle);
    const includeInAiActiveBlacklist = effectiveRules.some(
      (r) => r.includeInAiActiveBlacklist,
    );
    const ttlMs = Math.min(...effectiveRules.map((r) => r.ttlMs));
    const meaning = effectiveRules.map((r) => r.meaning).join('；');
    return {
      zoneId: meta.id,
      name: meta.name,
      category,
      matchedRules,
      deltaWeight,
      canCap,
      exemptOnAccessSingle,
      includeInAiActiveBlacklist,
      ttlMs,
      meaning,
    };
  }

  // Spamhaus ZEN 同时混杂 PBL 动态提示与 SBL/XBL 恶意源，缺少返回码时绝不盲扣
  if (meta.id === 'spamhaus_zen') {
    return {
      zoneId: meta.id,
      name: meta.name,
      category: 'policy_info',
      matchedRules: [],
      deltaWeight: 0,
      canCap: false,
      exemptOnAccessSingle: true,
      includeInAiActiveBlacklist: false,
      ttlMs: meta.defaultTtlMs,
      meaning: 'Spamhaus ZEN 缺少具体返回码（降级不扣分）',
    };
  }

  // 无 code 时兼容旧格式：使用该 zone 的主规则属性
  const zoneRules = DNSBL_RULES_BY_ZONE_ID.get(meta.id) ?? [];
  const strictRules = zoneRules.filter((r) => r.canCap);
  const sampleRules = strictRules.length > 0 ? strictRules : zoneRules;
  return {
    zoneId: meta.id,
    name: meta.name,
    category: meta.defaultCategory,
    matchedRules: [],
    deltaWeight: sampleRules.length > 0 ? Math.max(...sampleRules.map((r) => r.deltaWeight)) : 0,
    canCap: sampleRules.some((r) => r.canCap),
    exemptOnAccessSingle:
      sampleRules.length === 0 || sampleRules.every((r) => r.exemptOnAccessSingle),
    includeInAiActiveBlacklist: sampleRules.some((r) => r.includeInAiActiveBlacklist),
    ttlMs: meta.defaultTtlMs,
    meaning:
      meta.defaultCategory === 'tor_exit'
        ? '实时 Tor 匿名出口节点（dan.me.uk）'
        : `${meta.name} 实时黑名单命中`,
  };
}

export const MAIL_POLICY_DNSBL_NAMES: ReadonlySet<string> = new Set(
  DNSBL_RULES_TABLE.filter((r) => r.category === 'mail_policy').map((r) => r.name),
);

export const ATTACK_DNSBL_NAMES: ReadonlySet<string> = new Set(
  DNSBL_RULES_TABLE.filter((r) => r.category === 'attack').map((r) => r.name),
);

export const PROXY_ABUSE_DNSBL_NAMES: ReadonlySet<string> = new Set(
  DNSBL_RULES_TABLE.filter((r) => r.category === 'proxy_abuse').map((r) => r.name),
);

export const TOR_EXIT_DNSBL_NAMES: ReadonlySet<string> = new Set(
  DNSBL_RULES_TABLE.filter((r) => r.category === 'tor_exit').map((r) => r.name),
);

export const POLICY_INFO_DNSBL_NAMES: ReadonlySet<string> = new Set(
  DNSBL_RULES_TABLE.filter((r) => r.category === 'policy_info').map((r) => r.name),
);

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

  blocklistDe: {
    delta: -12,
    cap: 62,
  },

  externalAbuser: {
    delta: -16,
    cap: 62,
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
    capXbl: 35,
  },

  vpnConfirmed: {
    delta: -26,
    cap: 58,
  },

  cloudflareWarp: {
    delta: -32,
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

  subleasedHosting: {
    delta: 0,
    cap: 75,
  },

  asnHighBotTraffic: {
    minBotRatio: 0.75,
    delta: -8,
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
    delta: -6,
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
    description: '未见明显滥用记录，网络类型请另看家宽、移动或骨干网等标识。',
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
export const CLEAN_BACKBONE_SCORE = C.baseScore + C.backboneTransit.delta;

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
    source: 'SecOps Tor Exit List (MIT) + dan.me.uk Tor Exit + 合规外部情报源',
    reason: '公开 Tor 出口节点（含离线名单、dan.me.uk 实时列表与外部合规源 Tor 判定，三者去重不重复扣分，保留 Anycast 保护）在几乎所有主流网站与 AI 平台都会触发拦截或高强度验证。',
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
    reason: '所属整个自治系统被 Spamhaus ASN-DROP 收录，整网信誉极差；若原判为住宅家宽，同步降为“运营商网络 · 未确认家宽”，不改判为机房或代理。',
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
    id: 'blocklist_de',
    group: 'reputation',
    signal: 'Blocklist.de 实时攻击源（离线精确库，与 IPsum 去重）',
    delta: `${C.blocklistDe.delta}`,
    cap: `≤ ${C.blocklistDe.cap}`,
    numericDelta: C.blocklistDe.delta,
    numericCap: C.blocklistDe.cap,
    source: 'Blocklist.de all.txt',
    reason: '命中全量实时攻击源（SSH/Web/暴力破解等）；若已命中 IPsum 则去重不重复扣分。',
  },
  {
    id: 'realtime_dnsbl',
    group: 'reputation',
    signal: '实时 DNSBL 黑名单（DoH + Unbound 精确返回码）',
    delta: `-${C.dnsbl.perHit}/家（上限 -${C.dnsbl.maxDelta}；叠 IPsum≥3 为 -${C.dnsbl.overlappedPerHit}/家 上限 -${C.dnsbl.overlappedMaxDelta}）`,
    cap: `单家 ≤ ${C.dnsbl.capSingle} / 多家 ≤ ${C.dnsbl.capMulti} / XBL ≤ ${C.dnsbl.capXbl}`,
    numericDelta: -C.dnsbl.perHit,
    numericCap: C.dnsbl.capSingle,
    source: 'Cloudflare DoH + Unbound 实时 DNSBL',
    reason: '实时核验 SpamCop、Barracuda、Blocklist.de、UCEPROTECT L1、S5H、DroneBL、0spam、dan.me.uk Tor Exit、JustSpam 及 Unbound 通道 Spamhaus ZEN / SpamRATS Auth；ZEN 127.0.0.10/11 (PBL) 为策略提示计 0 分，127.0.0.4..7 (XBL) 触发 ≤ 35 封顶并标代理滥用，127.0.0.9 与离线 DROP 去重；未收录码与未知列表一律降级不扣分。',
  },
  {
    id: 'dnsbl_residential_exempt',
    group: 'exemption',
    signal: '接入网段单家邮件策略 DNSBL 与移动 CGNAT 豁免',
    delta: '0',
    cap: '不触发上限',
    numericDelta: 0,
    numericCap: null,
    source: 'Cloudflare DoH 实时 DNSBL',
    reason: '宽带与未确认运营商接入网动态拨号段常被单家邮件策略列表（Barracuda / SpamCop / UCEPROTECT L1 / S5H / 0spam / JustSpam）默认屏蔽直发 SMTP；仅当属于接入网络、离线黑名单全清白且仅命中 1 家邮件策略列表时免扣分提示。移动蜂窝（CGNAT 共享出口）命中 DroneBL 亦不归责给当前用户（计 0 分提示）。攻击/扫描/代理类名单（如 Blocklist.de、非移动段 DroneBL）与骨干网/机房均不豁免。',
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
    signal: '商业 VPN（区分外部标注 / 服务器入口 / 已验证出口）',
    delta: `${C.vpnConfirmed.delta}`,
    cap: `≤ ${C.vpnConfirmed.cap}`,
    numericDelta: C.vpnConfirmed.delta,
    numericCap: C.vpnConfirmed.cap,
    source: 'Joe12387 VPN Lists (CC0) + 自有库 VPN 主机名解析 + proxycheck（带厂商名）',
    reason: '已知主流商业 VPN 共享节点（区分已验证的 VPN 出口、VPN 服务器入口与外部来源标注的 VPN）；外部源无厂商名的 VPN/机房类泛标不参与判型与计分。',
  },
  {
    id: 'cloudflare_warp',
    group: 'hard_cap',
    signal: 'Cloudflare WARP 共享隧道出口',
    delta: `${C.cloudflareWarp.delta}`,
    cap: `≤ ${C.cloudflareWarp.cap}`,
    numericDelta: C.cloudflareWarp.delta,
    numericCap: C.cloudflareWarp.cap,
    source: 'Cloudflare WARP Egress Ranges',
    reason: '属于 Cloudflare WARP 消费级共享隧道出口，从常规 CDN Anycast 豁免中剥离并按隧道代理口径扣分封顶。',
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
    id: 'subleased_hosting',
    group: 'type_origin',
    signal: '运营商子段外租托管（伪双 ISP）',
    delta: `${C.subleasedHosting.delta}`,
    cap: `≤ ${C.subleasedHosting.cap}`,
    numericDelta: C.subleasedHosting.delta,
    numericCap: C.subleasedHosting.cap,
    source: 'RDAP 直接登记 / FCrDNS PTR / 外部多源交叉反证',
    reason: '原 BGP ASN 属于宽带运营商，但实际子段通过 RDAP/PTR/多源实证外租给了云厂商或托管机房，撤销宽带白名单并施加上限。',
  },
  {
    id: 'asn_high_bot_traffic',
    group: 'reputation',
    signal: `ASN 近 30 天机器流量占比 ≥ ${Math.round(C.asnHighBotTraffic.minBotRatio * 100)}%`,
    delta: `${C.asnHighBotTraffic.delta}`,
    cap: '无硬上限（已验证真家宽与 Anycast 豁免）',
    numericDelta: C.asnHighBotTraffic.delta,
    numericCap: null,
    source: 'Cloudflare Radar HTTP Bot Class',
    reason: '所属 ASN 近 30 天自动化请求比例显著偏高；仅作轻度背景扣分，不设硬封顶且不标单 IP 滥用，已验证真家宽与 Anycast 免疫。',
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
    signal: '纯骨干转接 / 批发传输 / IXP 网络',
    delta: `${C.backboneTransit.delta}`,
    cap: `无硬上限（仅扣骨干网属性时为 ${CLEAN_BACKBONE_SCORE} 分）`,
    numericDelta: C.backboneTransit.delta,
    numericCap: null,
    source: 'PeeringDB / CAIDA / IPQC 骨干 ASN 名单',
    reason: '骨干网角色说明流量经由转接或交换网络，单凭这一点无法推定托管或滥用。属性扣分与移动网络相同，替代常规商业宽带扣分。黑名单和代理标记另计。',
  },
  {
    id: 'isp_unverified',
    group: 'type_origin',
    signal: '运营商网络 · 未确认家宽 / 疑似转租',
    delta: `${C.ispUnverified.delta}`,
    cap: '无硬上限（干净时约 96 分）',
    numericDelta: C.ispUnverified.delta,
    numericCap: null,
    source: 'ipverse/as-metadata + Cloudflare DoH PTR + RDAP 已核验租赁名单',
    reason: '所属 ASN 登记为运营商（ISP），但暂缺家庭宽带接入段（access_provider）、白名单或正向回验 PTR 归属证据，仅作轻微区分扣分；直属登记主体命中已核验 IP 租赁名单时标为“运营商网络 · 疑似转租”（首月不额外扣分）；仍享单家邮件策略 DNSBL 豁免。',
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
    purpose: 'ASN 号、路由前缀与第二离线地理交叉对照库（上游源自 RouteViews 与 RIPE RIS BGP 采集）',
    license: 'PDDL v1.0',
  },
  {
    name: 'RouteViews & RIPE RIS（BGP 观测与 ASN 前缀源）',
    purpose: '全球多采集点 BGP AS 路径与前缀可见性观测基础数据源（用于观测邻接展示与 ASN 前缀覆盖）',
    license: 'CC BY 4.0（署名与官方说明）',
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
    purpose: '5 天高置信代理 Bot 活跃段清单（参与代理计分）；1 天代理名单作为独立非计分提示字段（保留最近 7 天并集，按上游快照日期记录最后观测时间）',
    license: 'MIT',
  },
  {
    name: 'proxycheck.io（合规多源之一）',
    purpose: '仅展示类型与厂商名：带厂商名 VPN 计分、Tor 接入 Tor 规则、SOCKS/HTTP 等代理标记首月仅提示不计分、无厂商名 VPN/机房泛标不参与判型与计分、risk 分值不展示不映射；缓存自上游观测起最长 72 小时',
    license: 'proxycheck.io 服务条款合规使用',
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
    purpose: '合规免费在线地理验证与 9 家实时 DNSBL 核验（SpamCop / Barracuda / Blocklist.de / UCEPROTECT L1 / S5H / DroneBL / 0spam / dan.me.uk Tor Exit / JustSpam；绝不使用非商用 ip-api.com 免费版或违约源）',
    license: '允许免费商用 / 公开 DNSBL',
  },
  {
    name: 'DroneBL / 0spam / dan.me.uk Tor Exit / JustSpam',
    purpose: '新增 4 家商用合规免费实时 DNSBL（覆盖开放代理/滥用 VPN、攻击肉鸡、实时 Tor 出口与邮件反垃圾）',
    license: '商用免费 / 无查询限制公开列表',
  },
] as const;
