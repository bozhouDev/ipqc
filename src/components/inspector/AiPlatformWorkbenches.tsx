'use client';

import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ClipboardCopy,
  Clock,
  Cpu,
  GitFork,
  Globe2,
  History,
  Info,
  Layers,
  Network,
  Radio,
  Share2,
  ShieldCheck,
  Terminal,
  Wifi,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ComponentType } from 'react';
import { AiPageHome, type TerminalEntrySource } from '@/components/ai-page/AiPageHome';
import { AiEnvironmentMatrix } from '@/components/inspector/AiEnvironmentMatrix';
import { AiRiskHeroCard } from '@/components/inspector/AiRiskHeroCard';
import { ChineseEnvSignalsCard } from '@/components/inspector/ChineseEnvSignalsCard';
import { CodexCliWorkspace } from '@/components/inspector/CodexCliWorkspace';
import { CodexErrorMatcher } from '@/components/inspector/CodexErrorMatcher';
import {
  ClaudeStatusCard,
  deriveClaudeStatusView,
} from '@/components/inspector/ClaudeStatusCard';
import { useClaudeStatus } from '@/components/inspector/use-claude-status';
import {
  InspectionWorkbench,
  type DedicatedRenderContext,
} from '@/components/inspector/InspectionWorkbench';
import { PlatformStabilityCard } from '@/components/inspector/PlatformStabilityCard';
import { ChecklistSection } from '@/components/ui/ChecklistSection';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import { ExportActions } from '@/components/ui/ExportActions';
import { IpsteadyPromo } from '@/components/ui/IpsteadyPromo';
import { trackEvent } from '@/lib/analytics/client';
import { InfoTip } from '@/components/ui/InfoTip';
import { jumpTo } from '@/lib/ai-page/jump';
import type { TriageResult, TriageSymptomId } from '@/lib/ai-page/triage';
import { buildExitDrift, buildTerminalExitRow } from '@/lib/ai-page/view-model';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  formatDisplayPtr,
  formatEndpointLatency,
  getIpTypeTone,
  getToneColors,
  maskIpsInText,
} from '@/components/ui/theme-tokens';
import { getGeminiListSupport } from '@/lib/probes/ai-platforms';
import { collectBrowserAuthenticitySignals } from '@/lib/probes/browser-signals';
import { resolvePlatformLocaleAlignment } from '@/lib/probes/locale-alignment';
import { resolveEffectivePlatformIpReport } from '@/lib/probes/orchestrator';
import { normalizeCountryCode } from '@/lib/probes/utils';
import {
  peekLatestPlatformExit,
  readPlatformStability,
  recordPlatformExit,
} from '@/lib/probes/platform-history';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import { AI_RISK_TIERS } from '@/lib/scoring/ai-risk-rules';
import type {
  ActionGuide,
  AiEnvCheckKey,
  AiEnvironmentAssessment,
  BrowserAuthenticitySignals,
  CliLinkageFeedback,
  FullScanState,
  IpReport,
  PlatformEndpointProbe,
  PlatformEndpointStatus,
  PlatformId,
  PlatformPrevExit,
  PlatformStabilitySummary,
  PlatformVerdict,
  PrioritySuggestion,
} from '@/types/ipqc';

/** 将评估器已算出的优先行动指引按 9 维体检 key 建立索引，避免 9 宫格展开区重复推演或出现口径偏差 */
function mapPriorityActionIdToEnvKey(actionId: string): AiEnvCheckKey | null {
  switch (actionId) {
    case 'ai_region_unsupported':
    case 'ai_gemini_single_track':
    case 'ai_api_blocked_unknown':
      return 'region';
    case 'ai_tor_exit':
    case 'ai_spamhaus_drop':
    case 'ai_ip_blacklist':
    case 'ai_blacklist_low':
    case 'ai_vpn_or_bot':
    case 'ai_dirty_vps':
    case 'ai_datacenter_clean':
    case 'ai_neighbor_high':
    case 'ai_gemini_broadcast':
      return 'ip_reputation';
    case 'ai_split_routing':
    case 'ai_split_routing_same_country':
    case 'ai_cli_mismatch':
      return 'routing_parity';
    case 'ai_dns_leak':
    case 'ai_dns_leak_mixed':
    case 'ai_dns_leak_cross_region':
      return 'dns_leak';
    case 'ai_webrtc_global_leak':
      return 'webrtc_leak';
    case 'ai_ipv6_mismatch':
      return 'ipv6_stack';
    case 'ai_clock_contradiction':
    case 'ai_webdriver_detected':
    case 'ai_platform_mismatch':
    case 'ai_geolocation_granted':
      return 'browser_integrity';
    case 'ai_ip_hopping':
      return 'ip_stability';
    default:
      return null;
  }
}

function buildEnvActionGuidesMap(
  actions: PrioritySuggestion[] | undefined,
): Partial<Record<AiEnvCheckKey, ActionGuide>> {
  const map: Partial<Record<AiEnvCheckKey, ActionGuide>> = {};
  if (!actions || actions.length === 0) return map;
  for (const act of actions) {
    if (!act.guide) continue;
    const key = mapPriorityActionIdToEnvKey(act.id);
    if (key && !map[key]) {
      map[key] = act.guide;
    }
  }
  return map;
}

const ENDPOINT_STATUS_STYLE: Record<
  PlatformEndpointStatus,
  { bg: string; color: string; dot: string }
> = {
  ok: { bg: 'var(--tone-ok-bg)', color: 'var(--tone-ok)', dot: 'var(--vivid-tier5)' },
  slow: { bg: 'var(--tone-warn-bg)', color: 'var(--tone-warn)', dot: 'var(--vivid-tier3)' },
  restricted: { bg: 'var(--tone-bad-bg)', color: 'var(--tone-bad)', dot: 'var(--vivid-tier1)' },
  blocked: { bg: 'var(--tone-tier2-bg)', color: 'var(--tone-tier2)', dot: 'var(--vivid-tier2)' },
  error: {
    bg: 'var(--tone-neutral-bg)',
    color: 'var(--tone-neutral)',
    dot: 'var(--vivid-tier0)',
  },
};

const CLAUDE_PLACEHOLDER_HOSTS = [
  { id: 'claude-web', role: '网页端', host: 'claude.ai' },
  { id: 'claude-api', role: 'API 接口', host: 'api.anthropic.com' },
  { id: 'claude-platform', role: '开发者控制台', host: 'platform.claude.com' },
  { id: 'claude-console', role: 'Console 控制台', host: 'console.anthropic.com' },
];

const CHATGPT_PLACEHOLDER_HOSTS = [
  { id: 'chatgpt-web', role: '网页端', host: 'chatgpt.com' },
  { id: 'chatgpt-api', role: 'API 接口', host: 'api.openai.com' },
  { id: 'chatgpt-platform', role: '开发者控制台', host: 'platform.openai.com' },
];

const GEMINI_PLACEHOLDER_HOSTS = [
  { id: 'gemini-api', role: 'API 接口', host: 'generativelanguage.googleapis.com' },
];

function getPlaceholderHostsForPlatform(
  platform: PlatformId,
): Array<{ id: string; role: string; host: string }> {
  if (platform === 'claude') return CLAUDE_PLACEHOLDER_HOSTS;
  if (platform === 'chatgpt') return CHATGPT_PLACEHOLDER_HOSTS;
  return GEMINI_PLACEHOLDER_HOSTS;
}

/** 折叠态首屏 1 行紧凑核心域名状态胶囊条（SSR 直出静态域名，不输出「检测中…」占位文字） */
export interface AdvancedPanelState {
  open: boolean;
  autoExpandedForAnomaly: boolean;
}

export type AdvancedPanelAction =
  | { type: 'toggle' }
  | { type: 'open' }
  | { type: 'sync_anomaly'; hasAnomaly: boolean };

/** 进阶工具折叠态状态机：首次检测到异常时自动展开一次，之后完全尊重用户手动「收起 / 展开」 */
export function advancedPanelReducer(
  state: AdvancedPanelState,
  action: AdvancedPanelAction,
): AdvancedPanelState {
  switch (action.type) {
    case 'open':
      return state.open ? state : { ...state, open: true };
    case 'toggle':
      return { ...state, open: !state.open };
    case 'sync_anomaly':
      if (action.hasAnomaly) {
        if (state.autoExpandedForAnomaly) return state;
        return { open: true, autoExpandedForAnomaly: true };
      }
      return state.autoExpandedForAnomaly
        ? { ...state, autoExpandedForAnomaly: false }
        : state;
  }
}

export interface GeminiDualTrackStatus {
  hasSignal: boolean;
  /** 参照地区在原始双轨名单中的状态（绝不被实测结果改写） */
  rawAppSupported: boolean | null;
  rawApiSupported: boolean | null;
  listState: 'both_supported' | 'single_restricted' | 'both_restricted' | 'unknown';
  listLabel: string;
  apiProbeState: 'pass' | 'blocked' | 'restricted' | 'unmeasured';
  apiProbeLabel: string;
  pillLabel: string | null;
  pillDot: string;
  apiDetailBadgeLabel: string;
  apiDetailBadgeTone: 'ok' | 'warn' | 'bad' | 'neutral';
}

/**
 * 统一解析 Gemini「参照地区原始双轨名单状态」与「API 实测结果」（折叠胶囊与展开明细 100% 复用）：
 * - 名单维度优先直接查 `getGeminiListSupport(seenCountry ?? referenceCountryCode)` 获取纯净原始名单值，
 *   绝不被 `ai-platforms.ts` 按实测放行回写的 `verdict.apiSupported` 覆盖；
 * - 实测维度仅由 `apiEndpoint.status` / `verdict.apiProbeStatus` / `verdict.evidenceBasis` 决定，
 *   绝不被名单结论抢占或因地区未知而丢失。
 */
