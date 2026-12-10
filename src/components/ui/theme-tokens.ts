import { formatDisplayPtr, maskPtrHostname, maskPtrTemplate } from '@/lib/probes/utils';
import type {
  IpType,
  IpTypeReasonCode,
  PlatformStatus,
  ProbeStatus,
  PtrInfo,
  ScoreGrade,
  ScoreGradeLabel,
} from '@/types/ipqc';

export { formatDisplayPtr, maskPtrHostname, maskPtrTemplate };

export interface TierVisualMeta {
  tier: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  toneVar: string;
  bgVar: string;
  vividVar: string;
  gradeLabel: ScoreGradeLabel;
  shortLabel: string;
  riskLabel: string;
  rangeLabel: string;
  stampMain: string;
  stampSub: string;
  shortDesc: string;
}

export const TIER_META: Record<ScoreGrade, TierVisualMeta> = {
  extremely_clean: {
    tier: 6,
    toneVar: 'var(--tone-tier6)',
    bgVar: 'var(--tone-tier6-bg)',
    vividVar: 'var(--vivid-tier6)',
    gradeLabel: '极度纯净',
    shortLabel: '极净',
    riskLabel: '极低风险',
    rangeLabel: '90–100',
    stampMain: '极度纯净',
    stampSub: 'IPQC CERTIFIED',
    shortDesc: '未见黑名单与异常记录的高信誉接入网段',
  },
  clean: {
    tier: 5,
    toneVar: 'var(--tone-tier5)',
    bgVar: 'var(--tone-tier5-bg)',
    vividVar: 'var(--vivid-tier5)',
    gradeLabel: '纯净',
    shortLabel: '纯净',
    riskLabel: '低风险',
    rangeLabel: '80–89',
    stampMain: '纯净通过',
    stampSub: 'IPQC PASSED',
    shortDesc: '干净企业云、Anycast 基础设施或合规私密转发',
  },
  moderate: {
    tier: 4,
    toneVar: 'var(--tone-tier4)',
    bgVar: 'var(--tone-tier4-bg)',
    vividVar: 'var(--vivid-tier4)',
    gradeLabel: '中性',
    shortLabel: '中性',
    riskLabel: '轻度风控',
    rangeLabel: '65–79',
    stampMain: '中性可用',
    stampSub: 'IPQC NEUTRAL',
    shortDesc: '公共 VPS 机房、跨区广播或零星邻居波动，未命中黑名单',
  },
  mild_risk: {
    tier: 3,
    toneVar: 'var(--tone-tier3)',
    bgVar: 'var(--tone-tier3-bg)',
    vividVar: 'var(--vivid-tier3)',
    gradeLabel: '偏杂',
    shortLabel: '偏杂',
    riskLabel: '中度风控',
    rangeLabel: '50–64',
    stampMain: '建议复核',
    stampSub: 'IPQC NOTICE',
    shortDesc: '高频代理承载网段、单源黑名单或同段轻度污染',
  },
  risky: {
    tier: 2,
    toneVar: 'var(--tone-tier2)',
    bgVar: 'var(--tone-tier2-bg)',
    vividVar: 'var(--vivid-tier2)',
    gradeLabel: '风险偏高',
    shortLabel: '较高',
    riskLabel: '高风险',
    rangeLabel: '30–49',
    stampMain: '风险偏高',
    stampSub: 'IPQC CAUTION',
    shortDesc: '商业 VPN 出口、开放代理、多源黑名单或同段显著污染',
  },
  high_risk: {
    tier: 1,
    toneVar: 'var(--tone-tier1)',
    bgVar: 'var(--tone-tier1-bg)',
    vividVar: 'var(--vivid-tier1)',
    gradeLabel: '极高风险',
    shortLabel: '极高',
    riskLabel: '极高风险',
    rangeLabel: '0–29',
    stampMain: '高危拦截',
    stampSub: 'IPQC HIGH RISK',
    shortDesc: 'Tor 出口、Spamhaus DROP 或多源高危黑名单重度命中',
  },
  insufficient: {
    tier: 0,
    toneVar: 'var(--tone-tier0)',
    bgVar: 'var(--tone-tier0-bg)',
    vividVar: 'var(--vivid-tier0)',
    gradeLabel: '证据不足',
    shortLabel: '不足',
    riskLabel: '暂不评估',
    rangeLabel: '—',
    stampMain: '信息不足',
    stampSub: 'IPQC PENDING',
    shortDesc: '独立信号源不足，不强行输出总分',
  },
};

