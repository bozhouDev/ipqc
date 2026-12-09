/**
 * NodeSeek / 论坛评测帖 Markdown 卡片与结构化结果摘要导出器
 *
 * 隐私与合规红线（P0/P1 全链路封死隐私旁路）：
 * - maskPrimaryIp 默认 true（公开分享安全）；传 maskIp 时向后兼容映射为 maskPrimaryIp；
 * - maskSecondaryIps 始终默认 true（即使验收者主动显示目标主 IP，也强制脱敏 WebRTC 第二公网 IP、分流额外 IP 等非目标地址）；
 * - 对标题、邻居摘要、WebRTC 结论、DNS 结论、总评、平台依据与底部链接做全字段脱敏，杜绝明文泄漏；
 * - 默认仅导出干净的 IP 维度表格（includeEnvironment 默认 false，避免公开分享意外泄露本机环境）；
 * - 若导出时尚有异步探针未完成，在卡片内明确标注未完成维度；
 * - 平台状态严格只用「地区可访问 / IP 有风险 / 地区不支持 / 测不到」，绝不出现「能用」二字。
 */

import {
  PLATFORM_DISCLAIMER,
  PLATFORM_STATUS_LABELS,
  type FullScanState,
  type PlatformId,
  type PlatformVerdict,
} from '@/types/ipqc';
import { resolvePlatformDisplayLabel } from './ai-platforms';
import { maskIpAddress, sanitizeIpsInText } from './utils';

export { maskIpAddress };

export interface MarkdownExportOptions {
  /** 站点根地址，默认 https://ipqc.cc */
  siteUrl?: string;
  /** 是否脱敏主目标 IP（默认 true，公开分享安全） */
  maskPrimaryIp?: boolean;
  /** 是否脱敏除主目标外的所有次级公网 IP（如 WebRTC 第二地址、分流国内 IP），始终默认 true */
  maskSecondaryIps?: boolean;
  /** 向后兼容旧字段：若未显式传入 maskPrimaryIp，则沿用 maskIp */
  maskIp?: boolean;
  /** 报告日期标识（可选，未传时输出检测日期，不再伪造不可验证编号） */
  reportNo?: string;
  /** 是否附带本机环境与分流明细（默认 false，公开分享只导 IP 维度；lookup 模式始终忽略） */
  includeEnvironment?: boolean;
}

export interface StructuredExportSummary {
  reportDate: string;
  modelVersion: string;
  generatedAt: string;
  mode: FullScanState['mode'];
  ip: string | null;
  score: number | null;
  gradeLabel: string;
  ipTypeLabel: string;
  nativeLabel: string;
  asn: string;
  location: string;
  neighborSummary: string;
  headline: string;
  pendingDimensions: string[];
  platforms: Record<
    PlatformId,
    {
      label: string;
      displayLabel: string;
      seenCountry: string | null;
      evidence: string;
      routingConsistent?: boolean | null;
      diagnosticsSummary?: string | null;
      endpoints?: Array<{
        role: string;
        host: string;
        country: string | null;
        colo: string | null;
        latencyMs: number | null;
        status: string;
      }>;
    } | null
  >;
  environment: {
    status: string;
    consistencyScore: number;
    chineseTraceLevel: string;
    headline: string;
  } | null;
  topSuggestions: Array<{ priority: number; title: string; action: string }>;
  sourceUrl: string;
}

/**
 * 保留向后兼容导出：生成日期标识（如 2026-12-09）
 */
export function generateReportNumber(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `QC-${yyyy}${mm}${dd}-${hh}${min}`;
}

