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
  type AiEnvironmentAssessment,
  type AiRiskFactor,
  type AiRiskTier,
  type FullScanState,
  type PlatformId,
  type PlatformVerdict,
} from '@/types/ipqc';
import { resolvePlatformDisplayLabel } from './ai-platforms';
import type { ExtendedIpReport } from './orchestrator';
import {
  formatDisplayPtr,
  maskIpAddress,
  maskPtrHostname,
  sanitizeIpsInText,
} from './utils';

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
  /** 聚焦平台（/claude /chatgpt /gemini 专属页导出时附带该平台综合环境分与主要风控因子） */
  focusPlatform?: PlatformId;
}

export interface AiExportHighlight {
  platform: PlatformId;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini';
  score: number;
  riskIndex: number;
  tier: AiRiskTier;
  tierLabel: string;
  banLikelihoodLabel: string;
  hardCapApplied: { cap: number; reason: string } | null;
  topRiskFactors: Array<{
    id: string;
    label: string;
    impact: number;
    hardCap?: number;
    severity: AiRiskFactor['severity'];
  }>;
  summary: string;
  disclaimer: string;
  isPartial: boolean;
}

export interface ExportCardOptions {
  focusPlatform?: PlatformId;
  maskPrimaryIp?: boolean;
  maskSecondaryIps?: boolean;
  maskIp?: boolean;
  theme?: 'light' | 'dark';
}