export function resolveGeminiDualTrackStatus(
  verdict: PlatformVerdict | null | undefined,
  options?: { isLookup?: boolean; referenceCountryCode?: string | null },
): GeminiDualTrackStatus {
  const isLookup = Boolean(options?.isLookup);
  const geminiApiEp =
    verdict?.endpoints?.find((ep) => ep.id === 'gemini-api') ??
    verdict?.endpoints?.[0] ??
    null;

  // 1. API 实测维度（严格独立于地区名单）
  let apiProbeState: GeminiDualTrackStatus['apiProbeState'] = 'unmeasured';
  if (!isLookup && verdict) {
    if (geminiApiEp?.status === 'restricted' || verdict.apiProbeStatus === 'restricted') {
      apiProbeState = 'restricted';
    } else if (geminiApiEp?.status === 'blocked' || verdict.apiProbeStatus === 'blocked') {
      apiProbeState = 'blocked';
    } else if (
      verdict.evidenceBasis === 'live-api' &&
      (geminiApiEp
        ? geminiApiEp.status === 'ok' || geminiApiEp.status === 'slow'
        : verdict.apiProbeStatus === 'pass' || !verdict.apiProbeStatus)
    ) {
      apiProbeState = 'pass';
    }
  }

  const blockedHttpStatus =
    apiProbeState === 'blocked'
      ? typeof geminiApiEp?.httpStatus === 'number'
        ? geminiApiEp.httpStatus
        : typeof verdict?.apiHttpStatus === 'number'
          ? verdict.apiHttpStatus
          : null
      : null;
  const blockedProbeLabel =
    blockedHttpStatus !== null && blockedHttpStatus !== 403
      ? `API 响应未识别（HTTP ${blockedHttpStatus}）`
      : 'API 实测被拦截';

  const apiProbeLabel =
    apiProbeState === 'blocked'
      ? blockedProbeLabel
      : apiProbeState === 'restricted'
        ? 'API 地区受限'
        : apiProbeState === 'pass'
          ? 'API 已响应'
          : 'API 未测得';

  // 2. 参照地区原始双轨名单维度（直接查表，绝不被 API 实测覆盖）
  const refCountry =
    normalizeCountryCode(verdict?.seenCountry) ??
    normalizeCountryCode(options?.referenceCountryCode);
  let rawAppSupported: boolean | null;
  let rawApiSupported: boolean | null;

  if (refCountry) {
    const rawList = getGeminiListSupport(refCountry);
    rawAppSupported = rawList.appSupported;
    rawApiSupported = rawList.apiSupported;
  } else {
    rawAppSupported =
      typeof verdict?.appSupported === 'boolean' ? verdict.appSupported : null;
    // 无有效参照国家码时回退 verdict，但若为 HK/CN 推断分流（appSupported=false 且实测放行回写了 apiSupported=true），仍还原原始受限口径
    const isInferredOverwrittenApi = Boolean(
      verdict?.usesDifferentEgress &&
        verdict.apiProbeStatus === 'pass' &&
        verdict.appSupported === false &&
        verdict.apiSupported === true,
    );
    rawApiSupported = isInferredOverwrittenApi
      ? false
      : typeof verdict?.apiSupported === 'boolean'
        ? verdict.apiSupported
        : null;
  }

  let listState: GeminiDualTrackStatus['listState'] = 'unknown';
  if (rawAppSupported === true && rawApiSupported === true) {
    listState = 'both_supported';
  } else if (rawAppSupported === false && rawApiSupported === false) {
    listState = 'both_restricted';
  } else if (
    (rawAppSupported === false && rawApiSupported === true) ||
    (rawAppSupported === true && rawApiSupported === false)
  ) {
    listState = 'single_restricted';
  }

  const listLabel =
    listState === 'both_supported'
      ? apiProbeState === 'pass'
        ? 'App 未列为受限'
        : apiProbeState === 'restricted'
          ? '双轨名单未受限'
          : '名单未列为受限'
      : listState === 'both_restricted'
        ? '双轨名单受限'
        : listState === 'single_restricted'
          ? '单轨名单受限'
          : '地区未知';

  const hasSignal = Boolean(
    verdict && (listState !== 'unknown' || apiProbeState !== 'unmeasured'),
  );

  const pillLabel = hasSignal ? `${listLabel} · ${apiProbeLabel}` : null;

  const pillDot = !hasSignal
    ? 'var(--vivid-tier0)'
    : apiProbeState === 'restricted' ||
        (listState === 'both_restricted' && apiProbeState !== 'pass')
      ? 'var(--vivid-tier1)'
      : listState === 'both_restricted' ||
          listState === 'single_restricted' ||
          apiProbeState === 'blocked'
        ? 'var(--vivid-tier3)'
        : apiProbeState === 'pass' && listState === 'both_supported'
          ? 'var(--vivid-tier5)'
          : 'var(--vivid-tier0)';

  // 3. 展开区 API 卡片徽章（同步并列名单与实测，与折叠胶囊 100% 一致）
  let apiDetailBadgeLabel: string;
  let apiDetailBadgeTone: GeminiDualTrackStatus['apiDetailBadgeTone'];
  if (apiProbeState === 'restricted') {
    apiDetailBadgeLabel = `${listLabel} · API 地区受限`;
    apiDetailBadgeTone = 'bad';
  } else if (apiProbeState === 'blocked') {
    apiDetailBadgeLabel =
      listState === 'both_restricted'
        ? `双轨名单受限 · ${blockedProbeLabel}`
        : listState === 'unknown'
          ? `地区未知 · ${blockedProbeLabel}`
          : blockedProbeLabel;
    apiDetailBadgeTone = listState === 'both_restricted' ? 'bad' : 'warn';
  } else if (apiProbeState === 'pass') {
    apiDetailBadgeLabel =
      listState === 'both_restricted'
        ? '双轨名单受限 · API 已响应'
        : rawApiSupported === false
          ? '名单受限 · API 已响应'
          : 'API 实测已响应';
    apiDetailBadgeTone =
      listState === 'both_restricted' || rawApiSupported === false ? 'warn' : 'ok';
  } else if (rawApiSupported === false) {
    apiDetailBadgeLabel = '位于受限名单 · API 未测得';
    apiDetailBadgeTone = 'bad';
  } else if (rawApiSupported === true) {
    apiDetailBadgeLabel = '名单未列为受限 · API 未测得';
    apiDetailBadgeTone = 'neutral';
  } else {
    apiDetailBadgeLabel = '地区未知 · API 未测得';
    apiDetailBadgeTone = 'neutral';
  }

  return {
    hasSignal,
    rawAppSupported,
    rawApiSupported,
    listState,
    listLabel,
    apiProbeState,
    apiProbeLabel,
    pillLabel,
    pillDot,
    apiDetailBadgeLabel,
    apiDetailBadgeTone,
  };
}

export function PlatformDomainPillStrip({
  platform,
  verdict,
  mounted,
  onExpand,
  referenceCountryCode = null,
}: {
  platform: PlatformId;
  verdict: PlatformVerdict | null;
  mounted: boolean;
  onExpand: () => void;
  referenceCountryCode?: string | null;
}) {
  const hosts = getPlaceholderHostsForPlatform(platform);
  const endpointById = new Map((verdict?.endpoints ?? []).map((ep) => [ep.id, ep]));

  const geminiDualTrack =
    mounted && platform === 'gemini'
      ? resolveGeminiDualTrackStatus(verdict, { referenceCountryCode })
      : null;
  const dualTrackDot = geminiDualTrack?.pillDot ?? 'var(--vivid-tier0)';
  const dualTrackBadge = geminiDualTrack?.pillLabel ?? null;

  const containerClass =
    platform === 'claude'
      ? 'grid grid-cols-2 gap-1.5 border-t px-4 py-2.5 sm:flex sm:flex-wrap sm:items-center sm:gap-2 sm:px-5'
      : 'flex flex-wrap items-center gap-1.5 border-t px-4 py-2.5 sm:gap-2 sm:px-5';

  return (
    <div
      data-domain-pill-strip={platform}
      data-replay-block=""
      className={containerClass}
      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-paper)' }}
    >
      {hosts.map((item) => {
        const ep = mounted ? (endpointById.get(item.id) ?? null) : null;
        const dotColor = ep ? ENDPOINT_STATUS_STYLE[ep.status].dot : 'var(--vivid-tier0)';
        const latencyText =
          ep && ep.latencyMs !== null && ep.latencyMs >= 0
            ? formatEndpointLatency(ep.latencyMs)
            : null;
        return (
          <button
            key={item.id}
            type="button"
            onClick={onExpand}
            title={`展开查看 ${item.host} 详细实测矩阵`}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-left transition-colors hover:bg-[var(--bg-subtle)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
              color: 'var(--ink-primary)',
            }}
          >
            <span
              aria-hidden="true"
              data-nosnippet
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: dotColor }}
            />
            <span className="font-mono-qc truncate text-[11px] font-medium sm:text-[11.5px]">
              {item.host}
            </span>
            {latencyText ? (
              <span
                data-nosnippet
                className="font-mono-qc tabular-nums-qc shrink-0 text-[12px]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {latencyText}
              </span>
            ) : null}
          </button>
        );
      })}

      {platform === 'gemini' ? (
        <button
          type="button"
          onClick={onExpand}
          title="展开查看 Gemini App 与 API 双轨地区核对明细"
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-left transition-colors hover:bg-[var(--bg-subtle)]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-primary)',
          }}
        >
          <span
            aria-hidden="true"
            data-nosnippet
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: dualTrackDot }}
          />
          <span className="truncate text-[11px] font-medium sm:text-[11.5px]">
            App / API 双轨
          </span>
          {dualTrackBadge ? (
            <span
              data-nosnippet
              className="shrink-0 text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {dualTrackBadge}
            </span>
          ) : null}
        </button>
      ) : null}
    </div>
  );
}

const PLATFORM_CLI_COPY: Record<
  PlatformId,
  { title: string; subtitle: string }
> = {
  claude: {
    title: 'Claude Code：网页 vs 终端出口联动',
    subtitle:
      '如果网页与 API 均已连通，但终端里的 Claude Code 仍报地区受限或超时，常见原因是终端走了与浏览器不同的出口。运行下方只读命令核对，结果将实时回写到上方综合环境评分：',
  },
  chatgpt: {
    title: 'Codex / OpenAI API：网页 vs 终端出口联动',
    subtitle:
      'ChatGPT 网页端走 Cloudflare，而 Codex CLI 与脚本调用 api.openai.com 常走 Azure 路由；运行下方只读命令可立即核对网页与终端出口是否一致，并同步更新上方风控评估：',
  },
  gemini: {
    title: 'Gemini CLI / API：网页 vs 终端出口联动',
    subtitle:
      '本地命令行调用 Gemini API 或使用 Gemini CLI 时，若终端落回不受支持地区或与浏览器双栈不一致会直接报 403。运行下方只读命令核对两边出口并实时更新评分：',
  },
};

const SSR_AI_TIER_SHORT_LABELS: Record<string, { shortLabel: string; vividVar: string }> = {
  minimal: { shortLabel: '极低', vividVar: 'var(--vivid-tier6)' },
  low: { shortLabel: '较低', vividVar: 'var(--vivid-tier4)' },
  elevated: { shortLabel: '中等', vividVar: 'var(--vivid-tier3)' },
  high: { shortLabel: '较高', vividVar: 'var(--vivid-tier2)' },
  critical: { shortLabel: '极高', vividVar: 'var(--vivid-tier1)' },
};

const SSR_AI_ENV_KEYS: Array<{
  key: AiEnvCheckKey;
  title: string;
  Icon: ComponentType<{ className?: string }>;
}> = [
  { key: 'region', title: '地区支持', Icon: Globe2 },
  { key: 'ip_reputation', title: 'IP 类型与信誉', Icon: ShieldCheck },
  { key: 'routing_parity', title: '线路一致性', Icon: GitFork },
  { key: 'dns_leak', title: 'DNS 泄露', Icon: Network },
  { key: 'webrtc_leak', title: 'WebRTC 泄露', Icon: Radio },
  { key: 'ipv6_stack', title: 'IPv6 双栈', Icon: Wifi },
  { key: 'locale_timezone', title: '时区与语言', Icon: Clock },
  { key: 'browser_integrity', title: '浏览器特征', Icon: Cpu },
  { key: 'ip_stability', title: '7 日 IP 稳定', Icon: History },
];