export function formatReportDate(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * 列出导出时尚未完成的异步检测维度（供卡片与导出图诚实标注）
 */
export function getPendingDimensions(state: FullScanState): string[] {
  if (state.phase === 'complete') return [];
  const pending: string[] = [];
  if (!state.ipReport) pending.push('IP 纯净度评估');
  if (state.mode === 'self') {
    if (!state.egress) pending.push('多站出口与双栈');
    if (!state.webrtc) pending.push('WebRTC 地址对比');
    if (!state.dns) pending.push('DNS 解析服务商');
    if (!state.environment) pending.push('本机设置核对');
    if (!state.platforms.claude) pending.push('Claude 接口探测');
    if (!state.platforms.chatgpt) pending.push('ChatGPT 接口探测');
    if (!state.platforms.gemini) pending.push('Gemini 接口探测');
  }
  return pending;
}

/**
 * 按当前分享脱敏配置统一净化任意文本中的主/次 IP
 */
export function sanitizeTextForExport(
  text: string,
  options: {
    primaryIp?: string | null;
    maskPrimaryIp?: boolean;
    maskSecondaryIps?: boolean;
  } = {},
): string {
  return sanitizeIpsInText(text, {
    primaryIp: options.primaryIp ?? null,
    maskPrimaryIp: options.maskPrimaryIp ?? true,
    maskSecondaryIps: options.maskSecondaryIps ?? true,
  });
}

function formatLocation(state: FullScanState): string {
  const geo = state.ipReport?.geo.primary;
  if (!geo) return '未知';
  const segments = [geo.countryName || geo.countryCode, geo.city].filter(Boolean);
  return segments.length > 0 ? segments.join(' · ') : '未知';
}

function formatAsn(state: FullScanState): string {
  const asn = state.ipReport?.asn;
  if (!asn || (!asn.asn && !asn.org)) return '未知';
  const parts = [asn.asn ? `AS${asn.asn}` : null, asn.org].filter(Boolean);
  return parts.join(' ');
}

function formatRiskSummary(state: FullScanState): string {
  const flags = state.ipReport?.flags;
  if (!flags) return '暂无数据';
  const hits: string[] = [];
  if (flags.isTor) hits.push('Tor 出口');
  if (flags.inSpamhausDrop) hits.push('Spamhaus DROP');
  if (flags.inAsnDrop) hits.push('Spamhaus ASN-DROP');
  if (flags.ipsumHits > 0) hits.push(`IPsum 命中 ${flags.ipsumHits} 源`);
  if (flags.inBitwire) hits.push('命中 Bitwire 黑名单');
  if (flags.isBotProxy) hits.push('Avastel 代理 Bot 网段');
  if (flags.effectiveDnsblHits && flags.effectiveDnsblHits.length > 0) {
    hits.push(`实时 DNSBL 命中 ${flags.effectiveDnsblHits.length} 家`);
  }
  if (flags.isVpn) hits.push(flags.vpnProvider ? `商业 VPN (${flags.vpnProvider})` : 'VPN');
  if (flags.isProxy) hits.push('代理/中继');
  if (flags.isRelay) hits.push('Apple 私密转发');
  if (flags.isAbuser && hits.length === 0) hits.push('近期滥用记录');
  if (flags.isDatacenter) {
    hits.push(flags.cloudProvider ? `机房 (${flags.cloudProvider})` : '数据中心/机房');
  }
  return hits.length > 0 ? hits.join(' / ') : '本次查询名单未见命中';
}

function getPlatformExportLabel(p: PlatformVerdict): string {
  if (p.displayLabel) return p.displayLabel;
  if (p.evidenceBasis && p.riskTone) {
    return resolvePlatformDisplayLabel({
      status: p.status,
      evidenceBasis: p.evidenceBasis,
      apiProbeStatus: p.apiProbeStatus ?? 'unverified',
      riskTone: p.riskTone,
    });
  }
  return PLATFORM_STATUS_LABELS[p.status];
}

function formatExportLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms) || ms < 0) return '—';
  const rounded = Math.round(ms);
  return rounded >= 1000 ? `${(rounded / 1000).toFixed(2)}s` : `${rounded}ms`;
}

function formatEndpointMatrixSummary(p: PlatformVerdict): string | null {
  if (!p.endpoints || p.endpoints.length === 0) return null;
  const items = p.endpoints.map((ep) => {
    const shortRole =
      ep.role === '网页端'
        ? '网页'
        : ep.role === 'API 接口'
          ? 'API'
          : ep.role === '开发者控制台'
            ? '控制台'
            : ep.role === 'Console 控制台'
              ? 'Console'
              : ep.role;
    const lat = ep.reachable && ep.latencyMs !== null ? formatExportLatency(ep.latencyMs) : '异常';
    return `${shortRole} ${lat}`;
  });
  const routingTag =
    p.diagnostics?.routingConsistent === true
      ? '出口一致'
      : p.diagnostics?.routingConsistent === false
        ? '跨域名分流'
        : null;
  return `${p.name}：${items.join(' / ')}${routingTag ? `（${routingTag}）` : ''}`;
}

function platformIcon(p: PlatformVerdict): string {
  if (p.status === 'accessible') return '🟢';
  if (p.status === 'risky' && p.riskTone === 'datacenter-only') return '🔵';
  if (p.status === 'risky') return '🟡';
  if (p.status === 'unsupported') return '🔴';
  return '⚪';
}

/**
 * 生成适合 NodeSeek / linux.do VPS 评测帖的一键复制 Markdown 评测卡片
 */