export function getTierMeta(grade?: ScoreGrade | null): TierVisualMeta {
  if (!grade || !(grade in TIER_META)) {
    return TIER_META.insufficient;
  }
  return TIER_META[grade];
}

export function getPlatformTone(status: PlatformStatus): 'ok' | 'warn' | 'bad' | 'neutral' {
  switch (status) {
    case 'accessible':
      return 'ok';
    case 'risky':
      return 'warn';
    case 'unsupported':
      return 'bad';
    case 'unavailable':
    default:
      return 'neutral';
  }
}

export type PlatformVerdictLike = Pick<
  import('@/types/ipqc').PlatformVerdict,
  'status' | 'label' | 'displayLabel' | 'evidenceBasis' | 'apiProbeStatus' | 'riskTone'
>;

export interface PlatformVisualStyle {
  tone: 'ok' | 'calm' | 'warn' | 'bad' | 'neutral';
  bg: string;
  color: string;
  dot: string;
}

/**
 * 忠实于实测证据的平台展示标题（严禁标题比证据更吓人，绝不出现「能用」二字）
 */
export function getPlatformDisplayLabel(
  verdict: PlatformVerdictLike | null | undefined,
): string {
  if (!verdict) return '测不到';
  if (verdict.displayLabel) return verdict.displayLabel;

  if (verdict.status === 'unsupported' || verdict.riskTone === 'region-restricted') {
    return '地区不支持';
  }

  if (verdict.evidenceBasis === 'ip-inferred') {
    switch (verdict.riskTone) {
      case 'clean':
        return '地区可访问';
      case 'datacenter-only':
        return '地区可访问 · 机房段';
      case 'elevated-risk':
        return '出口有高危风险';
      case 'unknown':
      default:
        return verdict.status === 'accessible'
          ? '地区可访问'
          : verdict.status === 'unavailable'
            ? '暂无法推断'
            : verdict.label;
    }
  }

  if (verdict.apiProbeStatus === 'pass') {
    if (verdict.riskTone === 'datacenter-only') return '接口已连通 · 机房出口';
    if (verdict.riskTone === 'elevated-risk') return '接口已连通 · 出口高风险';
    if (verdict.riskTone === 'clean' || verdict.status === 'accessible') {
      return '接口已连通 · 地区放行';
    }
  }

  if (verdict.status === 'unavailable') return '测不到';
  return verdict.label || '测不到';
}

/**
 * 区分 datacenter-only 的克制提示色（冷静青色）与 elevated-risk 的高危警告色（橙红）
 */
export function getPlatformVisualStyle(
  verdict: PlatformVerdictLike | null | undefined,
): PlatformVisualStyle {
  if (!verdict) {
    return {
      tone: 'neutral',
      bg: 'var(--tone-neutral-bg)',
      color: 'var(--tone-neutral)',
      dot: 'var(--vivid-tier0)',
    };
  }
  if (verdict.status === 'unsupported' || verdict.riskTone === 'region-restricted') {
    return {
      tone: 'bad',
      bg: 'var(--tone-bad-bg)',
      color: 'var(--tone-bad)',
      dot: 'var(--vivid-tier1)',
    };
  }
  if (verdict.status === 'unavailable') {
    return {
      tone: 'neutral',
      bg: 'var(--tone-neutral-bg)',
      color: 'var(--tone-neutral)',
      dot: 'var(--vivid-tier0)',
    };
  }
  if (verdict.status === 'risky') {
    if (verdict.riskTone === 'datacenter-only') {
      return {
        tone: 'calm',
        bg: 'var(--tone-tier4-bg)',
        color: 'var(--tone-tier4)',
        dot: 'var(--vivid-tier4)',
      };
    }
    if (verdict.riskTone === 'elevated-risk') {
      return {
        tone: 'warn',
        bg: 'var(--tone-tier2-bg)',
        color: 'var(--tone-tier2)',
        dot: 'var(--vivid-tier2)',
      };
    }
    return {
      tone: 'warn',
      bg: 'var(--tone-warn-bg)',
      color: 'var(--tone-warn)',
      dot: 'var(--vivid-tier3)',
    };
  }
  return {
    tone: 'ok',
    bg: 'var(--tone-ok-bg)',
    color: 'var(--tone-ok)',
    dot: 'var(--vivid-tier5)',
  };
}