export interface StructuredExportSummary {
  reportDate: string;
  generatedAt: string;
  mode: FullScanState['mode'];
  ip: string | null;
  score: number | null;
  gradeLabel: string;
  ipTypeLabel: string;
  ipTypeEvidence: string | null;
  ptr: string;
  nativeLabel: string;
  asn: string;
  location: string;
  neighborSummary: string;
  anonymousNetworkSummary?: string;
  subleaseSummary?: string;
  asnTrafficSummary?: string;
  externalConsensusSummary?: string;
  exposedServicesSummary?: string;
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
  focusedAssessment?: AiExportHighlight | null;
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
export function getPendingDimensions(
  state: FullScanState,
  options: { includeAiPlatforms?: boolean } = {},
): string[] {
  if (state.phase === 'complete') return [];
  const pending: string[] = [];
  if (!state.ipReport) pending.push('IP 纯净度评估');
  if (state.mode === 'self') {
    if (!state.egress || state.egress.status === 'running') pending.push('多站出口与双栈');
    if (!state.webrtc) pending.push('WebRTC 地址对比');
    if (!state.dns) pending.push('DNS 解析服务商');
    if (!state.environment) pending.push('本机设置核对');
    if (options.includeAiPlatforms ?? true) {
      if (!state.platforms.claude) pending.push('Claude 接口探测');
      if (!state.platforms.chatgpt) pending.push('ChatGPT 接口探测');
      if (!state.platforms.gemini) pending.push('Gemini 接口探测');
    }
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
    ptrHostname?: string | null;
    maskPrimaryIp?: boolean;
    maskSecondaryIps?: boolean;
  } = {},
): string {
  if (!text) return text;
  const maskPrimary = options.maskPrimaryIp ?? true;
  let scrubbed = text;
  if (maskPrimary && options.ptrHostname && options.ptrHostname.trim()) {
    const rawPtr = options.ptrHostname.trim();
    const maskedPtr = maskPtrHostname(rawPtr, true);
    const escaped = rawPtr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    scrubbed = scrubbed.replace(new RegExp(escaped, 'gi'), maskedPtr);
  }
  return sanitizeIpsInText(scrubbed, {
    primaryIp: options.primaryIp ?? null,
    maskPrimaryIp: maskPrimary,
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

function formatVpnRiskLabel(flags: ExtendedIpReport['flags']): string {
  const provider = flags.vpnProvider?.trim() || null;
  if (flags.vpnLabelKind === 'external_labeled') {
    const src = flags.vpnProviderSource?.trim() || '外部来源';
    return provider ? `外部来源标注的 VPN（${src}：${provider}）` : `外部来源标注的 VPN（${src}）`;
  }
  if (flags.vpnLabelKind === 'server_entry') {
    return provider ? `VPN 服务器入口（${provider}）` : 'VPN 服务器入口';
  }
  if (flags.vpnLabelKind === 'verified_exit') {
    return provider ? `已验证的 VPN 出口（${provider}）` : '已验证的 VPN 出口';
  }
  return provider ? `商业 VPN (${provider})` : 'VPN';
}

function formatAnonymousNetworkLine(
  report: ExtendedIpReport | null | undefined,
): string | null {
  const anon = report?.anonymousNetwork;
  if (!anon) return null;
  if (anon.overallState === 'clean') {
    return anon.headline;
  }
  if (anon.overallState === 'partial_unavailable') {
    const unavailableParts = anon.rows
      .filter((r) => r.state === 'unavailable')
      .map((r) => `${r.sourceLabel}：${r.summary}`);
    return unavailableParts.length > 0
      ? `${anon.headline}（${unavailableParts.join('；')}）`
      : anon.headline;
  }
  const hasDynamic = anon.rows.some((r) => r.state === 'hit' && r.isDynamicHint);
  return hasDynamic
    ? `${anon.headline}（住宅代理的出口可能同时有正常家庭用户）`
    : anon.headline;
}

function formatRiskSummary(state: FullScanState): string {
  const report = state.ipReport as ExtendedIpReport | null | undefined;
  const flags = report?.flags;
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
  if (flags.isWarp) hits.push('Cloudflare WARP 出口');
  if (flags.isResidentialProxy) hits.push('商业住宅代理信号');
  if (flags.isSubleased) {
    hits.push(
      report.subleaseInfo?.status === 'subleased_org'
        ? '运营商子段外租'
        : '子段外租托管',
    );
  }
  if (flags.isVpn) hits.push(formatVpnRiskLabel(flags));
  if (flags.isProxy && !flags.isWarp && !flags.isResidentialProxy) hits.push('代理/中继');
  if (flags.isRelay) hits.push('Apple 私密转发');
  if (flags.proxyHint) {
    hits.push(`外部代理提示 (${flags.proxyHint.type}，不计分)`);
  }
  if (flags.avastel1d?.matched) {
    hits.push(`avastel 近期代理观测 (${flags.avastel1d.lastObserved}，不计分)`);
  }
  if (flags.isAbuser && hits.length === 0) hits.push('近期滥用记录');
  if (flags.isDatacenter) {
    hits.push(flags.cloudProvider ? `机房 (${flags.cloudProvider})` : '数据中心/机房');
  }
  if (hits.length > 0) return hits.join(' / ');
  if (
    report?.anonymousNetwork?.overallState === 'partial_unavailable' ||
    report?.dataFreshness.degraded
  ) {
    return '本次已查询名单未见命中（部分来源本次未查询）';
  }
  return '本次查询名单未见命中';
}

function formatSubleaseLine(report: ExtendedIpReport | null | undefined): string | null {
  const sub = report?.subleaseInfo;
  if (!sub) return null;
  const orgs = [
    sub.asnOrg ? `ASN: ${sub.asnOrg}` : null,
    sub.registrantOrg ? `登记: ${sub.registrantOrg}` : null,
  ]
    .filter(Boolean)
    .join(' / ');
  const detail = sub.evidence || orgs;
  return detail ? `${sub.label}（${detail}）` : sub.label;
}

function formatAsnTrafficLine(report: ExtendedIpReport | null | undefined): string | null {
  const t = report?.asnTraffic;
  if (!t || (t.humanRatio === null && t.botRatio === null)) return null;
  const humanStr = t.humanRatio !== null ? `人类 ${(t.humanRatio * 100).toFixed(1)}%` : null;
  const botStr = t.botRatio !== null ? `机器 ${(t.botRatio * 100).toFixed(1)}%` : null;
  const stats = [humanStr, botStr].filter(Boolean).join(' · ');
  return `近 ${t.windowDays} 天 ${stats}（${t.source}）`;
}

function formatExternalConsensusLine(report: ExtendedIpReport | null | undefined): string | null {
  const ec = report?.externalConsensus;
  if (!ec || (ec.checkedSources <= 0 && (ec.skippedSources ?? 0) <= 0)) return null;
  const votes: string[] = [];
  if ((ec.torVotes ?? 0) > 0) votes.push(`Tor ${ec.torVotes}`);
  if (ec.proxyVotes > 0) votes.push(`代理 ${ec.proxyVotes}`);
  if (ec.vpnVotes > 0) votes.push(`VPN ${ec.vpnVotes}`);
  if (ec.hostingVotes > 0) votes.push(`机房 ${ec.hostingVotes}`);
  if (ec.abuserVotes > 0) votes.push(`滥用 ${ec.abuserVotes}`);
  if (
    votes.length === 0 &&
    ec.sources.some((s) => Boolean(s.proxyHintType))
  ) {
    votes.push('代理提示（不计分）');
  }
  const skipNote = (ec.skippedSources ?? 0) > 0 ? `，按策略跳过 ${ec.skippedSources} 源` : '';
  const hasUnavailable =
    ec.succeededSources < ec.checkedSources ||
    ec.sources.some((s) => s.status === 'unavailable');
  if (votes.length > 0) {
    return `${ec.succeededSources}/${ec.checkedSources} 源（${votes.join(' / ')}）${skipNote}`;
  }
  if (hasUnavailable) {
    return `${ec.succeededSources}/${ec.checkedSources} 源（部分来源本次未查询）${skipNote}`;
  }
  if (ec.checkedSources === 0 && (ec.skippedSources ?? 0) > 0) {
    return `外部来源按策略跳过（${ec.skippedSources} 源）`;
  }
  return `${ec.succeededSources}/${ec.checkedSources} 源未见异常标记${skipNote}`;
}

function formatExposedServicesLine(report: ExtendedIpReport | null | undefined): string | null {
  const svc = report?.exposedServices;
  if (!svc || (svc.ports.length === 0 && svc.tags.length === 0)) return null;
  const portPart =
    svc.ports.length > 0 ? `近期观测到对外服务端口：${svc.ports.slice(0, 10).join(', ')}` : '';
  const tagPart = svc.tags.length > 0 ? `标签：${svc.tags.slice(0, 6).join(', ')}` : '';
  return [portPart, tagPart, '中性快照，不单独判定为机房'].filter(Boolean).join('；');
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

function platformDisplayName(platform: PlatformId): 'Claude' | 'ChatGPT' | 'Gemini' {
  if (platform === 'claude') return 'Claude';
  if (platform === 'chatgpt') return 'ChatGPT';
  return 'Gemini';
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatCompactFileDate(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return 'report';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

/**
 * 生成隐私安全的导出文件名：默认脱敏时绝不在文件名中泄露完整 IP
 */
export function buildSafeExportFilename(
  state: FullScanState,
  options: {
    focusPlatform?: PlatformId;
    maskPrimaryIp?: boolean;
    maskIp?: boolean;
    ext?: 'png' | 'svg' | 'md';
  } = {},
): string {
  const maskPrimaryIp = options.maskPrimaryIp ?? options.maskIp ?? true;
  const ext = options.ext ?? 'png';
  const rawIp = state.ipReport?.ip ?? state.targetIp ?? state.whoami?.ip ?? null;
  const prefix = options.focusPlatform ? `ipqc-${options.focusPlatform}` : 'ipqc';
  const dateStamp = formatCompactFileDate(
    state.completedAt ?? state.startedAt ?? state.ipReport?.queriedAt,
  );

  if (!maskPrimaryIp && rawIp) {
    const safeIp = rawIp.replace(/[^a-zA-Z0-9._-]/g, '_');
    return `${prefix}-${safeIp}.${ext}`;
  }
  return `${prefix}-report-${dateStamp}.${ext}`;
}

/**
 * 提取脱敏后的单平台综合环境风控摘要（供 Markdown 与 PNG/SVG 分享卡共用）
 */
export function buildAiExportHighlights(
  state: FullScanState,
  focusPlatform?: PlatformId,
  options: {
    maskPrimaryIp?: boolean;
    maskSecondaryIps?: boolean;
    maskIp?: boolean;
  } = {},
): AiExportHighlight | null {
  if (!focusPlatform || state.mode === 'lookup') return null;
  const assessment: AiEnvironmentAssessment | undefined =
    state.aiAssessments?.[focusPlatform];
  if (!assessment) return null;

  const maskPrimaryIp = options.maskPrimaryIp ?? options.maskIp ?? true;
  const maskSecondaryIps = options.maskSecondaryIps ?? true;
  const rawIp = state.ipReport?.ip ?? state.targetIp ?? state.whoami?.ip ?? null;
  const sanitize = (input: string) =>
    sanitizeTextForExport(input, {
      primaryIp: rawIp,
      ptrHostname: state.ipReport?.ptr?.hostname ?? null,
      maskPrimaryIp,
      maskSecondaryIps,
    });

  const negativeFactors = assessment.factors.filter((f) => f.impact < 0);
  const picked = (
    negativeFactors.length > 0 ? negativeFactors : assessment.factors
  ).slice(0, 3);

  return {
    platform: focusPlatform,
    platformName: platformDisplayName(focusPlatform),
    score: assessment.score,
    riskIndex: assessment.riskIndex,
    tier: assessment.tier,
    tierLabel: assessment.tierLabel,
    banLikelihoodLabel: assessment.banLikelihoodLabel,
    hardCapApplied: assessment.hardCapApplied
      ? {
          cap: assessment.hardCapApplied.cap,
          reason: sanitize(assessment.hardCapApplied.reason),
        }
      : null,
    topRiskFactors: picked.map((f) => ({
      id: f.id,
      label: sanitize(f.label),
      impact: f.impact,
      ...(typeof f.hardCap === 'number' ? { hardCap: f.hardCap } : {}),
      severity: f.severity,
    })),
    summary: sanitize(assessment.summary),
    disclaimer: sanitize(assessment.disclaimer),
    isPartial: assessment.isPartial,
  };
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
      ptrHostname: report?.ptr?.hostname ?? null,
      maskPrimaryIp,
      maskSecondaryIps,
    });

  const displayIp = rawIp ? (maskPrimaryIp ? maskIpAddress(rawIp) : rawIp) : '未知 IP';
  const reportDate = formatReportDate(state.completedAt ?? state.startedAt ?? report?.queriedAt);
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

  const focusedAi = buildAiExportHighlights(state, options.focusPlatform, {
    maskPrimaryIp,
    maskSecondaryIps,
  });

  const extReport = report as ExtendedIpReport | null;
  const anonymousNetworkText = formatAnonymousNetworkLine(extReport);
  const subleaseText = formatSubleaseLine(extReport);
  const asnTrafficText = formatAsnTrafficLine(extReport);
  const consensusText = formatExternalConsensusLine(extReport);
  const exposedServicesText = formatExposedServicesLine(extReport);

  const lines: string[] = [
    `### IP 质检报告${focusedAi ? ` · ${focusedAi.platformName}` : ''} · \`${displayIp}\`（${modeLabel} · ${reportDate}）`,
    '',
    '| 质检维度 | 结论 |',
    '| :--- | :--- |',
    `| **IP 纯净度** | ${scoreText} |`,
    ...(focusedAi
      ? [
          `| **${focusedAi.platformName} 综合环境分** | **${focusedAi.score} / 100**（${focusedAi.tierLabel} · ${focusedAi.banLikelihoodLabel}）${focusedAi.isPartial ? '（仅含已测维度）' : ''} |`,
          ...(focusedAi.topRiskFactors.length > 0
            ? [
                `| **${focusedAi.platformName} 主要风控因子** | ${focusedAi.topRiskFactors
                  .map((f) => (f.impact < 0 ? `${f.label}（${f.impact}）` : f.label))
                  .join('；')} |`,
              ]
            : []),
          ...(focusedAi.hardCapApplied
            ? [
                `| **风控上限触发** | 上限 ≤ ${focusedAi.hardCapApplied.cap}（${focusedAi.hardCapApplied.reason}） |`,
              ]
            : []),
        ]
      : []),
    `| **网络类型** | ${report?.ipTypeLabel ?? '未知类型'} |`,
    ...(report?.ipTypeEvidence ? [`| **判定依据** | ${sanitize(report.ipTypeEvidence)} |`] : []),
    ...(subleaseText ? [`| **子段外租核验** | ${sanitize(subleaseText)} |`] : []),
    `| **PTR 反向解析** | ${sanitize(formatDisplayPtr(report?.ptr, maskPrimaryIp))} |`,
    `| **登记与定位** | ${report?.nativeCheck.label ?? '无法判定'}${nativeDetail} |`,
    `| **ASN / 机构** | ${sanitize(formatAsn(state))} |`,
    ...(asnTrafficText ? [`| **ASN 流量结构** | ${sanitize(asnTrafficText)} |`] : []),
    `| **归属地** | ${sanitize(formatLocation(state))}${geoDiscrepancyNote} |`,
    `| **风险信号** | ${sanitize(formatRiskSummary(state))} |`,
    ...(anonymousNetworkText ? [`| **匿名网络** | ${sanitize(anonymousNetworkText)} |`] : []),
    ...(consensusText ? [`| **多源情报交叉** | ${sanitize(consensusText)} |`] : []),
    ...(exposedServicesText ? [`| **对外服务端口** | ${sanitize(exposedServicesText)} |`] : []),
    `| **同网段邻居** | ${sanitize(report?.neighbor.summary ?? '暂无数据')} |`,
  ];

  // AI 平台网络层面状态
  const platformIds: PlatformId[] = ['claude', 'chatgpt', 'gemini'];
  const platformEntries = platformIds
    .map((id) => state.platforms[id])
    .filter((v): v is NonNullable<typeof v> => v !== null);

  if (state.mode === 'self' && platformEntries.length > 0) {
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
    const endpointSummaries = platformEntries
      .map((p) => formatEndpointMatrixSummary(p))
      .filter((s): s is string => Boolean(s));
    if (endpointSummaries.length > 0) {
      lines.push(`| **多域名实测耗时** | ${sanitize(endpointSummaries.join(' ｜ '))} |`);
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

  const hasPlatformScope = Boolean(options.focusPlatform) || platformEntries.length > 0;
  const pending = getPendingDimensions(state, { includeAiPlatforms: hasPlatformScope });
  if (pending.length > 0) {
    lines.push(`> *说明：导出时尚有部分异步检测未完成（未完成项：${pending.join('、')}）。*`);
  }

  if (state.mode === 'lookup') {
    lines.push(
      hasPlatformScope
        ? '> *注：指定 IP 查询仅评估基础 IP 信誉与网络属性；Claude / ChatGPT / Gemini 等 AI 平台检测仅支持本机出口实测。*'
        : '> *注：指定 IP 查询仅评估基础 IP 信誉、注册归属与网络属性，不含本机多站分流与本地环境实测。*',
    );
  } else if (focusedAi) {
    lines.push(`> *注：${focusedAi.disclaimer}*`);
  } else if (platformEntries.length > 0) {
    lines.push(`> *注：AI 平台标签${PLATFORM_DISCLAIMER}。*`);
  } else {
    lines.push('> *注：本结果基于公开信誉数据与本机多站出口及网络环境实测，仅供日常风控自查参考。*');
  }

  // 权威来源回链一律指向对应规范 URL，不再指向带 noindex 的 /?ip= 查询参数页；
  // 指定 IP（lookup）模式统一回链至首页，不回链到仅支持本机实测的 AI 专页
  const targetLink =
    state.mode !== 'lookup' && options.focusPlatform
      ? `${siteUrl}/${options.focusPlatform}`
      : `${siteUrl}/`;
  const ctaLabel =
    state.mode !== 'lookup' && options.focusPlatform
      ? `用 IPQC 测测自己的 ${platformDisplayName(options.focusPlatform)} 网络`
      : '用 IPQC 测测自己的网络';

  lines.push(
    `> 检测来源：ipqc.cc（公开规则 · 地理数据 DB-IP · 评分中立） · [${ctaLabel}](${targetLink})`,
  );

  return lines.join('\n');
}

/** 别名导出：兼容 buildMarkdownReport 引用 */
export const buildMarkdownReport = generateMarkdownCard;

/**
 * 渲染轻量、隐私安全的可分享卡片 Data URL（SVG 矢量卡片，Node 与浏览器通用）。
 * 当传入 focusPlatform 且 state.aiAssessments?.[focusPlatform] 存在时，
 * 自动展示该平台的综合环境分、风控分档标签、主要风控因子与边界声明，并严格遵循主/次 IP 脱敏。
 */
export function renderExportCardDataUrl(
  state: FullScanState,
  options: ExportCardOptions = {},
): string {
  const maskPrimaryIp = options.maskPrimaryIp ?? options.maskIp ?? true;
  const maskSecondaryIps = options.maskSecondaryIps ?? true;
  const isDark = options.theme === 'dark';

  const report = state.ipReport;
  const rawIp = report?.ip ?? state.targetIp ?? state.whoami?.ip ?? null;
  const sanitize = (input: string) =>
    sanitizeTextForExport(input, {
      primaryIp: rawIp,
      ptrHostname: report?.ptr?.hostname ?? null,
      maskPrimaryIp,
      maskSecondaryIps,
    });

  const displayIp = rawIp ? (maskPrimaryIp ? maskIpAddress(rawIp) : rawIp) : '未知 IP';
  const reportDate = formatReportDate(state.completedAt ?? state.startedAt ?? report?.queriedAt);
  const focusedAi = buildAiExportHighlights(state, options.focusPlatform, {
    maskPrimaryIp,
    maskSecondaryIps,
  });

  const bg = isDark ? '#0D1014' : '#FFFFFF';
  const surface = isDark ? '#151921' : '#F6F8FA';
  const border = isDark ? '#262C36' : '#E2E8F0';
  const inkPrimary = isDark ? '#F1F5F9' : '#0F172A';
  const inkMuted = isDark ? '#94A3B8' : '#64748B';

  const scoreValue =
    focusedAi !== null
      ? `${focusedAi.score}`
      : report?.score.value !== null && report?.score.value !== undefined
        ? `${report.score.value}`
        : '—';
  const scoreBadge = focusedAi
    ? `${focusedAi.tierLabel} · ${focusedAi.banLikelihoodLabel}`
    : (report?.score.label ?? '证据不足');

  const subtitle = focusedAi
    ? `IP 纯净度质检 · ${focusedAi.platformName} 环境风控`
    : 'IP 纯净度质检报告';

  const extReport = report as ExtendedIpReport | null;
  const anonymousNetworkText = formatAnonymousNetworkLine(extReport);
  const subleaseText = formatSubleaseLine(extReport);
  const locationText = sanitize(formatLocation(state));
  const asnText = sanitize(formatAsn(state));
  const ptrSummaryLine = `PTR 反向解析：${sanitize(formatDisplayPtr(report?.ptr, maskPrimaryIp))}`;
  const evidenceLine = report?.ipTypeEvidence
    ? `判定依据：${sanitize(report.ipTypeEvidence)}`
    : null;
  const subleaseSummaryLine = subleaseText ? `子段核验：${sanitize(subleaseText)}` : null;
  const anonSummaryLine = anonymousNetworkText
    ? `匿名网络：${sanitize(anonymousNetworkText)}`
    : null;
  const factorLines = focusedAi
    ? focusedAi.topRiskFactors.map((f) =>
        f.impact < 0 ? `${f.label} (${f.impact})` : f.label,
      )
    : [
        sanitize(formatRiskSummary(state)),
        ...(anonSummaryLine ? [anonSummaryLine] : []),
        ...(subleaseSummaryLine ? [subleaseSummaryLine] : []),
        ...(evidenceLine ? [evidenceLine] : []),
        ptrSummaryLine,
      ];

  const hasAnyPlatformResult =
    Boolean(options.focusPlatform) ||
    Object.values(state.platforms).some((v) => v !== null);
  const disclaimerText =
    state.mode === 'lookup'
      ? hasAnyPlatformResult
        ? '指定 IP 查询仅评估基础 IP 纯净度；AI 平台检测需使用本机出口实测。'
        : '指定 IP 查询仅评估基础 IP 纯净度与网络属性，不含本机分流实测。'
      : focusedAi
        ? focusedAi.disclaimer
        : hasAnyPlatformResult
          ? `AI 平台标签${PLATFORM_DISCLAIMER}。`
          : '基于公开信誉库与本机多站出口/网络环境实测，仅供风控参考。';

  const height = focusedAi ? 356 : 276;

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="680" height="${height}" viewBox="0 0 680 ${height}">`,
    `<rect width="680" height="${height}" rx="16" fill="${bg}" stroke="${border}" stroke-width="1.5"/>`,
    `<rect x="1" y="1" width="678" height="44" rx="15" fill="${surface}"/>`,
    `<text x="24" y="29" font-family="system-ui, -apple-system, sans-serif" font-size="13" font-weight="700" fill="${inkPrimary}">ipqc.cc · ${escapeXml(subtitle)}</text>`,
    `<text x="656" y="29" text-anchor="end" font-family="ui-monospace, monospace" font-size="12" fill="${inkMuted}">${escapeXml(reportDate)}</text>`,
    `<text x="24" y="84" font-family="ui-monospace, monospace" font-size="22" font-weight="700" fill="${inkPrimary}">${escapeXml(displayIp)}</text>`,
    `<text x="24" y="108" font-family="system-ui, -apple-system, sans-serif" font-size="12.5" fill="${inkMuted}">${escapeXml(locationText)} · ${escapeXml(asnText)}</text>`,
    `<rect x="492" y="58" width="164" height="68" rx="12" fill="${surface}" stroke="${border}"/>`,
    `<text x="640" y="94" text-anchor="end" font-family="ui-monospace, monospace" font-size="30" font-weight="700" fill="${inkPrimary}">${escapeXml(scoreValue)}/100</text>`,
    `<text x="640" y="114" text-anchor="end" font-family="system-ui, -apple-system, sans-serif" font-size="11" font-weight="600" fill="${inkMuted}">${escapeXml(scoreBadge)}</text>`,
    focusedAi
      ? `<text x="24" y="152" font-family="system-ui, -apple-system, sans-serif" font-size="12.5" font-weight="700" fill="${inkPrimary}">${escapeXml(focusedAi.platformName)} 综合环境分：${focusedAi.score} / 100（${escapeXml(focusedAi.tierLabel)} · ${escapeXml(focusedAi.banLikelihoodLabel)}）</text>`
      : `<text x="24" y="152" font-family="system-ui, -apple-system, sans-serif" font-size="12.5" font-weight="700" fill="${inkPrimary}">网络类型：${escapeXml(report?.ipTypeLabel ?? '未知类型')} · ${escapeXml(report?.nativeCheck.label ?? '无法判定')}</text>`,
    ...factorLines.slice(0, 3).map(
      (line, idx) =>
        `<text x="24" y="${178 + idx * 22}" font-family="system-ui, -apple-system, sans-serif" font-size="12" fill="${inkMuted}">• ${escapeXml(line)}</text>`,
    ),
    focusedAi?.hardCapApplied
      ? `<text x="24" y="248" font-family="system-ui, -apple-system, sans-serif" font-size="11.5" font-weight="600" fill="${inkPrimary}">风控上限：≤ ${focusedAi.hardCapApplied.cap}（${escapeXml(focusedAi.hardCapApplied.reason)}）</text>`
      : '',
    focusedAi
      ? `<text x="24" y="272" font-family="system-ui, -apple-system, sans-serif" font-size="11.5" fill="${inkMuted}">${escapeXml(ptrSummaryLine)}</text>`
      : '',
    `<text x="24" y="${height - 40}" font-family="system-ui, -apple-system, sans-serif" font-size="11" fill="${inkMuted}">${escapeXml(disclaimerText)}</text>`,
    `<text x="24" y="${height - 16}" font-family="system-ui, -apple-system, sans-serif" font-size="11" fill="${inkMuted}">ipqc.cc · 评分算法公开 · 免验证</text>`,
    `<text x="656" y="${height - 16}" text-anchor="end" font-family="ui-monospace, monospace" font-size="11" fill="${inkMuted}">IP Geolocation by DB-IP</text>`,
    `</svg>`,
  ]
    .filter(Boolean)
    .join('');

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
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
    focusPlatform?: PlatformId;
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
      ptrHostname: report?.ptr?.hostname ?? null,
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

  const platforms: StructuredExportSummary['platforms'] =
    state.mode === 'lookup'
      ? { claude: null, chatgpt: null, gemini: null }
      : {
          claude: buildStructuredPlatform(state.platforms.claude),
          chatgpt: buildStructuredPlatform(state.platforms.chatgpt),
          gemini: buildStructuredPlatform(state.platforms.gemini),
        };

  const extReport = report as ExtendedIpReport | null;
  const anonymousNetworkText = formatAnonymousNetworkLine(extReport);
  const subleaseText = formatSubleaseLine(extReport);
  const asnTrafficText = formatAsnTrafficLine(extReport);
  const consensusText = formatExternalConsensusLine(extReport);
  const exposedServicesText = formatExposedServicesLine(extReport);

  return {
    reportDate: formatReportDate(state.completedAt ?? state.startedAt ?? report?.queriedAt),
    generatedAt: state.completedAt ?? new Date().toISOString(),
    mode: state.mode,
    ip: rawIp ? (maskPrimaryIp ? maskIpAddress(rawIp) : rawIp) : null,
    score: report?.score.value ?? null,
    gradeLabel: report?.score.label ?? '证据不足',
    ipTypeLabel: report?.ipTypeLabel ?? '未知类型',
    ipTypeEvidence: report?.ipTypeEvidence ? sanitize(report.ipTypeEvidence) : null,
    ptr: sanitize(formatDisplayPtr(report?.ptr, maskPrimaryIp)),
    nativeLabel: report?.nativeCheck.label ?? '无法判定',
    asn: sanitize(formatAsn(state)),
    location: sanitize(formatLocation(state)),
    neighborSummary: sanitize(report?.neighbor.summary ?? '暂无数据'),
    ...(anonymousNetworkText ? { anonymousNetworkSummary: sanitize(anonymousNetworkText) } : {}),
    ...(subleaseText ? { subleaseSummary: sanitize(subleaseText) } : {}),
    ...(asnTrafficText ? { asnTrafficSummary: sanitize(asnTrafficText) } : {}),
    ...(consensusText ? { externalConsensusSummary: sanitize(consensusText) } : {}),
    ...(exposedServicesText ? { exposedServicesSummary: sanitize(exposedServicesText) } : {}),
    headline: sanitize(state.headline),
    pendingDimensions: getPendingDimensions(state, {
      includeAiPlatforms:
        Boolean(options.focusPlatform) || Object.values(state.platforms).some((v) => v !== null),
    }),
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
    focusedAssessment: buildAiExportHighlights(state, options.focusPlatform, {
      maskPrimaryIp,
      maskSecondaryIps,
    }),
    sourceUrl:
      state.mode !== 'lookup' && options.focusPlatform
        ? `${siteUrl}/${options.focusPlatform}`
        : `${siteUrl}/`,
  };
}