export function generateMarkdownCard(
  state: FullScanState,
  options: MarkdownExportOptions = {},
): string {
  const siteUrl = (options.siteUrl ?? 'https://ipqc.cc').replace(/\/+$/, '');
  const maskPrimaryIp = options.maskPrimaryIp ?? options.maskIp ?? true;
  const maskSecondaryIps = options.maskSecondaryIps ?? true;

  const report = state.ipReport;
  const rawIp = report?.ip ?? state.targetIp ?? state.whoami?.ip ?? null;
  const sanitize = (input: string) =>
    sanitizeTextForExport(input, {
      primaryIp: rawIp,
      maskPrimaryIp,
      maskSecondaryIps,
    });

  const displayIp = rawIp ? (maskPrimaryIp ? maskIpAddress(rawIp) : rawIp) : '未知 IP';
  const reportDate = formatReportDate(state.completedAt ?? state.startedAt ?? report?.queriedAt);
  const modelVersion = report?.score.modelVersion ?? 'v1.3';
  const modeLabel = state.mode === 'lookup' ? '指定 IP 查询' : '本机出口自检';

  const scoreText =
    report?.score.value !== null && report?.score.value !== undefined
      ? `**${report.score.value} / 100**（${report.score.label}）`
      : `**${report?.score.label ?? '证据不足'}**`;

  const nativeDetail =
    report?.nativeCheck.registeredCountry && report?.nativeCheck.locatedCountry
      ? `（登记 ${report.nativeCheck.registeredCountry} / 定位 ${report.nativeCheck.locatedCountry}）`
      : '';

  const geoDiscrepancyNote =
    report?.geo.discrepancyLevel === 'country'
      ? ' ⚠️ 多库国家有分歧'
      : report?.geo.discrepancyLevel === 'city'
        ? '（城市细粒度略有差异）'
        : '';

  const lines: string[] = [
    `### IP 质检报告 · \`${displayIp}\`（${modeLabel} · ${reportDate}）`,
    '',
    '| 质检维度 | 结论 |',
    '| :--- | :--- |',
    `| **IP 纯净度** | ${scoreText} |`,
    `| **网络类型** | ${report?.ipTypeLabel ?? '未知类型'} |`,
    `| **登记与定位** | ${report?.nativeCheck.label ?? '无法判定'}${nativeDetail} |`,
    `| **ASN / 机构** | ${formatAsn(state)} |`,
    `| **归属地** | ${formatLocation(state)}${geoDiscrepancyNote} |`,
    `| **风险信号** | ${formatRiskSummary(state)} |`,
    `| **同网段邻居** | ${sanitize(report?.neighbor.summary ?? '暂无数据')} |`,
  ];

  // AI 平台网络层面状态
  const platformIds: PlatformId[] = ['claude', 'chatgpt', 'gemini'];
  const platformEntries = platformIds
    .map((id) => state.platforms[id])
    .filter((v): v is NonNullable<typeof v> => v !== null);

  if (platformEntries.length > 0) {
    const platSummary = platformEntries
      .map((p) => {
        const label = getPlatformExportLabel(p);
        const country = p.seenCountry ? ` · ${p.seenCountry}` : '';
        const basisTag = p.evidenceBasis === 'ip-inferred' ? '（按地区推断）' : '';
        return `${platformIcon(p)} ${p.name}：${label}${country}${basisTag}`;
      })
      .join(' ｜ ');
    lines.push(`| **AI 平台（网络层）** | ${platSummary} |`);

    // 多域名实测耗时与出口一致性明细（自检模式下有实测端点时展示）
    if (state.mode === 'self') {
      const endpointSummaries = platformEntries
        .map((p) => formatEndpointMatrixSummary(p))
        .filter((s): s is string => Boolean(s));
      if (endpointSummaries.length > 0) {
        lines.push(`| **多域名实测耗时** | ${sanitize(endpointSummaries.join(' ｜ '))} |`);
      }
    }
  }

  // 环境与分流明细：默认不随公开评测卡附带，显式开启时仍强制脱敏所有次级公网 IP
  const shouldIncludeEnv = options.includeEnvironment ?? false;
  if (shouldIncludeEnv && state.mode === 'self') {
    if (state.webrtc?.data) {
      lines.push(`| **WebRTC 对比** | ${sanitize(state.webrtc.conclusion)} |`);
    }
    if (state.dns?.data) {
      lines.push(
        `| **DNS 解析服务商${state.dns.data.beta ? '（Beta）' : ''}** | ${sanitize(state.dns.conclusion)} |`,
      );
    }
    if (state.egress?.data) {
      const eg = state.egress.data;
      const v4Str = eg.ipv4 ? sanitize(eg.ipv4) : '本次未测得';
      const v6Str = eg.ipv6 ? sanitize(eg.ipv6) : '本次未测得';
      lines.push(
        `| **双栈与分流** | IPv4: ${v4Str} / IPv6: ${v6Str}（${eg.splitRoutingDetected ? '检测到多站出口差异' : '已测站点出口一致'}） |`,
      );
    }
  }

  if (state.headline) {
    lines.push('', `> **核心结论**：${sanitize(state.headline)}`);
  }

  if (state.mode === 'self') {
    const diagAlerts = platformEntries
      .map((p) => {
        const notes = [p.diagnostics?.splitRoutingNote, p.diagnostics?.latencyGapNote].filter(
          (n): n is string => Boolean(n),
        );
        return notes.length > 0 ? `${p.name}：${notes.join(' ')}` : null;
      })
      .filter((n): n is string => Boolean(n));
    if (diagAlerts.length > 0) {
      lines.push(`> **多域名排障提示**：${sanitize(diagAlerts.join('；'))}`);
    }
  }

  const pending = getPendingDimensions(state);
  if (pending.length > 0) {
    lines.push(`> *说明：导出时尚有部分异步检测未完成（未完成项：${pending.join('、')}）。*`);
  }

  if (platformEntries.length > 0) {
    lines.push(`> *注：AI 平台标签${PLATFORM_DISCLAIMER}。*`);
  }

  // 严格防链接旁路泄露：只有 lookup 模式且显式允许公开主 IP 时才拼 /?ip=
  const targetLink =
    state.mode === 'lookup' && rawIp && !maskPrimaryIp
      ? `${siteUrl}/?ip=${encodeURIComponent(rawIp)}`
      : siteUrl;

  lines.push(
    `> 检测来源：[ipqc.cc 中文 IP 纯净度质检](${targetLink})（公开规则 ${modelVersion} · 地理数据 DB-IP · 中立无广）`,
  );

  return lines.join('\n');
}