/**
 * 格式化多域名实测耗时：
 * - detailed（排障矩阵）: <1000ms 显示 420ms，>=1000ms 显示 1.85s
 * - compact（首页平台副行）: >=100ms 显示 0.4s / 1.9s，<100ms 显示 45ms
 */
export function formatEndpointLatency(
  ms: number | null | undefined,
  compact = false,
): string {
  if (ms === null || ms === undefined || Number.isNaN(ms) || ms < 0) return '—';
  const rounded = Math.round(ms);
  if (compact) {
    if (rounded >= 100) {
      return `${(rounded / 1000).toFixed(1)}s`;
    }
    return `${rounded}ms`;
  }
  if (rounded >= 1000) {
    return `${(rounded / 1000).toFixed(2)}s`;
  }
  return `${rounded}ms`;
}

export function getProbeTone(status: ProbeStatus): 'ok' | 'warn' | 'bad' | 'neutral' {
  switch (status) {
    case 'ok':
      return 'ok';
    case 'notice':
    case 'risk':
      return 'warn';
    case 'critical':
      return 'bad';
    default:
      return 'neutral';
  }
}

/**
 * 统一映射 IP 网络类型与原因码到视觉语气：
 * - residential / mobile -> ok（绿）
 * - datacenter / backbone_transit -> warn（橙黄提示）
 * - isp_unverified 及其他机构/未知类型 -> neutral（中性灰，绝不标成家宽绿色）
 */
export function getIpTypeTone(
  ipType: IpType,
  reasonCode?: IpTypeReasonCode | null,
): 'ok' | 'warn' | 'bad' | 'neutral' {
  if (ipType === 'residential' || ipType === 'mobile') {
    return 'ok';
  }
  if (ipType === 'datacenter' || reasonCode === 'backbone_transit') {
    return 'warn';
  }
  return 'neutral';
}