/** Multi-domain Egress & Latency Diagnostic Matrix */
function PlatformEndpointMatrix({
  verdict,
  placeholderHosts,
  maskIp,
  hasRealIpReport,
  isErrorNoReport,
  compact = false,
  mounted = true,
}: {
  verdict: PlatformVerdict | null;
  placeholderHosts: Array<{ id: string; role: string; host: string }>;
  maskIp: boolean;
  hasRealIpReport: boolean;
  isErrorNoReport: boolean;
  compact?: boolean;
  mounted?: boolean;
}) {
  const endpoints: PlatformEndpointProbe[] | null = verdict?.endpoints ?? null;
  const diag = verdict?.diagnostics ?? null;

  const hasDiagnosticAlert = Boolean(
    diag &&
      (diag.splitRoutingNote ||
        diag.latencyGapNote ||
        endpoints?.some(
          (e) =>
            e.status === 'error' || e.status === 'blocked' || e.status === 'restricted',
        )),
  );

  return (
    <div className="space-y-2.5" data-replay-block="">
      {diag ? (
        <div
          className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px] leading-[1.55]"
          style={
            hasDiagnosticAlert
              ? {
                  borderColor: 'color-mix(in srgb, var(--vivid-tier3) 34%, var(--border-default))',
                  background: 'var(--tone-warn-bg)',
                  color: 'var(--tone-warn)',
                }
              : {
                  borderColor: 'color-mix(in srgb, var(--vivid-tier5) 26%, var(--border-default))',
                  background: 'var(--tone-ok-bg)',
                  color: 'var(--tone-ok)',
                }
          }
        >
          {hasDiagnosticAlert ? (
            <AlertTriangle className="mt-[2px] h-3.5 w-3.5 shrink-0" />
          ) : (
            <CheckCircle2 className="mt-[2px] h-3.5 w-3.5 shrink-0" />
          )}
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium">{maskIpsInText(diag.summary, maskIp)}</div>
          </div>
        </div>
      ) : !mounted ? (
        <div
          aria-hidden="true"
          data-nosnippet
          className="flex items-center gap-2 rounded-lg border px-3 py-2"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
          }}
        >
          <span className="skeleton-shimmer h-3.5 w-3.5 shrink-0 rounded-full" />
          <span className="skeleton-shimmer h-3.5 w-52 rounded" />
        </div>
      ) : !isErrorNoReport ? (
        <div
          data-nosnippet
          className="flex items-center gap-2 rounded-lg border px-3 py-2 text-[11.5px]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
            color: 'var(--ink-muted)',
          }}
        >
          <Activity className="h-3.5 w-3.5 shrink-0 animate-pulse" />
          <span>
            {!hasRealIpReport
              ? '等待公网出口识别后汇总多域名排障结果…'
              : '正在并发实测各子域名出口 IP、CF 边缘节点与响应耗时…'}
          </span>
        </div>
      ) : null}

      {/* Matrix table */}
      <div
        className="overflow-hidden rounded-lg border"
        style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
      >
        <div
          className="hidden border-b px-3 py-1.5 text-[10.5px] font-semibold tracking-[0.02em] sm:grid sm:grid-cols-[minmax(146px,1.35fr)_minmax(112px,1fr)_58px_minmax(150px,1.25fr)] sm:gap-2"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-subtle)',
            color: 'var(--ink-muted)',
          }}
        >
          <span>核心域名</span>
          <span>实测出口 / 节点</span>
          <span className="text-right">耗时</span>
          <span>状态证据</span>
        </div>

        {endpoints && endpoints.length > 0 ? (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {endpoints.map((ep) => {
              const st = ENDPOINT_STATUS_STYLE[ep.status];
              const isSlow =
                ep.status === 'slow' || (ep.latencyMs !== null && ep.latencyMs >= 2500);

              return (
                <div
                  key={ep.id}
                  className="grid grid-cols-1 gap-1.5 px-3 py-2.5 text-[12px] sm:grid-cols-[minmax(146px,1.35fr)_minmax(112px,1fr)_58px_minmax(150px,1.25fr)] sm:items-center sm:gap-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div className="min-w-0">
                    <div
                      className="flex items-center gap-1.5 font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <span className="truncate">{ep.role}</span>
                    </div>
                    <code
                      className="font-mono-qc block truncate text-[10.5px]"
                      style={{ color: 'var(--ink-muted)' }}
                      title={ep.host}
                    >
                      {ep.host}
                    </code>
                  </div>

                  <div className="min-w-0">
                    {ep.country || ep.ip ? (
                      <>
                        <div className="flex flex-wrap items-center gap-1">
                          {ep.country ? (
                            <span
                              className="text-[11.5px] font-medium"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {countryCodeToFlag(ep.country)} {countryCodeToZhName(ep.country)}
                            </span>
                          ) : null}
                          {ep.colo ? (
                            <span
                              className="font-mono-qc rounded px-1 py-[1px] text-[10px] font-medium"
                              style={{
                                background: 'var(--bg-subtle)',
                                color: 'var(--ink-secondary)',
                              }}
                            >
                              CF {ep.colo}
                            </span>
                          ) : null}
                        </div>
                        {ep.ip ? (
                          <div
                            className="font-mono-qc truncate text-[10.5px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {formatDisplayIp(ep.ip, maskIp)}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {ep.reachable ? '无回显字段' : '未获取出口'}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 sm:flex-col sm:items-end sm:gap-0.5">
                    <span
                      className="font-mono-qc tabular-nums-qc text-[12px] font-semibold"
                      style={{
                        color: isSlow
                          ? 'var(--tone-warn)'
                          : ep.reachable
                            ? 'var(--ink-primary)'
                            : 'var(--ink-muted)',
                      }}
                    >
                      {formatEndpointLatency(ep.latencyMs)}
                    </span>
                    {isSlow ? (
                      <span
                        className="rounded px-1 py-[1px] text-[10px] font-semibold"
                        style={{ background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }}
                      >
                        偏慢
                      </span>
                    ) : null}
                  </div>

                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-[2px] text-[11px] font-medium"
                      style={{ background: st.bg, color: st.color }}
                      title={maskIpsInText(ep.detail, maskIp)}
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: st.dot }}
                      />
                      <span className="truncate">{maskIpsInText(ep.detail, maskIp)}</span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {placeholderHosts.map((ph) => (
              <div
                key={ph.id}
                className="grid grid-cols-1 gap-1.5 px-3 py-2.5 text-[12px] sm:grid-cols-[minmax(146px,1.35fr)_minmax(112px,1fr)_58px_minmax(150px,1.25fr)] sm:items-center sm:gap-2"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="min-w-0">
                  <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {ph.role}
                  </div>
                  <code
                    className="font-mono-qc block truncate text-[10.5px]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {ph.host}
                  </code>
                </div>
                {isErrorNoReport ? (
                  <span className="text-[11.5px] sm:col-span-3" style={{ color: 'var(--ink-muted)' }}>
                    暂未识别公网出口，未发起探测
                  </span>
                ) : (
                  <>
                    <div className="skeleton-shimmer h-3.5 w-24 rounded" />
                    <div className="skeleton-shimmer h-3.5 w-12 rounded sm:ml-auto" />
                    <div className="skeleton-shimmer h-4 w-24 rounded" />
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {!compact && verdict?.usesDifferentEgress ? (
        <p className="m-0 text-[11.5px]" style={{ color: 'var(--tone-warn)' }}>
          注：访问该平台时走了与本站不同的出口地址
          {verdict.egressReputationVerified === false ? '（该独立出口信誉暂未核实）' : ''}。
        </p>
      ) : null}
    </div>
  );
}

/** Shared compact cross-links to sibling AI pages (AI pages only support live self-check) */
export function SiblingPlatformLinks({
  current,
  isLookup: _isLookup = false,
  targetIp: _targetIp = null,
}: {
  current: PlatformId | 'codex';
  isLookup?: boolean;
  targetIp?: string | null;
}) {
  void _isLookup;
  void _targetIp;
  const allPlatforms: Array<{ id: PlatformId; label: string; href: string }> = [
    { id: 'claude', label: 'Claude IP 检测', href: '/claude' },
    { id: 'chatgpt', label: 'ChatGPT IP 检测', href: '/chatgpt' },
    { id: 'gemini', label: 'Gemini IP 检测', href: '/gemini' },
  ];
  const siblings: Array<{ id: string; label: string; href: string }> =
    current === 'codex'
      ? [
          { id: 'chatgpt', label: 'ChatGPT IP 检测', href: '/chatgpt' },
          { id: 'claude', label: 'Claude IP 检测', href: '/claude' },
          { id: 'gemini', label: 'Gemini IP 检测', href: '/gemini' },
          { id: 'cli', label: '网页 vs 终端出口对比', href: '/cli' },
        ]
      : allPlatforms.filter((item) => item.id !== current);

  return (
    <div
      className="mt-7 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-3.5 text-[13.5px]"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
    >
      <span style={{ color: 'var(--ink-secondary)' }}>
        顺便核对当前网络在其他平台的状态：
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {siblings.map((item) => (
          <Link
            key={item.id}
            href={item.href}
            onClick={() =>
              trackEvent('ai_nav_click', {
                from: current,
                to: item.id,
                source: 'sibling_link',
                is_lookup: false,
              })
            }
            className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span>{item.label}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        ))}
        <Link
          href="/"
          className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span>IP 纯净度总览</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </div>
  );
}

/** Compact target IP facts card shown during Lookup mode */
function LookupTargetFactsCard({
  report,
  maskIp,
}: {
  report: IpReport | null;
  maskIp: boolean;
}) {
  if (!report) {
    return (
      <div
        className="h-full rounded-xl border p-4"
        style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
      >
        <div className="skeleton-shimmer h-4 w-32 rounded" />
        <div className="skeleton-shimmer mt-3 h-24 rounded" />
      </div>
    );
  }

  const blHitCount =
    typeof report.flags.blacklistHitCount === 'number'
      ? report.flags.blacklistHitCount
      : (report.flags.ipsumHits > 0 ? 1 : 0) + (report.flags.inBitwire ? 1 : 0);

  const typeBadgeStyle = getToneColors(
    getIpTypeTone(report.ipType, report.ipTypeReasonCode),
  );

  const visibleEvidence = report.ipTypeEvidence
    ? maskIpsInText(report.ipTypeEvidence, maskIp)
    : null;

  const rows: Array<{
    k: string;
    v: string;
    subtext?: string | null;
    badgeStyle?: { background: string; color: string };
  }> = [
    {
      k: '网络类型',
      v: report.ipTypeLabel,
      subtext: visibleEvidence,
      badgeStyle: typeBadgeStyle,
    },
    {
      k: 'PTR 反向解析',
      v: formatDisplayPtr(report.ptr, maskIp),
    },
    {
      k: '归属登记',
      v:
        report.nativeCheck.status === 'broadcast' &&
        report.nativeCheck.registeredCountry &&
        report.nativeCheck.locatedCountry
          ? `登记在 ${countryCodeToZhName(report.nativeCheck.registeredCountry)} · 定位在 ${countryCodeToZhName(report.nativeCheck.locatedCountry)}`
          : report.nativeCheck.label,
    },
    {
      k: '黑名单',
      v:
        blHitCount > 0
          ? report.flags.blacklistSummary || `命中 ${blHitCount} 项黑名单`
          : '本次查询名单未见命中',
    },
    {
      k: '匿名网络',
      v: report.flags.isTor
        ? 'Tor 出口'
        : report.flags.isVpn
          ? report.flags.vpnProvider
            ? `VPN (${report.flags.vpnProvider})`
            : '商业 VPN'
          : report.flags.isProxy
            ? '确认代理'
            : '未发现 Tor / VPN',
    },
    {
      k: '同网段风险邻居',
      v: report.neighbor.cidr24
        ? `${report.neighbor.flaggedCount} 个异常邻居`
        : 'IPv6 暂不按 /24 统计',
    },
  ];

  return (
    <div
      className="flex h-full flex-col justify-between rounded-xl border p-4"
      data-replay-block=""
      style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
    >
      <div>
        <div className="mb-2.5 text-[13px] font-bold" style={{ color: 'var(--ink-primary)' }}>
          目标 IP 核心信誉摘要
        </div>
        <dl className="m-0 space-y-2 text-[12px]">
          {rows.map((r) => (
            <div
              key={r.k}
              className="border-b pb-1.5 last:border-b-0 last:pb-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="flex items-baseline justify-between gap-3">
                <dt className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                  {r.k}
                </dt>
                <dd className="m-0 text-right font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {r.badgeStyle ? (
                    <span
                      className="inline-flex rounded-full px-2 py-[1px] text-[11.5px] font-semibold"
                      style={r.badgeStyle}
                    >
                      {r.v}
                    </span>
                  ) : (
                    <span className="break-all">{r.v}</span>
                  )}
                </dd>
              </div>
              {r.subtext ? (
                <div
                  className="mt-1 text-right text-[11px] leading-[1.45] break-words"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {r.subtext}
                </div>
              ) : null}
            </div>
          ))}
        </dl>
      </div>
      <p className="m-0 mt-3 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
        如需同时检测浏览器多维环境、DNS/WebRTC 与终端出口一致性，请点击顶部「回到我的 IP」。
      </p>
    </div>
  );
}

/** Platform-specific Endpoint Diagnostic Matrix Section */
export function PlatformEndpointDiagnosticSection({
  platform,
  verdict,
  report,
  hasRealIpReport,
  isLookup,
  isErrorNoReport,
  maskIp,
  mounted = true,
  referenceCountryCode = null,
}: {
  platform: PlatformId;
  verdict: PlatformVerdict | null;
  report: IpReport | null;
  hasRealIpReport: boolean;
  isLookup: boolean;
  isErrorNoReport: boolean;
  maskIp: boolean;
  mounted?: boolean;
  referenceCountryCode?: string | null;
}) {
  const seenCountry =
    normalizeCountryCode(verdict?.seenCountry) ??
    normalizeCountryCode(report?.geo.primary.countryCode) ??
    normalizeCountryCode(referenceCountryCode);
  const geminiStatus =
    platform === 'gemini'
      ? resolveGeminiDualTrackStatus(verdict, {
          isLookup,
          referenceCountryCode: seenCountry,
        })
      : null;

  const renderGeminiAppListBadge = (supported: boolean | null | undefined) => {
    if (!mounted) {
      return (
        <span
          aria-hidden="true"
          data-nosnippet
          className="skeleton-shimmer inline-block h-[22px] w-14 rounded-full"
        />
      );
    }
    if (supported === true) {
      return (
        <span
          data-nosnippet
          className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
          style={{ background: 'var(--tone-neutral-bg)', color: 'var(--ink-secondary)' }}
        >
          名单未列为受限
        </span>
      );
    }
    if (supported === false) {
      return (
        <span
          data-nosnippet
          className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
          style={{ background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' }}
        >
          位于受限名单
        </span>
      );
    }
    return (
      <span
        data-nosnippet
        className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
        style={{ background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }}
      >
        {isErrorNoReport ? '未识别' : !verdict ? '核验中' : '待核对'}
      </span>
    );
  };

  const renderGeminiApiBadge = () => {
    if (!mounted) {
      return (
        <span
          aria-hidden="true"
          data-nosnippet
          className="skeleton-shimmer inline-block h-[22px] w-14 rounded-full"
        />
      );
    }
    if (!verdict) {
      return (
        <span
          data-nosnippet
          className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
          style={{ background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }}
        >
          {isErrorNoReport ? '未识别' : '核验中'}
        </span>
      );
    }
    const status = geminiStatus ?? resolveGeminiDualTrackStatus(verdict, { isLookup, referenceCountryCode: seenCountry });
    const toneStyle =
      status.apiDetailBadgeTone === 'ok'
        ? { background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }
        : status.apiDetailBadgeTone === 'bad'
          ? { background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' }
          : status.apiDetailBadgeTone === 'warn'
            ? { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }
            : { background: 'var(--tone-neutral-bg)', color: 'var(--ink-secondary)' };
    return (
      <span
        data-nosnippet
        className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
        style={toneStyle}
      >
        {status.apiDetailBadgeLabel}
      </span>
    );
  };

  if (platform === 'gemini') {
    const isBroadcastOrSplit = Boolean(
      report &&
        (report.nativeCheck.status === 'broadcast' ||
          report.geo.discrepancyLevel === 'country'),
    );

    return (
      <section
        className="rounded-xl border p-4"
        style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
        aria-label="Gemini 双轨地区策略与 API 实测"
        data-replay-block=""
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13.5px] font-bold">
            <Layers className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
            <span>Gemini 双轨地区政策与 API 实测端点</span>
          </div>
          {seenCountry ? (
            <span className="font-mono-qc text-[12px] font-semibold">
              {countryCodeToFlag(seenCountry)} {countryCodeToZhName(seenCountry)} ({seenCountry})
            </span>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div
            className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                <Globe2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--active-tone)' }} />
                <span>Gemini 网页 / App 地区政策</span>
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                面向消费级网页与客户端的官方地区快照（名单核对）
              </div>
            </div>
            {renderGeminiAppListBadge(geminiStatus?.rawAppSupported)}
          </div>

          <div
            className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                <Terminal className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--active-tone)' }} />
                <span>Gemini API（AI Studio）地区政策与实测</span>
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                区分开发者接口地区名单与浏览器实时探测结果
              </div>
            </div>
            {renderGeminiApiBadge()}
          </div>
        </div>

        <div className="mt-3">
          {!isLookup ? (
            <PlatformEndpointMatrix
              verdict={verdict}
              placeholderHosts={GEMINI_PLACEHOLDER_HOSTS}
              maskIp={maskIp}
              hasRealIpReport={hasRealIpReport}
              isErrorNoReport={isErrorNoReport}
              compact
              mounted={mounted}
            />
          ) : (
            <div
              className="rounded-lg border px-3 py-2.5 text-[12px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-paper)',
                color: 'var(--ink-secondary)',
              }}
            >
              指定 IP 模式仅核对 Gemini App / API 双轨地区名单与 IP 信誉，未发起浏览器实时端点探测。
            </div>
          )}
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div
            className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11.5px] leading-[1.55]"
            style={
              isBroadcastOrSplit
                ? {
                    borderColor: 'color-mix(in srgb, var(--tone-warn) 36%, var(--border-default))',
                    background: 'var(--tone-warn-bg)',
                    color: 'var(--tone-warn)',
                  }
                : {
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-paper)',
                    color: 'var(--ink-secondary)',
                  }
            }
          >
            <AlertTriangle className="mt-[2px] h-3.5 w-3.5 shrink-0" />
            <span>
              <strong style={{ color: isBroadcastOrSplit ? 'inherit' : 'var(--ink-primary)' }}>
                广播段、多库分歧与 IPv6 优先级：
              </strong>
              Google 自有 GeoIP 对跨区广播段收敛偏慢且高度优先走 IPv6；若双栈归属不同或 RIR 登记国受限，Google 侧可能识别回原登记地区。
            </span>
          </div>

          <div
            className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11.5px] leading-[1.55]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            <Info className="mt-[2px] h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
            <span>
              <strong style={{ color: 'var(--ink-primary)' }}>账号归属地边界：</strong>
              Google 账号关联国家、Play 商店及历史付款资料的优先级常高于实时 IP，这些账号侧状态本站无法读取。
            </span>
          </div>
        </div>
      </section>
    );
  }

  const isClaude = platform === 'claude';
  const placeholderHosts = isClaude ? CLAUDE_PLACEHOLDER_HOSTS : CHATGPT_PLACEHOLDER_HOSTS;

  return (
    <section
      className="rounded-xl border p-4"
      style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
      aria-label={isClaude ? 'Claude 多域名出口与耗时排障矩阵' : 'OpenAI 多域名出口与耗时排障矩阵'}
      data-replay-block=""
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13.5px] font-bold">
          {isClaude ? (
            <ShieldCheck className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
          ) : (
            <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
          )}
          <span>
            {isLookup
              ? `${isClaude ? 'Claude' : 'OpenAI'} 归属地与信誉推断`
              : `${isClaude ? 'Claude' : 'OpenAI'} 多域名出口与耗时排障矩阵`}
          </span>
        </div>
        {!isLookup ? (
          <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {placeholderHosts.length} 端点并发实测
          </span>
        ) : null}
      </div>

      {isLookup ? (
        <div
          className="rounded-lg border px-3 py-2.5 text-[12.5px]"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
        >
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            目标 IP 识别归属地区
          </div>
          <div className="mt-1 font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {seenCountry
              ? `${countryCodeToFlag(seenCountry)} ${countryCodeToZhName(seenCountry)} (${seenCountry})`
              : '暂未识别'}
          </div>
          <p className="m-0 mt-1 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            指定 IP 模式未从该地址直连 {isClaude ? 'Claude' : 'OpenAI'} 各子域名；切回「回到我的 IP」可实测 {placeholderHosts.length} 个核心域名的独立出口、边缘节点与耗时。
          </p>
        </div>
      ) : (
        <PlatformEndpointMatrix
          verdict={verdict}
          placeholderHosts={placeholderHosts}
          maskIp={maskIp}
          hasRealIpReport={hasRealIpReport}
          isErrorNoReport={isErrorNoReport}
          mounted={mounted}
        />
      )}

      {/* ChatGPT-specific Web Cloudflare vs API/Codex Azure routing & Turnstile note */}
      {!isClaude ? (
        <div
          className="mt-3 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11.5px] leading-[1.58]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
            color: 'var(--ink-secondary)',
          }}
        >
          <Info className="mt-[2px] h-3.5 w-3.5 shrink-0" style={{ color: 'var(--active-tone)' }} />
          <span>
            <strong style={{ color: 'var(--ink-primary)' }}>
              Web（Cloudflare）与 API / Codex（Azure）分流及 Turnstile 提示：
            </strong>
            <code className="font-mono-qc">chatgpt.com</code> 位于 Cloudflare 边缘（对机房 ASN、商业 VPN 与同 /24 邻居污染较敏感，易触发 Turnstile 人机验证），而{' '}
            <code className="font-mono-qc">api.openai.com</code> 与 Codex 流量常走 Azure 基础设施，跨域名出口不一致时容易出现网页与 API 表现背离。
          </span>
        </div>
      ) : null}

      {verdict && verdict.reasons.length > 0 ? (
        <div
          className="mt-3 rounded-lg border px-3 py-2.5"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
        >
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            网络层判定依据
          </div>
          <ul
            className="m-0 mt-1 list-disc space-y-1 pl-4 text-[12px] leading-[1.55]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {verdict.reasons.slice(0, 3).map((r) => (
              <li key={r}>{maskIpsInText(r, maskIp)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/**
 * Shared Dedicated AI Workbench Body (proper React component so hooks obey Rules of Hooks)
 */
function AiPlatformDedicatedBody({
  platform,
  platformName,
  ctx,
  layout = 'card',
  variant = 'default',
  disablePromo = false,
}: {
  platform: PlatformId;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | 'Codex';
  ctx: DedicatedRenderContext;
  /** 首屏布局：card = 旧卡片；identity = 设计规范 v2 身份页（需与 InspectionWorkbench 的 dedicatedLayout 一致） */
  layout?: 'card' | 'identity';
  /** 专页变体：codex 时首屏直出终端联动、OpenAI 多域名矩阵与 5 类报错本地归因器 */
  variant?: 'default' | 'codex';
  /** 是否关闭页内推广位（隔离 /codex，不干扰现有 ipsteady-promo / entry-trial 实验） */
  disablePromo?: boolean;
}) {
  const {
    state,
    effectiveReport: report,
    hasRealIpReport,
    maskIp,
    onToggleMaskIp,
    channelSteps,
    isLookup,
    isScanning,
    isErrorNoReport,
    targetIp,
    displayIpRaw,
    geoSummary,
    onInspectScore,
    onOpenCliModal,
    onRetest,
    onUpdateCliLinkage,
    onClearPlatformStability,
  } = ctx;

  const [mounted, setMounted] = useState(false);
  const [cliLinkage, setCliLinkage] = useState<CliLinkageFeedback | null>(null);
  const [fallbackPrevExit, setFallbackPrevExit] = useState<PlatformPrevExit | null>(null);

  useEffect(() => {
    setMounted(true);
    if (!isLookup) {
      const latest = peekLatestPlatformExit(platform);
      if (latest) {
        setFallbackPrevExit({
          ip: latest.ip,
          countryCode: latest.countryCode,
          countryName: latest.countryName,
          ipType: latest.ipType,
          asn: latest.asn,
          seenAt: latest.lastSeenAt,
        });
      }
    }
  }, [isLookup, platform]);

  const effectiveCliLinkage = state.cliLinkage?.[platform] ?? cliLinkage;
  const isClaudeIdentity = layout === 'identity' && !isLookup && platform === 'claude';
  const claudeStatus = useClaudeStatus(mounted && isClaudeIdentity);
  const claudeStatusView = useMemo(
    () =>
      isClaudeIdentity
        ? deriveClaudeStatusView(claudeStatus.payload, claudeStatus.isLoading)
        : null,
    [isClaudeIdentity, claudeStatus.payload, claudeStatus.isLoading],
  );
  const [fallbackBrowserSignals, setFallbackBrowserSignals] =
    useState<BrowserAuthenticitySignals | null>(null);
  const [fallbackStability, setFallbackStability] =
    useState<PlatformStabilitySummary | null>(null);
  const [historyCleared, setHistoryCleared] = useState(false);
  const [clientLocaleInfo, setClientLocaleInfo] = useState<{
    timezone: string | null;
    languages: string[];
  } | null>(null);
  const recordedCompletedAtRef = useRef<string | null>(null);

  const verdict = hasRealIpReport ? state.platforms[platform] : null;
  const platformReport = useMemo(
    () =>
      isLookup
        ? report
        : resolveEffectivePlatformIpReport(verdict, report, state.extraEgressReports),
    [isLookup, report, state.extraEgressReports, verdict],
  );
  const isDatacenter = Boolean(
    platformReport &&
      (platformReport.ipType === 'datacenter' || platformReport.flags.isDatacenter),
  );

  // Reset CLI linkage & historyCleared when scan target/mode restarts
  useEffect(() => {
    setCliLinkage(null);
    setHistoryCleared(false);
  }, [isLookup, targetIp]);

  // Client-only locale & browser authenticity signals fallback (hydration-safe)
  useEffect(() => {
    if (typeof window === 'undefined' || isLookup) return;

    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
      const langs =
        Array.isArray(navigator.languages) && navigator.languages.length > 0
          ? [...navigator.languages]
          : navigator.language
            ? [navigator.language]
            : [];
      setClientLocaleInfo({ timezone: tz, languages: langs });
    } catch {
      setClientLocaleInfo({ timezone: null, languages: [] });
    }

    if (state.browserSignals) return;

    let cancelled = false;
    void collectBrowserAuthenticitySignals().then((signals) => {
      if (!cancelled) {
        setFallbackBrowserSignals(signals);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isLookup, state.browserSignals]);

  // Client-only platform stability fallback (and record exit if orchestrator hasn't populated it)
  useEffect(() => {
    if (typeof window === 'undefined' || isLookup) {
      setFallbackStability(null);
      return;
    }

    if (state.platformStability?.[platform]) {
      setHistoryCleared(false);
      return;
    }

    const exitIp = verdict?.seenIp ?? verdict?.targetIp ?? platformReport?.ip ?? null;
    if (
      state.phase === 'complete' &&
      state.completedAt &&
      exitIp &&
      recordedCompletedAtRef.current !== `${platform}:${state.completedAt}:${exitIp}`
    ) {
      recordedCompletedAtRef.current = `${platform}:${state.completedAt}:${exitIp}`;
      const beforeWrite = peekLatestPlatformExit(platform);
      if (beforeWrite && !fallbackPrevExit) {
        setFallbackPrevExit({
          ip: beforeWrite.ip,
          countryCode: beforeWrite.countryCode,
          countryName: beforeWrite.countryName,
          ipType: beforeWrite.ipType,
          asn: beforeWrite.asn,
          seenAt: beforeWrite.lastSeenAt,
        });
      }
      recordPlatformExit(platform, {
        ip: exitIp,
        countryCode: verdict?.seenCountry ?? platformReport?.geo.primary.countryCode ?? null,
        countryName: platformReport?.geo.primary.countryName ?? null,
        ipType: platformReport?.ipType ?? null,
        asn: platformReport?.asn.asn ?? null,
      });
      setHistoryCleared(false);
    }

    setFallbackStability(readPlatformStability(platform, isDatacenter));
  }, [
    isLookup,
    isDatacenter,
    platform,
    platformReport?.asn.asn,
    platformReport?.geo.primary.countryCode,
    platformReport?.geo.primary.countryName,
    platformReport?.ip,
    platformReport?.ipType,
    state.completedAt,
    state.phase,
    state.platformStability,
    verdict?.seenCountry,
    verdict?.seenIp,
    verdict?.targetIp,
  ]);

  const effectiveBrowserSignals = isLookup
    ? null
    : (state.browserSignals ?? fallbackBrowserSignals);

  const effectiveStability: PlatformStabilitySummary | null = useMemo(() => {
    if (isLookup) return null;
    if (historyCleared) {
      return {
        platform,
        records: [],
        uniqueIps7d: 0,
        uniqueCountries7d: 0,
        hoppingRisk: 'none',
        summary: '已清空本机该平台记录，后续检测将在浏览器本地重新累计。',
      };
    }
    return state.platformStability?.[platform] ?? fallbackStability;
  }, [isLookup, historyCleared, platform, state.platformStability, fallbackStability]);

  // Consume orchestrator-owned assessment directly when complete (or seamlessly fallback in lookup/interim state)
  const effectiveAssessment: AiEnvironmentAssessment | null = useMemo(() => {
    if (!hasRealIpReport || !report) return null;
    if (!isLookup && state.phase !== 'complete') return null;

    const existing = state.aiAssessments?.[platform];
    if (existing && (!cliLinkage || !onUpdateCliLinkage) && (!historyCleared || !onClearPlatformStability)) {
      return existing;
    }
    if (!isLookup && state.phase === 'complete' && existing && onUpdateCliLinkage && onClearPlatformStability) {
      return existing;
    }

    const secondaryIpReports: IpReport[] = [];
    const seenSec = new Set<string>();
    const primaryKey = platformReport?.ip ?? verdict?.targetIp ?? verdict?.seenIp ?? null;
    if (!isLookup && verdict?.endpoints?.length) {
      for (const ep of verdict.endpoints) {
        if (!ep.ip || ep.ip === primaryKey || seenSec.has(ep.ip)) continue;
        const secRep =
          state.extraEgressReports?.[ep.ip] ??
          (ep.ip === report.ip && !report.isPrivate ? report : null);
        if (secRep && !secRep.isPrivate) {
          seenSec.add(ep.ip);
          secondaryIpReports.push(secRep);
        }
      }
    }

    const exitCountry =
      verdict?.seenCountry ??
      platformReport?.geo.primary.countryCode ??
      (!isLookup && verdict?.usesDifferentEgress ? null : (report.geo.primary.countryCode ?? null));
    const exitTimezone = platformReport?.geo.primary.timezone ?? null;

    const { timezoneAlignment: tzAlignment, languageAlignment: langAlignment } =
      resolvePlatformLocaleAlignment({
        isLookup,
        usesDifferentEgress: Boolean(verdict?.usesDifferentEgress),
        siteExitCountry: report.geo.primary.countryCode ?? null,
        platformExitCountry: exitCountry,
        platformExitTimezone: exitTimezone,
        existingTimezoneAlignment: state.environment?.data?.timezoneAlignment ?? null,
        existingLanguageAlignment: state.environment?.data?.languageAlignment ?? null,
        browserTimezone: clientLocaleInfo?.timezone ?? null,
        browserLanguages: clientLocaleInfo?.languages ?? [],
        hasPlatformReport: Boolean(platformReport),
      });

    return evaluateAiEnvironmentRisk({
      platform,
      mode: state.mode,
      ipReport: platformReport,
      secondaryIpReports,
      verdict,
      egress: state.egress,
      webrtc: state.webrtc,
      dns: state.dns,
      environment: state.environment,
      timezoneAlignment: tzAlignment,
      languageAlignment: langAlignment,
      browserSignals: effectiveBrowserSignals,
      cliLinkage: effectiveCliLinkage,
      platformStability: effectiveStability,
    });
  }, [
    effectiveCliLinkage,
    clientLocaleInfo,
    effectiveBrowserSignals,
    effectiveStability,
    hasRealIpReport,
    historyCleared,
    isLookup,
    onClearPlatformStability,
    onUpdateCliLinkage,
    platform,
    platformReport,
    report,
    state.aiAssessments,
    state.dns,
    state.egress,
    state.environment,
    state.extraEgressReports,
    state.mode,
    state.phase,
    state.webrtc,
    verdict,
  ]);

  const enrichedExportState: FullScanState = useMemo(() => {
    if (!effectiveAssessment) return state;
    return {
      ...state,
      browserSignals: effectiveBrowserSignals ?? state.browserSignals,
      platformStability: effectiveStability
        ? { ...(state.platformStability ?? {}), [platform]: effectiveStability }
        : state.platformStability,
      aiAssessments: {
        ...(state.aiAssessments ?? {}),
        [platform]: effectiveAssessment,
      },
    };
  }, [effectiveAssessment, effectiveBrowserSignals, effectiveStability, platform, state]);

  const handleLinkageResult = useCallback(
    (feedback: CliLinkageFeedback) => {
      setCliLinkage(feedback);
      onUpdateCliLinkage?.(platform, feedback);
    },
    [onUpdateCliLinkage, platform],
  );

  const handleHistoryCleared = useCallback(() => {
    setHistoryCleared(true);
    setFallbackPrevExit(null);
    onClearPlatformStability?.(platform);
  }, [onClearPlatformStability, platform]);

  const isAssessmentLoading =
    !isErrorNoReport && (!hasRealIpReport || !effectiveAssessment || (!isLookup && isScanning));
  const cliCopy = PLATFORM_CLI_COPY[platform];

  const [advancedPanel, dispatchAdvancedPanel] = useReducer(advancedPanelReducer, {
    open: false,
    autoExpandedForAnomaly: false,
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOpenAdvanced = () => dispatchAdvancedPanel({ type: 'open' });
    window.addEventListener('ipqc:open-advanced', onOpenAdvanced);
    return () => window.removeEventListener('ipqc:open-advanced', onOpenAdvanced);
  }, []);

  const hasEndpointAnomaly = Boolean(
    verdict?.diagnostics &&
      (verdict.diagnostics.routingConsistent === false ||
        Boolean(verdict.diagnostics.splitRoutingNote) ||
        verdict.endpoints?.some((e) => e.status === 'restricted' || e.status === 'blocked')),
  );
  useEffect(() => {
    dispatchAdvancedPanel({ type: 'sync_anomaly', hasAnomaly: hasEndpointAnomaly });
  }, [hasEndpointAnomaly]);
  const showAdvanced = advancedPanel.open;

  const effectivePrevExit: PlatformPrevExit | null =
    isLookup || historyCleared
      ? null
      : state.platformPrevExit && platform in state.platformPrevExit
        ? (state.platformPrevExit[platform] ?? null)
        : fallbackPrevExit;

  const exitDrift = useMemo(() => {
    if (!isClaudeIdentity || !mounted || !effectivePrevExit) return null;
    if (!hasRealIpReport || !platformReport || state.phase !== 'complete') {
      return 'pending' as const;
    }
    const stabilityCheck = effectiveAssessment?.checks.find((c) => c.key === 'ip_stability');
    return buildExitDrift(
      effectivePrevExit,
      {
        ip: verdict?.seenIp ?? verdict?.targetIp ?? platformReport.ip,
        countryCode: verdict?.seenCountry ?? platformReport.geo.primary.countryCode ?? null,
        ipType: platformReport.ipType ?? null,
      },
      stabilityCheck,
      effectiveStability?.uniqueIps7d ?? 0,
    );
  }, [
    isClaudeIdentity,
    mounted,
    effectivePrevExit,
    hasRealIpReport,
    platformReport,
    state.phase,
    effectiveAssessment?.checks,
    verdict?.seenIp,
    verdict?.targetIp,
    verdict?.seenCountry,
    effectiveStability?.uniqueIps7d,
  ]);

  const driftTrackedRunRef = useRef<string | null>(null);
  useEffect(() => {
    if (!exitDrift || exitDrift === 'pending' || !platformReport?.ip) return;
    const runId = `${platform}|${state.startedAt ?? 'run'}|${platformReport.ip}`;
    if (driftTrackedRunRef.current === runId) return;
    driftTrackedRunRef.current = runId;
    trackEvent('drift_view', {
      page: platform,
      kind: exitDrift.kind,
      soft: exitDrift.soft,
      ago_bucket: exitDrift.agoBucket,
      action: 'shown',
    });
  }, [exitDrift, platform, platformReport?.ip, state.startedAt]);

  const handleToggleAdvanced = useCallback(() => {
    const next = !advancedPanel.open;
    dispatchAdvancedPanel({ type: 'toggle' });
    trackEvent('details_interact', {
      page: platform,
      action: next ? 'expand_advanced' : 'collapse_advanced',
    });
  }, [advancedPanel.open, platform]);

  const handleOpenAdvanced = useCallback(() => {
    dispatchAdvancedPanel({ type: 'open' });
    trackEvent('details_interact', {
      page: platform,
      action: 'expand_advanced',
    });
  }, [platform]);

  const handleDriftClick = useCallback(() => {
    if (exitDrift && exitDrift !== 'pending') {
      trackEvent('drift_view', {
        page: platform,
        kind: exitDrift.kind,
        soft: exitDrift.soft,
        ago_bucket: exitDrift.agoBucket,
        action: 'click',
      });
    }
    dispatchAdvancedPanel({ type: 'open' });
    jumpTo(`qc-history-${platform}`, { waitMs: 320, block: 'center' });
  }, [exitDrift, platform]);

  const handleTrackTerminalClick = useCallback(
    (source: TerminalEntrySource) => {
      const termRow = buildTerminalExitRow(effectiveCliLinkage, maskIp);
      const viewport =
        typeof window !== 'undefined' && window.innerWidth >= 768 ? 'desktop' : 'mobile';
      trackEvent('exit_terminal_click', {
        page: platform,
        source,
        term_state: termRow.terminal?.state ?? 'unchecked',
        viewport,
      });
    },
    [effectiveCliLinkage, maskIp, platform],
  );

  const handleOpenTerminal = useCallback(
    (source: TerminalEntrySource) => {
      handleTrackTerminalClick(source);
      onOpenCliModal(source);
    },
    [handleTrackTerminalClick, onOpenCliModal],
  );

  const handleTriageOpen = useCallback(
    (symptom: TriageSymptomId, source: 'chip' | 'hash', result: TriageResult) => {
      trackEvent('triage_open', {
        page: platform,
        symptom,
        source,
        scan_state: result.scanState,
        official: result.officialState,
        signal_warn: result.signalWarnCount,
      });
    },
    [platform],
  );

  const envActionGuides = useMemo(
    () => buildEnvActionGuidesMap(effectiveAssessment?.priorityActions),
    [effectiveAssessment?.priorityActions],
  );

  const envFactorIds = useMemo(
    () => (effectiveAssessment?.factors ?? []).map((f) => f.id),
    [effectiveAssessment?.factors],
  );

  const ipReputationContext = useMemo(
    () =>
      platformReport
        ? {
            ipType: platformReport.ipType,
            ipTypeReasonCode: platformReport.ipTypeReasonCode,
            isDatacenter,
            isRelay: Boolean(platformReport.flags.isRelay),
            isMobile: Boolean(platformReport.flags.isMobile || platformReport.ipType === 'mobile'),
            hasBlacklist: Boolean(
              platformReport.flags.isTor ||
                platformReport.flags.inSpamhausDrop ||
                (platformReport.flags.blacklistHitCount ?? 0) > 0,
            ),
          }
        : undefined,
    [isDatacenter, platformReport],
  );

  // 环境体检 3×3 + 本机信号：旧卡片布局和身份页布局共用
  const envSection = mounted ? (
    <>
      <AiEnvironmentMatrix
        checks={effectiveAssessment?.checks ?? null}
        isLoading={isAssessmentLoading}
        isLookup={isLookup}
        maskIp={maskIp}
        onRetest={onRetest}
        actionGuides={envActionGuides}
        platformName={platformName}
        ipReputationContext={ipReputationContext}
        factorIds={envFactorIds}
      />
      {!isLookup ? (
        <ChineseEnvSignalsCard
          signals={state.environment?.data?.chineseBrowserSignals}
          isLoading={isScanning}
        />
      ) : null}
    </>
  ) : (
    <section
      className="mt-5 rounded-2xl border p-4 sm:p-5"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
      aria-label="环境体检"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Activity className="h-4.5 w-4.5" style={{ color: 'var(--active-tone)' }} />
          <h2 className="m-0 text-[16px] font-bold" style={{ color: 'var(--ink-primary)' }}>
            环境体检
          </h2>
        </div>
        <span
          aria-hidden="true"
          data-nosnippet
          className="skeleton-shimmer h-5 w-16 rounded-full"
        />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {SSR_AI_ENV_KEYS.map(({ key, title, Icon }) => (
          <div
            key={key}
            className="flex flex-col gap-2 rounded-xl border p-3.5"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <span
                  className="flex h-6 w-6 items-center justify-center rounded-md"
                  style={{ background: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <span
                  className="text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {title}
                </span>
              </span>
              <div
                aria-hidden="true"
                data-nosnippet
                className="skeleton-shimmer h-4 w-10 rounded-full"
              />
            </div>
            <div
              aria-hidden="true"
              data-nosnippet
              className="skeleton-shimmer h-4 w-3/4 rounded"
            />
          </div>
        ))}
      </div>
    </section>
  );

  // 进阶工具：域名排障矩阵 + 网页 vs 终端 + 7 日出口记录（两种布局共用）
  const advancedContent = (
    <>
      <PlatformEndpointDiagnosticSection
        platform={platform}
        verdict={verdict}
        report={platformReport}
        referenceCountryCode={
          verdict?.seenCountry ??
          platformReport?.geo.primary.countryCode ??
          state.ipReport?.geo.primary.countryCode ??
          null
        }
        hasRealIpReport={hasRealIpReport}
        isLookup={isLookup}
        isErrorNoReport={isErrorNoReport}
        maskIp={maskIp}
        mounted={mounted}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {layout === 'identity' && !isLookup ? null : (
          <div className="lg:col-span-7">
            {isLookup ? (
              <LookupTargetFactsCard report={platformReport} maskIp={maskIp} />
            ) : (
              <div
                className="flex h-full flex-col rounded-xl border p-4"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13.5px] font-bold">
                    <Terminal className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
                    <span>{cliCopy.title}</span>
                  </div>
                  <Link
                    href="/cli"
                    className="shrink-0 text-[11.5px] font-medium whitespace-nowrap underline underline-offset-3"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    完整页 →
                  </Link>
                </div>
                <p
                  className="m-0 mb-3 text-[12px] leading-[1.55]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {cliCopy.subtitle}
                </p>
                <CliLinkageWidget
                  platform={platform}
                  browserIp={displayIpRaw}
                  browserGeo={geoSummary}
                  browserScore={report?.score.value ?? null}
                  browserGradeLabel={report?.score.label ?? null}
                  maskIp={maskIp}
                  variant="compact"
                  autoStart
                  onLinkageResult={handleLinkageResult}
                />
              </div>
            )}
          </div>
        )}

        <div
          id={`qc-history-${platform}`}
          className={`qc-jump ${layout === 'identity' && !isLookup ? 'lg:col-span-12' : 'lg:col-span-5'}`}
        >
          <PlatformStabilityCard
            platform={platform}
            platformName={platformName}
            stability={effectiveStability}
            browserSignals={effectiveBrowserSignals}
            isDatacenter={isDatacenter}
            isLookup={isLookup}
            maskIp={maskIp}
            onHistoryCleared={handleHistoryCleared}
          />
        </div>
      </div>
    </>
  );

  // 分享 / 复制 Markdown / 网页 vs 终端（旧卡片布局用）
  const isCodexVariant = variant === 'codex' && !isLookup;
  const handleScrollToCodexCli = useCallback(() => {
    if (typeof window === 'undefined') return;
    document
      .getElementById('codex-cli-linkage')
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const exportSection = mounted ? (
      <ExportActions
        scanState={enrichedExportState}
        isLookupMode={isLookup}
        disabled={!hasRealIpReport || isScanning}
        focusPlatform={platform}
        onOpenCliModal={
          !isLookup
            ? isCodexVariant
              ? handleScrollToCodexCli
              : () => onOpenCliModal('footer')
            : undefined
        }
      />
    ) : (
      <div
        data-seo-protect="ipqc-export-actions"
        className="mt-auto flex flex-wrap items-center gap-2 border-t pt-3.5"
        style={{ borderColor: 'var(--border-default)' }}
      >
        <button
          type="button"
          disabled
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[10px] border px-4 text-[13px] font-semibold whitespace-nowrap opacity-45"
          style={{
            borderColor: 'var(--bg-inverse)',
            background: 'var(--bg-inverse)',
            color: 'var(--ink-inverse)',
          }}
        >
          <Share2 className="h-3.5 w-3.5" />
          <span>分享结果</span>
        </button>
        <button
          type="button"
          disabled
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[10px] border px-3.5 text-[13px] font-medium whitespace-nowrap opacity-45"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
            color: 'var(--ink-primary)',
          }}
        >
          <ClipboardCopy className="h-3.5 w-3.5" />
          <span>复制 Markdown 卡</span>
        </button>
        {!isLookup ? (
          <button
            type="button"
            disabled
            className="inline-flex h-9 items-center justify-center gap-2 rounded-[10px] border px-3.5 text-[13px] font-medium whitespace-nowrap opacity-45 sm:ml-auto"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-primary)',
            }}
          >
            <Terminal className="h-3.5 w-3.5" style={{ color: 'var(--ink-secondary)' }} />
            <span>网页 vs 终端出口对比</span>
          </button>
        ) : null}
      </div>
    );

  // 展开 / 收起进阶工具，并记一次交互
  const toggleAdvanced = handleToggleAdvanced;

  const aiPromoEligible =
    Boolean(ctx.promoEligible) &&
    !isLookup &&
    hasRealIpReport &&
    Boolean(platformReport) &&
    !platformReport!.isPrivate &&
    !platformReport!.dataFreshness.degraded &&
    typeof platformReport!.score.value === 'number' &&
    Number.isFinite(platformReport!.score.value);

  // 身份页布局：自查时用设计规范 v2 的首屏；查指定 IP 仍走下面的旧卡片
  if (layout === 'identity' && !isLookup) {
    return (
      <AiPageHome
        platform={platform}
        platformName={platformName === 'Codex' ? 'ChatGPT' : platformName}
        state={state}
        mounted={mounted}
        isScanning={isScanning}
        isErrorNoReport={isErrorNoReport}
        assessment={effectiveAssessment}
        verdict={verdict}
        report={hasRealIpReport ? platformReport : null}
        maskIp={maskIp}
        statusLine={ctx.statusLine}
        historyCompareSlot={ctx.historyCompareSlot}
        promoEligible={aiPromoEligible}
        restoredFromCache={ctx.restoredFromCache}
        scanRoundKey={ctx.scanRoundKey}
        onToggleMask={onToggleMaskIp}
        onRetest={onRetest}
        statusSlot={null}
        envSlot={envSection}
        exportSlot={
          mounted ? (
            <ExportActions
              scanState={enrichedExportState}
              isLookupMode={isLookup}
              disabled={!hasRealIpReport || isScanning}
              focusPlatform={platform}
              bare
            />
          ) : null
        }
        advancedSlot={advancedContent}
        advancedOpen={showAdvanced}
        onToggleAdvanced={toggleAdvanced}
        drift={exitDrift}
        onDriftClick={handleDriftClick}
        cliLinkage={effectiveCliLinkage}
        onCliLinkageUpdate={handleLinkageResult}
        onTrackTerminalClick={handleTrackTerminalClick}
        onOpenTerminal={handleOpenTerminal}
        statusView={claudeStatusView}
        statusLoading={claudeStatus.isLoading}
        onRefreshStatus={claudeStatus.onRefresh}
        onTriageOpen={handleTriageOpen}
      />
    );
  }

  return (
    <div data-seo-protect="ai-platform-workbench">
      {/* 0. Claude 官方服务状态（仅 /claude 客户端挂载后请求本站 /api/claude-status，不进 SSR/评分） */}
      {mounted && platform === 'claude' ? <ClaudeStatusCard /> : null}

      {/* 1. 结论卡：先给分数、风险等级、出口线路与核心影响项 */}
      {mounted ? (
        <div data-nosnippet>
          <AiRiskHeroCard
            scanComplete={state.phase === 'complete'}
            runKey={platformReport ? `${platform}|${state.startedAt ?? 'run'}|${platformReport.ip}` : null}
            platform={platform}
            platformName={platformName}
            assessment={effectiveAssessment}
            verdict={verdict}
            report={platformReport}
            egress={state.egress?.data ?? null}
            hasRealIpReport={hasRealIpReport}
            isLookup={isLookup}
            isScanning={isScanning}
            isErrorNoReport={isErrorNoReport}
            maskIp={maskIp}
            topAction={effectiveAssessment?.priorityActions?.[0] ?? null}
            onToggleMaskIp={onToggleMaskIp}
            onInspectScore={onInspectScore}
            onRetest={onRetest}
          />
        </div>
      ) : (
        <div
          className="mb-4 overflow-hidden rounded-xl border"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
        >
          <div className="grid grid-cols-1 lg:grid-cols-12">
            {/* Left SSR Skeleton Column */}
            <div
              className="flex flex-col justify-between gap-3.5 border-b p-4 max-[374px]:px-2.5 sm:p-5 lg:col-span-5 lg:border-r lg:border-b-0"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <div>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1.5 text-[14px] font-semibold"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    <span>{platformName} 环境评分</span>
                  </span>
                  <span
                    aria-hidden="true"
                    data-nosnippet
                    className="skeleton-shimmer h-3.5 w-12 rounded"
                  />
                </div>

                <div className="flex items-center gap-2 sm:gap-4">
                  <div className="qc-ai-orb" aria-hidden="true" data-nosnippet>
                    <div className="skeleton-shimmer m-auto aspect-square w-4/5 rounded-full" />
                  </div>

                  <div aria-hidden="true" data-nosnippet className="min-w-0 flex-1">
                    <div className="skeleton-shimmer h-7 w-36 max-w-full rounded-full" />
                    <div className="mt-2 space-y-1.5">
                      <div className="skeleton-shimmer h-3.5 w-36 max-w-full rounded" />
                      <div className="skeleton-shimmer h-3 w-full max-w-[210px] rounded" />
                    </div>
                  </div>
                </div>

                <div className="mt-4 pt-2" aria-label="5 档 AI 环境风控标尺">
                  <div className="grid grid-cols-5 gap-[3px]">
                    {AI_RISK_TIERS.map((tierItem) => {
                      const meta = SSR_AI_TIER_SHORT_LABELS[tierItem.tier];
                      return (
                        <div
                          key={tierItem.tier}
                          className="h-[7px] rounded-[2px] first:rounded-l-full last:rounded-r-full"
                          style={{ background: meta?.vividVar ?? 'var(--vivid-tier0)', opacity: 0.2 }}
                        />
                      );
                    })}
                  </div>
                  <div className="mt-2 grid grid-cols-5 gap-[3px] text-center leading-none">
                    {AI_RISK_TIERS.map((tierItem) => (
                      <span
                        key={tierItem.tier}
                        className="text-[12px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {SSR_AI_TIER_SHORT_LABELS[tierItem.tier]?.shortLabel ?? tierItem.label}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Right SSR Skeleton Column */}
            <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 lg:col-span-7">
              <div aria-hidden="true" data-nosnippet className="flex items-center justify-between gap-2">
                <div className="skeleton-shimmer h-7 w-28 rounded-full" />
                <div className="skeleton-shimmer h-7 w-24 rounded-full" />
              </div>

              <div
                className="rounded-xl border p-3.5"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span
                    className="inline-flex items-center gap-1.5 font-semibold"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    <GitFork className="h-3.5 w-3.5" style={{ color: 'var(--ink-muted)' }} />
                    <span>{isLookup ? '查询目标 IP' : '出口线路对比'}</span>
                  </span>
                </div>

                {isLookup ? (
                  <div
                    aria-hidden="true"
                    data-nosnippet
                    className="rounded-lg border px-3 py-2.5"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <div className="skeleton-shimmer h-5 w-44 rounded" />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {['国内出口', '本站出口', `${platformName} 出口`].map((label) => (
                      <div
                        key={label}
                        className="rounded-xl border px-3.5 py-3"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          background: 'var(--bg-paper)',
                        }}
                      >
                        <div className="text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {label}
                        </div>
                        <div aria-hidden="true" data-nosnippet>
                          <div className="skeleton-shimmer mt-1.5 h-5 w-28 rounded" />
                          <div className="skeleton-shimmer mt-2 h-3.5 w-16 rounded" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-1">
                <div
                  className="mb-2.5 flex items-center gap-1.5 text-[13px] font-semibold"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  <span>主要影响项</span>
                </div>
                <div aria-hidden="true" data-nosnippet className="flex flex-wrap gap-2">
                  <div className="skeleton-shimmer h-7 w-36 rounded-lg" />
                  <div className="skeleton-shimmer h-7 w-32 rounded-lg" />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. 优先核对：紧跟结论卡，一眼看懂需重点核查项 */}
      <div className="mt-5">
        {mounted ? (
          <div data-nosnippet data-replay-block="">
            <ChecklistSection
              suggestions={effectiveAssessment?.priorityActions ?? []}
              isScanning={isScanning}
              phase={state.phase}
              isLookupMode={isLookup}
              maskIp={maskIp}
              channelSteps={channelSteps}
              onRetest={onRetest}
            />
          </div>
        ) : (
          <div
            className="overflow-hidden rounded-xl border"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
            }}
          >
            <div
              className="flex items-center justify-between gap-3 border-b px-4 py-2.5 text-[14px] leading-normal"
              style={{ borderColor: 'var(--border-default)' }}
            >
              <span
                className="shrink-0 font-semibold whitespace-nowrap"
                style={{ color: 'var(--ink-primary)' }}
              >
                优先核对
              </span>
              <span
                aria-hidden="true"
                data-nosnippet
                className="skeleton-shimmer h-3.5 w-14 rounded"
              />
            </div>
            <div
              aria-hidden="true"
              data-nosnippet
              className="flex flex-wrap items-center gap-1.5 px-3.5 py-3"
              style={{ background: 'var(--bg-paper)' }}
            >
              <span className="skeleton-shimmer h-6 w-16 rounded-full" />
              <span className="skeleton-shimmer h-6 w-20 rounded-full" />
              <span className="skeleton-shimmer h-6 w-18 rounded-full" />
              <span className="skeleton-shimmer h-6 w-20 rounded-full" />
              <span className="skeleton-shimmer h-6 w-18 rounded-full" />
            </div>
          </div>
        )}
      </div>

      {/* 2.5 Codex 专页一等公民工作区：终端出口只读联动 + OpenAI 多域名矩阵 + 5 类高频报错本地归因 */}
      {isCodexVariant ? (
        <>
          <CodexCliWorkspace
            mounted={mounted}
            browserIp={displayIpRaw}
            browserGeo={geoSummary}
            browserScore={report?.score.value ?? null}
            browserGradeLabel={report?.score.label ?? null}
            maskIp={maskIp}
            onLinkageResult={handleLinkageResult}
          />

          <div id="codex-domain-matrix" className="mt-5">
            <PlatformEndpointDiagnosticSection
              platform={platform}
              verdict={verdict}
              report={platformReport}
              referenceCountryCode={
                verdict?.seenCountry ??
                platformReport?.geo.primary.countryCode ??
                state.ipReport?.geo.primary.countryCode ??
                null
              }
              hasRealIpReport={hasRealIpReport}
              isLookup={isLookup}
              isErrorNoReport={isErrorNoReport}
              maskIp={maskIp}
              mounted={mounted}
            />
          </div>

          <CodexErrorMatcher
            assessment={effectiveAssessment}
            verdict={verdict}
            cliLinkage={effectiveCliLinkage}
            maskIp={maskIp}
            mounted={mounted}
          />
        </>
      ) : null}

      {/* 3. 环境体检：清爽 3x3 卡片，点击任意一项展开详情与比对依据 */}
      {envSection}

      {!disablePromo ? (
        <IpsteadyPromo
          page={platform}
          compact
          ready={aiPromoEligible}
          restoredFromCache={Boolean(ctx.restoredFromCache)}
          scanRoundKey={ctx.scanRoundKey}
          score={platformReport?.score.value ?? null}
          report={hasRealIpReport ? platformReport : null}
          aiAssessment={effectiveAssessment}
          placement="after_env"
        />
      ) : null}

      {/* 4. 各网站访问速度与进阶工具（Codex 专页已把终端联动与多域名矩阵前置，下方直接展示 7 日稳定性与浏览器摘要） */}
      {isCodexVariant ? (
        <div id="qc-history-codex" className="mt-5">
          <PlatformStabilityCard
            platform={platform}
            platformName={platformName}
            stability={effectiveStability}
            browserSignals={effectiveBrowserSignals}
            isDatacenter={isDatacenter}
            isLookup={isLookup}
            maskIp={maskIp}
            onHistoryCleared={handleHistoryCleared}
          />
        </div>
      ) : (
      <div
        className="mt-5 rounded-2xl border"
        style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={handleToggleAdvanced}
              aria-expanded={showAdvanced}
              className="cursor-pointer text-left text-[15px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              各网站访问速度与进阶工具
            </button>
            <InfoTip
              align="left"
              label="进阶工具说明"
              content="包含各核心域名连通速度、终端 CLI 出口对比、7 日出口记录和浏览器硬件摘要，适合排查复杂网络问题。"
            />
          </div>
          <button
            type="button"
            onClick={handleToggleAdvanced}
            aria-expanded={showAdvanced}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[13px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <span>{showAdvanced ? '收起' : '展开'}</span>
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-150 ${showAdvanced ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        {!showAdvanced ? (
          <PlatformDomainPillStrip
            platform={platform}
            verdict={verdict}
            referenceCountryCode={
              verdict?.seenCountry ??
              platformReport?.geo.primary.countryCode ??
              state.ipReport?.geo.primary.countryCode ??
              null
            }
            mounted={mounted}
            onExpand={handleOpenAdvanced}
          />
        ) : null}

        {showAdvanced ? (
          <div
            data-replay-block=""
            className="space-y-4 border-t p-4 sm:p-5"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
          >
            {advancedContent}
          </div>
        ) : null}
      </div>
      )}

      {/* 5. Export Actions */}
      <div className="mt-5">
        {exportSection}
      </div>
    </div>
  );
}

/* ============================================================================
 * Shared Banner: AI Pages Reject Third-Party IP Lookup
 * ============================================================================ */
function AiLookupRejectedBanner({
  platformName,
  rejectedLookupIp,
}: {
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | 'Codex';
  rejectedLookupIp?: string | null;
}) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!rejectedLookupIp || typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (url.searchParams.has('ip') || url.searchParams.has('rejected')) {
      url.searchParams.delete('ip');
      url.searchParams.delete('rejected');
      const nextSearch = url.searchParams.toString();
      window.history.replaceState(
        null,
        '',
        url.pathname + (nextSearch ? `?${nextSearch}` : '') + url.hash,
      );
    }
  }, [rejectedLookupIp]);

  if (!rejectedLookupIp || dismissed) return null;

  return (
    <div
      role="status"
      data-replay-block=""
      className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-xl border px-4 py-3 text-[12.5px] leading-[1.6]"
      style={{
        borderColor: 'color-mix(in srgb, var(--tone-warn) 32%, var(--border-default))',
        background: 'var(--tone-warn-bg)',
        color: 'var(--ink-primary)',
      }}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Info className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--tone-warn)' }} />
        <div className="min-w-0">
          <p className="m-0">
            <strong>{platformName} IP 检测仅支持本机出口实测：</strong>
            本页仅检测当前设备出口，需要由当前设备直连目标接口并核验本机环境，不支持输入第三方 IP 检测。当前已自动为你检测本机出口。
          </p>
          <Link
            href="/"
            className="mt-1 inline-flex items-center gap-1 font-semibold underline underline-offset-3"
            style={{ color: 'var(--ink-primary)' }}
          >
            <span>前往 IP 纯净度查询 →</span>
          </Link>
        </div>
      </div>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="关闭提示"
        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/* ============================================================================
 * 1. Claude Dedicated Workbench
 * ============================================================================ */
export function ClaudeWorkbench({
  rejectedLookupIp = null,
  initialLookupIp = null,
}: {
  rejectedLookupIp?: string | null;
  initialLookupIp?: string | null;
}) {
  const rejectedIp = rejectedLookupIp ?? initialLookupIp ?? null;
  const renderClaudeBody = (ctx: DedicatedRenderContext) => (
    <AiPlatformDedicatedBody platform="claude" platformName="Claude" ctx={ctx} layout="identity" />
  );

  return (
    <>
      <AiLookupRejectedBanner platformName="Claude" rejectedLookupIp={rejectedIp} />
      <InspectionWorkbench
        heading="Claude IP 检测"
        subheading="检测出口纯净度、4 域名可达性、本机泄露与终端出口一致性"
        initialLookupIp={null}
        focusPlatform="claude"
        showSearchBar={false}
        collapseDetailsByDefault
        dedicatedRendersExport
        dedicatedLayout="identity"
        renderDedicatedBody={renderClaudeBody}
      />
    </>
  );
}

/* ============================================================================
 * 2. ChatGPT Dedicated Workbench
 * ============================================================================ */
export function ChatGptWorkbench({
  rejectedLookupIp = null,
  initialLookupIp = null,
}: {
  rejectedLookupIp?: string | null;
  initialLookupIp?: string | null;
}) {
  const rejectedIp = rejectedLookupIp ?? initialLookupIp ?? null;
  const renderChatGptBody = (ctx: DedicatedRenderContext) => (
    <AiPlatformDedicatedBody platform="chatgpt" platformName="ChatGPT" ctx={ctx} />
  );

  return (
    <>
      <AiLookupRejectedBanner platformName="ChatGPT" rejectedLookupIp={rejectedIp} />
      <InspectionWorkbench
        heading="ChatGPT IP 检测"
        subheading="一键排查 ChatGPT / OpenAI 与 Codex 的多域名分流、机房风控与终端出口一致性"
        initialLookupIp={null}
        focusPlatform="chatgpt"
        showSearchBar={false}
        collapseDetailsByDefault
        dedicatedRendersExport
        renderDedicatedBody={renderChatGptBody}
      />
    </>
  );
}

/* ============================================================================
 * 3. Gemini Dedicated Workbench
 * ============================================================================ */
export function GeminiWorkbench({
  rejectedLookupIp = null,
  initialLookupIp = null,
}: {
  rejectedLookupIp?: string | null;
  initialLookupIp?: string | null;
}) {
  const rejectedIp = rejectedLookupIp ?? initialLookupIp ?? null;
  const renderGeminiBody = (ctx: DedicatedRenderContext) => (
    <AiPlatformDedicatedBody platform="gemini" platformName="Gemini" ctx={ctx} />
  );

  return (
    <>
      <AiLookupRejectedBanner platformName="Gemini" rejectedLookupIp={rejectedIp} />
      <InspectionWorkbench
        heading="Gemini IP 检测"
        subheading="一键核对 Gemini App / API 双轨地区、IPv6 双栈优先级与跨区广播风险"
        initialLookupIp={null}
        focusPlatform="gemini"
        showSearchBar={false}
        collapseDetailsByDefault
        dedicatedRendersExport
        renderDedicatedBody={renderGeminiBody}
      />
    </>
  );
}

/* ============================================================================
 * 4. Codex Dedicated Workbench (OpenAI Codex CLI & App)
 * ============================================================================ */
export function CodexWorkbench({
  rejectedLookupIp = null,
  initialLookupIp = null,
}: {
  rejectedLookupIp?: string | null;
  initialLookupIp?: string | null;
}) {
  const rejectedIp = rejectedLookupIp ?? initialLookupIp ?? null;
  const renderCodexBody = (ctx: DedicatedRenderContext) => (
    <AiPlatformDedicatedBody
      platform="chatgpt"
      platformName="Codex"
      ctx={ctx}
      variant="codex"
      disablePromo
    />
  );

  return (
    <>
      <AiLookupRejectedBanner platformName="Codex" rejectedLookupIp={rejectedIp} />
      <InspectionWorkbench
        heading="Codex IP 检测"
        subheading="实测 api.openai.com 与 chatgpt.com 分流、网页 vs Codex CLI 终端出口一致性与 5 类常见报错归因"
        initialLookupIp={null}
        focusPlatform="chatgpt"
        showSearchBar={false}
        collapseDetailsByDefault
        dedicatedRendersExport
        renderDedicatedBody={renderCodexBody}
      />
    </>
  );
}