/**
 * 生成结构化结果摘要对象（默认同样遵循主/次 IP 脱敏）
 */
export function generateStructuredSummary(
  state: FullScanState,
  options: {
    siteUrl?: string;
    maskPrimaryIp?: boolean;
    maskSecondaryIps?: boolean;
  } = {},
): StructuredExportSummary {
  const siteUrl = (options.siteUrl ?? 'https://ipqc.cc').replace(/\/+$/, '');
  const maskPrimaryIp = options.maskPrimaryIp ?? true;
  const maskSecondaryIps = options.maskSecondaryIps ?? true;
  const report = state.ipReport;
  const rawIp = report?.ip ?? state.targetIp ?? state.whoami?.ip ?? null;

  const sanitize = (input: string) =>
    sanitizeTextForExport(input, {
      primaryIp: rawIp,
      maskPrimaryIp,
      maskSecondaryIps,
    });

  const buildStructuredPlatform = (p: PlatformVerdict | null) => {
    if (!p) return null;
    const displayLabel = getPlatformExportLabel(p);
    return {
      label: PLATFORM_STATUS_LABELS[p.status],
      displayLabel,
      seenCountry: p.seenCountry ?? null,
      evidence: sanitize(p.evidence),
      routingConsistent: p.diagnostics?.routingConsistent ?? null,
      diagnosticsSummary: p.diagnostics?.summary ? sanitize(p.diagnostics.summary) : null,
      endpoints: p.endpoints?.map((ep) => ({
        role: ep.role,
        host: ep.host,
        country: ep.country,
        colo: ep.colo,
        latencyMs: ep.latencyMs,
        status: ep.status,
      })),
    };
  };

  const platforms: StructuredExportSummary['platforms'] = {
    claude: buildStructuredPlatform(state.platforms.claude),
    chatgpt: buildStructuredPlatform(state.platforms.chatgpt),
    gemini: buildStructuredPlatform(state.platforms.gemini),
  };

  return {
    reportDate: formatReportDate(state.completedAt ?? state.startedAt ?? report?.queriedAt),
    modelVersion: report?.score.modelVersion ?? 'v1.3',
    generatedAt: state.completedAt ?? new Date().toISOString(),
    mode: state.mode,
    ip: rawIp ? (maskPrimaryIp ? maskIpAddress(rawIp) : rawIp) : null,
    score: report?.score.value ?? null,
    gradeLabel: report?.score.label ?? '证据不足',
    ipTypeLabel: report?.ipTypeLabel ?? '未知类型',
    nativeLabel: report?.nativeCheck.label ?? '无法判定',
    asn: formatAsn(state),
    location: formatLocation(state),
    neighborSummary: sanitize(report?.neighbor.summary ?? '暂无数据'),
    headline: sanitize(state.headline),
    pendingDimensions: getPendingDimensions(state),
    platforms,
    environment: state.environment?.data
      ? {
          status: state.environment.status,
          consistencyScore: state.environment.data.consistencyScore,
          chineseTraceLevel: state.environment.data.chineseTraceLevel,
          headline: sanitize(state.environment.data.headline),
        }
      : null,
    topSuggestions: state.suggestions.slice(0, 3).map((item) => ({
      priority: item.priority,
      title: sanitize(item.title),
      action: sanitize(item.action),
    })),
    sourceUrl: siteUrl,
  };
}