export function getToneColors(tone: 'ok' | 'warn' | 'bad' | 'neutral'): {
  background: string;
  color: string;
} {
  if (tone === 'ok') return { background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' };
  if (tone === 'warn') return { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' };
  if (tone === 'bad') return { background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' };
  return { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' };
}

export interface PtrVerificationBadge {
  label: string;
  tone: 'ok' | 'warn' | 'neutral';
}

/**
 * 为 PTR 反向解析状态生成统一的验证状态徽章口径。
 */
export function getPtrVerificationBadges(ptr: PtrInfo | undefined): PtrVerificationBadge[] {
  if (!ptr || ptr.status === 'not_queried') {
    return [{ label: '未查询', tone: 'neutral' }];
  }
  if (ptr.status === 'nxdomain') {
    return [{ label: '无记录', tone: 'neutral' }];
  }
  if (ptr.status === 'error') {
    return [{ label: '查询失败', tone: 'warn' }];
  }
  if (ptr.ownershipVerified && ptr.forwardConfirmed) {
    return [
      { label: '已核验运营商归属', tone: 'ok' },
      { label: 'FCrDNS 正向回验通过', tone: 'ok' },
    ];
  }
  if (ptr.ownershipVerified) {
    return [{ label: '已核验运营商归属', tone: 'ok' }];
  }
  if (ptr.forwardConfirmed) {
    return [{ label: 'FCrDNS 正向回验通过', tone: 'neutral' }];
  }
  return [{ label: '未通过正向回验', tone: 'warn' }];
}

/**
 * 国家代码转中文国家/地区名（纯静态确定性表，保证 SSR 与 CSR 100% 一致）
 */
const COUNTRY_ZH_MAP: Record<string, string> = {
  US: '美国',
  CN: '中国大陆',
  HK: '中国香港',
  TW: '中国台湾',
  MO: '中国澳门',
  JP: '日本',
  SG: '新加坡',
  KR: '韩国',
  GB: '英国',
  UK: '英国',
  DE: '德国',
  FR: '法国',
  CA: '加拿大',
  AU: '澳大利亚',
  NL: '荷兰',
  CH: '瑞士',
  SE: '瑞典',
  NO: '挪威',
  FI: '芬兰',
  DK: '丹麦',
  IE: '爱尔兰',
  IT: '意大利',
  ES: '西班牙',
  PT: '葡萄牙',
  PL: '波兰',
  AT: '奥地利',
  BE: '比利时',
  LU: '卢森堡',
  CZ: '捷克',
  RO: '罗马尼亚',
  BG: '保加利亚',
  HU: '匈牙利',
  GR: '希腊',
  IS: '冰岛',
  UA: '乌克兰',
  RU: '俄罗斯',
  BY: '白俄罗斯',
  IN: '印度',
  VN: '越南',
  TH: '泰国',
  MY: '马来西亚',
  ID: '印度尼西亚',
  PH: '菲律宾',
  TR: '土耳其',
  AE: '阿联酋',
  SA: '沙特阿拉伯',
  IL: '以色列',
  ZA: '南非',
  NZ: '新西兰',
  BR: '巴西',
  MX: '墨西哥',
  AR: '阿根廷',
  CL: '智利',
  CO: '哥伦比亚',
  KP: '朝鲜',
  IR: '伊朗',
  SY: '叙利亚',
  CU: '古巴',
};

export function countryCodeToZhName(code?: string | null): string {
  if (!code) return '未知';
  const upper = code.trim().toUpperCase();
  return COUNTRY_ZH_MAP[upper] ?? upper;
}

/**
 * 国家代码转国旗 Emoji（纯 ASCII 区域指示符运算，无外部图片依赖）
 */
export function countryCodeToFlag(code?: string | null): string {
  if (!code || code.length !== 2) return '🌐';
  const upper = code.toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return '🌐';
  const A = 0x1f1e6;
  return String.fromCodePoint(
    A + (upper.charCodeAt(0) - 65),
    A + (upper.charCodeAt(1) - 65),
  );
}

/**
 * 判断 IP 是否为私网 / 回环 / 链路本地 / 保留地址（前端纵深防御，避免自检首屏闪现 127.0.0.1 等本地地址）
 */
export function isPrivateOrLoopbackIp(raw?: string | null): boolean {
  if (!raw) return false;
  let ip = raw.trim().toLowerCase();
  if (!ip) return false;
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1' || ip === 'localhost') {
    return true;
  }
  // IPv4 private / loopback / link-local / CGNAT / unspecified
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  // IPv6 ULA (fc00::/7), link-local (fe80::/10)
  if (ip.includes(':')) {
    if (/^(?:fc|fd)[0-9a-f]{0,2}:/i.test(ip)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
  }
  return false;
}

/**
 * 隐私打码：保留段首与段尾便于辨识网段特征，同时隐去关键定位段
 */
export function formatDisplayIp(ip: string | null | undefined, masked: boolean): string {
  if (!ip) return '—.—.—.—';
  if (!masked) return ip;
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.***.${parts[3]}`;
    }
  }
  if (ip.includes(':')) {
    const parts = ip.split(':');
    if (parts.length >= 2) {
      return `${parts.slice(0, 2).join(':')}::****`;
    }
  }
  return ip;
}

/**
 * 当开启隐私打码时，同步对文案中内嵌的公网 IPv4 / IPv6（例如 WebRTC 暴露地址）进行脱敏
 */
export function maskIpsInText(text: string, masked: boolean): string {
  if (!masked || !text) return text;
  // IPv4
  let out = text.replace(
    /\b(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g,
    (match) => formatDisplayIp(match, true),
  );
  // IPv6 (至少包含 2 个冒号的十六进制段，避免误伤时间格式 14:28:09)
  out = out.replace(
    /\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}\b/g,
    (match) => {
      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(match)) return match;
      return formatDisplayIp(match, true);
    },
  );
  return out;
}

/**
 * 格式化导出底部检测时间戳（hydration-safe：仅在已有 ISO 字符串时格式化）
 */
export function formatExportTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * 严格前端 IPv4 / IPv6 输入校验
 */
export function isValidIpInput(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  const ipv4Re =
    /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
  if (ipv4Re.test(value)) return true;

  // 严谨 IPv6 校验（含 :: 缩写与分段长度校验）
  if (!value.includes(':') || !/^[0-9a-fA-F:]+$/.test(value)) return false;
  if (value.includes(':::')) return false;
  const doubleColons = value.split('::');
  if (doubleColons.length > 2) return false;
  if (doubleColons.length === 2) {
    const left = doubleColons[0] ? doubleColons[0].split(':') : [];
    const right = doubleColons[1] ? doubleColons[1].split(':') : [];
    if (left.length + right.length > 7) return false;
    return [...left, ...right].every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
  }
  const groups = value.split(':');
  return groups.length === 8 && groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
}

/**
 * 容错提取 IPv4 / IPv6：
 * 支持自动清洗前后空白/引号、`http(s)://ip:port/path`、`socks5://ip:port`、
 * `ip:port`、`[ipv6]:port`、`[ipv6]` 及意外粘贴的 `/cidr` 后缀。
 */
export function extractIpFromUserInput(
  raw: string,
): { ip: string; cleaned: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 已经是干净合法 IP
  if (isValidIpInput(trimmed)) {
    return { ip: trimmed, cleaned: trimmed !== raw };
  }

  let candidate = trimmed
    .replace(/^[\s"'`<>()]+|[\s"'`<>()]+$/g, '')
    .trim();

  // 1. 尝试按 URL 解析（含 http:// / https:// / socks5:// / ss:// 等）
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.replace(/^\[|\]$/g, '');
      if (isValidIpInput(host)) {
        return { ip: host, cleaned: true };
      }
    } catch {
      // 继续走下方手工剥离规则
    }
    candidate = candidate.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  }

  // 去掉可选 user:pass@ 与后续路径/查询/锚点
  const atIdx = candidate.lastIndexOf('@');
  if (atIdx !== -1) {
    candidate = candidate.slice(atIdx + 1);
  }
  candidate = candidate.split(/[/?#]/)[0]?.trim() ?? '';

  // 2. 处理方括号包裹的 IPv6（如 [2606:4700:4700::1111]:443 或 [2606::1]）
  const bracketMatch = candidate.match(/^\[([^\]]+)\](?::\d{1,5})?$/);
  if (bracketMatch) {
    const inner = bracketMatch[1].trim();
    if (isValidIpInput(inner)) {
      return { ip: inner, cleaned: true };
    }
  }

  // 3. 处理 IPv4:port（如 45.76.1.1:8080）
  const v4PortMatch = candidate.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/);
  if (v4PortMatch && isValidIpInput(v4PortMatch[1])) {
    return { ip: v4PortMatch[1], cleaned: true };
  }

  // 4. 处理直接粘贴带 CIDR（如 45.76.1.1/24）
  const rawBase = trimmed.split('/')[0]?.trim().replace(/^\[|\]$/g, '') ?? '';
  if (rawBase && isValidIpInput(rawBase)) {
    return { ip: rawBase, cleaned: true };
  }

  // 5. 直接校验清洗后主体
  const stripped = candidate.replace(/^\[|\]$/g, '');
  if (isValidIpInput(stripped)) {
    return { ip: stripped, cleaned: true };
  }

  // 6. 兜底：从混合文本里提取第一个合法 IPv4（例如节点列表里复制了一小段）
  const embeddedV4 = trimmed.match(
    /\b((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})\b/,
  );
  if (embeddedV4 && isValidIpInput(embeddedV4[1])) {
    return { ip: embeddedV4[1], cleaned: true };
  }

  return null;
}

export interface SampleIpPreset {
  ip: string;
  label: string;
  tag: string;
  dotColor: string;
}

/**
 * 快捷体验样本 IP（覆盖真实代表性家宽 / 知名云 / 公共 VPS / Tor 出口）
 */
export const SAMPLE_IP_PRESETS: SampleIpPreset[] = [
  {
    ip: '73.158.20.5',
    label: '美国家宽样本',
    tag: 'Comcast',
    dotColor: 'var(--vivid-tier5)',
  },
  {
    ip: '1.1.1.1',
    label: 'Cloudflare',
    tag: 'Anycast',
    dotColor: 'var(--vivid-tier4)',
  },
  {
    ip: '45.76.1.1',
    label: 'Vultr 机房样本',
    tag: 'VPS',
    dotColor: 'var(--vivid-tier3)',
  },
  {
    ip: '185.220.101.1',
    label: 'Tor 出口样本',
    tag: '高危',
    dotColor: 'var(--vivid-tier1)',
  },
];

/**
 * 生成质检单号（如 No. QC-20261209-0742）
 * 注意：首帧 SSR 无时间戳时返回固定占位，避免静态预渲染与水合时钟不一致触发 Hydration #418。
 */
export function buildCertificateSerial(dateInput?: string | null, seedScore?: number | null): string {
  if (!dateInput) {
    return 'No. QC-LIVE';
  }
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    return 'No. QC-LIVE';
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const ymd = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const tail =
    typeof seedScore === 'number'
      ? `${pad(Math.min(99, Math.max(0, Math.round(seedScore))))}${pad(d.getSeconds())}`
      : `${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `No. QC-${ymd}-${tail}`;
}
