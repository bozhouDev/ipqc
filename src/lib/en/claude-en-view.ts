/**
 * English view-model and pure translation layer for `/en/claude`.
 *
 * Maps canonical outputs from `evaluateAiEnvironmentRisk`, `probeClaudeRaw`,
 * `IpReport`, and `/api/claude-status` into idiomatic English using structured
 * keys, enum values, and rule IDs so zero Chinese strings leak into the UI
 * while every score, hard cap, and status matches the canonical engine 100%.
 */

import {
  countryCodeToFlag,
  formatDisplayIp,
  formatEndpointLatency,
  maskIpsInText,
  maskPtrHostname,
} from '@/components/ui/theme-tokens';
import {
  countryCodeToEnName,
  formatAiRiskTierEn,
  formatIpTypeEn,
  formatPurityGradeEn,
} from '@/lib/en/formatters';
import {
  DUAL_ISP_FAQ_ID,
  type AiExitDrift,
  type AiExitDriftKind,
  type AiExitAgoBucket,
  type DualIspStatus,
  type TerminalState,
} from '@/lib/ai-page/view-model';
import {
  AI_REGION_SNAPSHOT_DATE,
  CLAUDE_UNSUPPORTED_COUNTRIES,
} from '@/lib/probes/ai-platforms';
import { isExternalAbuseOnly } from '@/lib/purity/blacklist-fact';
import { createGaugeScale, type GaugeScale } from '@/lib/purity/gauge';
import {
  AI_RISK_PLATFORM_WEIGHTS,
  AI_RISK_TIERS,
} from '@/lib/scoring/ai-risk-rules';
import {
  buildEnCliMismatchActionGuide,
  buildEnClockContradictionActionGuide,
  buildEnDnsActionGuide,
  buildEnGeolocationActionGuide,
  buildEnIpv6ActionGuide,
  buildEnPlatformMismatchActionGuide,
  buildEnWebRtcActionGuide,
} from '@/lib/probes/action-guides';
import type {
  ActionGuide,
  AiEnvCheckItem,
  AiEnvCheckKey,
  AiEnvironmentAssessment,
  AiRiskFactor,
  AiRiskTier,
  BrowserAuthenticitySignals,
  ClaudeServiceStatusPayload,
  CliLinkageFeedback,
  DnsLeakReport,
  DnsResolverInfo,
  EgressReport,
  EnvironmentReport,
  IpReport,
  LanguageAlignmentResult,
  PlatformEndpointProbe,
  PlatformEndpointStatus,
  PlatformPrevExit,
  PlatformStabilitySummary,
  PlatformVerdict,
  TimezoneAlignmentResult,
  WebRtcNoticeReason,
  WebRtcReport,
  WebRtcUnknownReason,
} from '@/types/ipqc';

export type EnTone = 'ok' | 'warn' | 'bad' | 'neutral';
export { DUAL_ISP_FAQ_ID, type DualIspStatus, type TerminalState };

export const EN_HAN_CHAR_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;

export function safeEnString(
  raw: string | null | undefined,
  fallback: string = '',
): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed || EN_HAN_CHAR_RE.test(trimmed)) return fallback;
  return trimmed;
}

export const ANTHROPIC_SUPPORTED_REGIONS_URL =
  'https://www.anthropic.com/legal/supported-regions';
function isClaudeListedRestrictedCountry(
  countryCode: string | null | undefined,
): boolean {
  const cc = countryCode?.trim().toUpperCase();
  return Boolean(cc && CLAUDE_UNSUPPORTED_COUNTRIES.has(cc));
}

export const CLAUDE_PRIVACY_URL = 'https://privacy.claude.com';
export const CLAUDE_STATUS_URL = 'https://status.claude.com';

export const EN_CLAUDE_DISCLAIMER =
  'Evaluates network- and browser-layer risk signals only. Account history, registration method, billing/payment profile, and usage patterns are assessed independently by the platform and cannot guarantee account standing.';

export const EN_CLAUDE_IPQC_CLI_CMD =
  'npx -y github:bozhouDev/ipqc-cli claude --mask';

export const EN_CLAUDE_ANTHROPIC_DIRECT_CMD =
  'curl -sS --max-time 6 https://api.anthropic.com/cdn-cgi/trace | grep -E "^(ip|loc|colo)="; curl -sS --max-time 6 -o /dev/null -w "Anthropic API HTTP %{http_code} (401=reached auth layer, 403=request rejected)\\n" https://api.anthropic.com/v1/models';

export function buildEnClaudeCodeDiagnosePrompt(curlCommand: string): string {
  return [
    'Please run a read-only network egress comparison in my local terminal within 2 minutes. Do not edit any files, environment variables, system settings, or install packages.',
    '1. Run this command to report the terminal exit IP seen by ipqc.cc back to the web page I have open:',
    curlCommand,
    '2. Run this command to inspect the exit country and unauthenticated auth-layer HTTP status for api.anthropic.com:',
    EN_CLAUDE_ANTHROPIC_DIRECT_CMD,
    '3. Run this command to list only proxy-related variable names (never print secret values):',
    "printenv | cut -d= -f1 | grep -iE '^((https?|all|no)_proxy|anthropic_base_url)$'",
    'Summarize in three short lines: terminal exit country to ipqc.cc; exit country and HTTP code to api.anthropic.com; and which variable names appeared in step 3 (or "none"). Report facts only.',
    'Note: Run this in my local machine terminal rather than a remote cloud sandbox.',
  ].join('\n');
}

/* ============================================================================
 * 5-Tier Scale & Gauge (aligned with AI_RISK_TIERS)
 * ========================================================================== */

export interface EnClaudeTierMeta {
  tier: AiRiskTier;
  label: string;
  riskLabel: string;
  badgeText: string;
  shortGaugeLabel: string;
  min: number;
  hi: number;
  range: string;
  riskRange: string;
  description: string;
}

const SHORT_GAUGE_LABEL_EN: Record<AiRiskTier, string> = {
  critical: 'Critical',
  high: 'High',
  elevated: 'Elevated',
  low: 'Steady',
  minimal: 'Natural',
};

export const EN_CLAUDE_GAUGE_TIERS: readonly EnClaudeTierMeta[] = [...AI_RISK_TIERS]
  .sort((a, b) => a.min - b.min)
  .map((t) => {
    const en = formatAiRiskTierEn(t.tier);
    const tierLabel = t.tier === 'low' ? 'Generally Solid' : en.label;
    const badgeText =
      t.tier === 'minimal' || t.tier === 'low'
        ? `${tierLabel} · ${en.banLikelihoodLabel}`
        : tierLabel;
    return {
      tier: t.tier,
      label: tierLabel,
      riskLabel: en.banLikelihoodLabel,
      badgeText,
      shortGaugeLabel: SHORT_GAUGE_LABEL_EN[t.tier],
      min: t.min,
      hi: t.max >= 100 ? 100 : t.max + 1,
      range: t.range,
      riskRange: t.riskRange,
      description: en.description,
    };
  });

export const EN_CLAUDE_GAUGE_SCALE: GaugeScale = createGaugeScale(
  EN_CLAUDE_GAUGE_TIERS,
);

const AI_TIER_COLOR_SLOTS = [1, 2, 3, 4, 6] as const;
export const EN_CLAUDE_SEGMENT_COLORS: readonly string[] =
  AI_TIER_COLOR_SLOTS.map((n) => `var(--vivid-tier${n})`);
export const EN_CLAUDE_INK_COLORS: readonly string[] = AI_TIER_COLOR_SLOTS.map(
  (n) => `var(--tone-tier${n})`,
);

export function enAiTierIndex(tier: AiRiskTier | null | undefined): number | null {
  if (!tier) return null;
  const idx = EN_CLAUDE_GAUGE_TIERS.findIndex((t) => t.tier === tier);
  return idx >= 0 ? idx : null;
}

export function getEnClaudeTierMeta(tier: AiRiskTier): EnClaudeTierMeta {
  return (
    EN_CLAUDE_GAUGE_TIERS.find((t) => t.tier === tier) ??
    EN_CLAUDE_GAUGE_TIERS[0]
  );
}

/* ============================================================================
 * Official Claude Service Status View (/api/claude-status)
 * ========================================================================== */

export type EnClaudeStatusTone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

export interface EnClaudeStatusComponentView {
  id: string;
  name: string;
  status: string;
  statusLabel: string;
  knownStatus: boolean;
  tone: EnClaudeStatusTone;
}

export interface EnClaudeStatusView {
  tone: EnClaudeStatusTone;
  badgeLabel: string;
  headline: string;
  autoExpand: boolean;
  isUnavailable: boolean;
  sourceUrl: string;
  components: EnClaudeStatusComponentView[];
  incidents: ClaudeServiceStatusPayload['incidents'];
  maintenances: ClaudeServiceStatusPayload['maintenances'];
}

const KNOWN_CLAUDE_STATUS_EN: Record<
  string,
  { label: string; tone: EnClaudeStatusTone }
> = {
  operational: { label: 'Operational', tone: 'ok' },
  degraded_performance: { label: 'Degraded Performance', tone: 'warn' },
  partial_outage: { label: 'Partial Outage', tone: 'bad' },
  major_outage: { label: 'Major Outage', tone: 'bad' },
  under_maintenance: { label: 'Under Maintenance', tone: 'info' },
};

function resolveStatusPageUrl(rawUrl: string | null | undefined): string {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return CLAUDE_STATUS_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return CLAUDE_STATUS_URL;
    }
    if (parsed.pathname.startsWith('/api/') || parsed.pathname.endsWith('.json')) {
      return parsed.origin;
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return CLAUDE_STATUS_URL;
  }
}

export function formatStatusTimestampEn(
  iso: string | null | undefined,
): string {
  if (!iso) return 'Not provided';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'shortOffset',
    }).formatToParts(date);
    const pick = (type: string) =>
      parts.find((p) => p.type === type)?.value ?? '';
    const y = pick('year');
    const mo = pick('month');
    const d = pick('day');
    const h = pick('hour');
    const mi = pick('minute');
    const s = pick('second');
    const tz = pick('timeZoneName').replace(/^GMT/, 'UTC') || 'UTC';
    if (y && mo && d && h && mi && s) {
      return `${y}-${mo}-${d} ${h}:${mi}:${s} ${tz}`;
    }
  } catch {
    // Fallback below
  }
  return date.toISOString();
}

export function deriveEnClaudeStatus(
  payload: ClaudeServiceStatusPayload | null,
  isLoading: boolean,
): EnClaudeStatusView {
  const sourceUrl = resolveStatusPageUrl(payload?.sourceUrl);

  if (isLoading && !payload) {
    return {
      tone: 'neutral',
      badgeLabel: 'Checking',
      headline: 'Checking official Claude service status...',
      autoExpand: false,
      isUnavailable: false,
      sourceUrl,
      components: [],
      incidents: [],
      maintenances: [],
    };
  }

  if (!payload || !payload.ok) {
    return {
      tone: 'neutral',
      badgeLabel: 'Unavailable',
      headline: 'Official Claude status temporarily unavailable',
      autoExpand: false,
      isUnavailable: true,
      sourceUrl,
      components: [],
      incidents: [],
      maintenances: [],
    };
  }

  const nonGroup = payload.components.filter((c) => !c.group);
  const rawComponents = nonGroup.length > 0 ? nonGroup : payload.components;

  const components: EnClaudeStatusComponentView[] = rawComponents.map((c) => {
    const known = Object.prototype.hasOwnProperty.call(
      KNOWN_CLAUDE_STATUS_EN,
      c.status,
    );
    const meta = known ? KNOWN_CLAUDE_STATUS_EN[c.status] : null;
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      statusLabel: meta?.label ?? (c.status || 'Unknown'),
      knownStatus: c.knownStatus !== false && known,
      tone: meta?.tone ?? 'neutral',
    };
  });

  const abnormal = components.filter(
    (c) =>
      c.knownStatus &&
      (c.status === 'degraded_performance' ||
        c.status === 'partial_outage' ||
        c.status === 'major_outage'),
  );
  const maintenance = components.filter(
    (c) => c.knownStatus && c.status === 'under_maintenance',
  );
  const unknown = components.filter((c) => !c.knownStatus);
  const operational = components.filter(
    (c) => c.knownStatus && c.status === 'operational',
  );

  const incidents = payload.incidents ?? [];
  const maintenances = payload.maintenances ?? [];

  if (abnormal.length > 0) {
    const hasMajor = abnormal.some((c) => c.status === 'major_outage');
    const hasPartial = abnormal.some((c) => c.status === 'partial_outage');
    const tone: EnClaudeStatusTone = hasMajor || hasPartial ? 'bad' : 'warn';
    const badgeLabel = hasMajor
      ? 'Major Outage'
      : hasPartial
        ? 'Partial Outage'
        : 'Degraded';
    const headline =
      abnormal.length <= 2
        ? abnormal.map((c) => `${c.name}: ${c.statusLabel}`).join(' · ')
        : `${abnormal[0].name}: ${abnormal[0].statusLabel} (+${abnormal.length - 1} more affected)`;

    return {
      tone,
      badgeLabel,
      headline,
      autoExpand: true,
      isUnavailable: false,
      sourceUrl,
      components,
      incidents,
      maintenances,
    };
  }

  if (maintenance.length > 0 || maintenances.length > 0) {
    return {
      tone: 'info',
      badgeLabel: 'Maintenance',
      headline:
        maintenance.length > 0
          ? `${maintenance.map((c) => c.name).join(', ')} under maintenance`
          : 'Scheduled Claude maintenance in progress',
      autoExpand: true,
      isUnavailable: false,
      sourceUrl,
      components,
      incidents,
      maintenances,
    };
  }

  if (unknown.length > 0) {
    return {
      tone: 'neutral',
      badgeLabel: 'Unknown',
      headline: `Unrecognized status on ${unknown.map((c) => c.name).join(', ')}`,
      autoExpand: true,
      isUnavailable: false,
      sourceUrl,
      components,
      incidents,
      maintenances,
    };
  }

  if (incidents.length > 0) {
    return {
      tone: 'warn',
      badgeLabel: 'Incident',
      headline: 'Active incident posted on Claude status page',
      autoExpand: true,
      isUnavailable: false,
      sourceUrl,
      components,
      incidents,
      maintenances,
    };
  }

  if (components.length > 0 && operational.length === components.length) {
    return {
      tone: 'ok',
      badgeLabel: 'Operational',
      headline: 'Official Claude Service Status: Operational',
      autoExpand: false,
      isUnavailable: false,
      sourceUrl,
      components,
      incidents,
      maintenances,
    };
  }

  return {
    tone: 'neutral',
    badgeLabel: 'Unavailable',
    headline: 'Official Claude status temporarily unavailable',
    autoExpand: false,
    isUnavailable: true,
    sourceUrl,
    components,
    incidents,
    maintenances,
  };
}

/* ============================================================================
 * 4 Anthropic Domain Probes Table
 * ========================================================================== */

export interface EnClaudeDomainProbeRow {
  id: string;
  role: string;
  host: string;
  reachable: boolean;
  ip: string | null;
  ipDisplay: string;
  countryCode: string | null;
  countryName: string;
  flag: string;
  colo: string | null;
  httpStatus: number | null;
  latencyMs: number | null;
  latencyText: string;
  status: PlatformEndpointStatus | 'pending';
  statusBadge: string;
  tone: EnTone;
  barWidth: number;
  width: number;
  detail: string;
}

export interface EnClaudeEndpointRow {
  id: string;
  host: string;
  role: string;
  text: string;
  tone: EnTone;
  width: number;
}

const CLAUDE_PLACEHOLDER_DOMAINS = [
  { id: 'claude-web', role: 'Web App', host: 'claude.ai' },
  { id: 'claude-api', role: 'API Endpoint', host: 'api.anthropic.com' },
  { id: 'claude-platform', role: 'Developer Console', host: 'platform.claude.com' },
  { id: 'claude-console', role: 'Anthropic Console', host: 'console.anthropic.com' },
] as const;

function translateEndpointDetailEn(
  ep: PlatformEndpointProbe,
  countryName: string,
): { badge: string; tone: EnTone; detail: string } {
  if (ep.id === 'claude-api') {
    if (ep.status === 'restricted') {
      return {
        badge: ep.httpStatus ? `HTTP ${ep.httpStatus} · Restricted` : 'Restricted',
        tone: 'bad',
        detail: isClaudeListedRestrictedCountry(ep.country)
          ? `HTTP ${ep.httpStatus ?? 403} — exit country (${countryName}) is in the restricted region list.`
          : `HTTP ${ep.httpStatus ?? 403} — API returned a regional restriction (reference region not listed as restricted or unknown).`,
      };
    }
    if (ep.status === 'blocked') {
      return {
        badge: `HTTP ${ep.httpStatus ?? 403} · Rejected`,
        tone: 'warn',
        detail:
          'HTTP 403 — edge/policy or request-level rejection depending on response body (not an automatic ASN ban).',
      };
    }
    if (ep.status === 'ok' || ep.status === 'slow') {
      const code = ep.httpStatus ?? 401;
      const authNote =
        code === 401
          ? `HTTP 401 — reached auth layer (unauthenticated probe passed regional gating)`
          : `HTTP ${code} — API endpoint reachable`;
      return {
        badge:
          ep.status === 'slow'
            ? `HTTP ${code} · Slow`
            : `HTTP ${code} · Auth Layer`,
        tone: ep.status === 'slow' ? 'warn' : 'ok',
        detail:
          ep.status === 'slow'
            ? `${authNote}; elevated latency observed.`
            : authNote,
      };
    }
    return {
      badge: ep.httpStatus ? `HTTP ${ep.httpStatus}` : 'Unreachable',
      tone: 'neutral',
      detail: ep.reachable
        ? 'Edge trace reachable; API status endpoint timed out or blocked CORS.'
        : 'API endpoint timed out or failed to connect.',
    };
  }

  switch (ep.status) {
    case 'ok':
      return {
        badge: ep.colo ? `CF ${ep.colo}` : 'Reachable',
        tone: 'ok',
        detail: ep.colo
          ? `Trace responded cleanly via Cloudflare ${ep.colo}.`
          : 'Trace responded cleanly.',
      };
    case 'slow':
      return {
        badge: 'Slow',
        tone: 'warn',
        detail: `Trace reachable with elevated latency (${formatEndpointLatency(ep.latencyMs)}).`,
      };
    case 'restricted':
      return {
        badge: 'Restricted',
        tone: 'bad',
        detail: isClaudeListedRestrictedCountry(ep.country)
          ? `Observed exit in restricted region list (${countryName}).`
          : 'API returned a regional restriction (reference region not listed as restricted or unknown).',
      };
    case 'blocked':
      return {
        badge: ep.httpStatus ? `HTTP ${ep.httpStatus} · Blocked` : 'Blocked',
        tone: 'bad',
        detail: 'Edge or policy layer rejected the probe.',
      };
    case 'error':
    default:
      return {
        badge: ep.httpStatus ? `HTTP ${ep.httpStatus}` : 'Timeout',
        tone: 'neutral',
        detail: 'Trace timed out or could not be reached from this browser.',
      };
  }
}

export function buildEnClaudeDomainRows(
  verdict: PlatformVerdict | null,
  maskIp: boolean,
): EnClaudeDomainProbeRow[] {
  const byId = new Map((verdict?.endpoints ?? []).map((e) => [e.id, e]));

  return CLAUDE_PLACEHOLDER_DOMAINS.map((meta) => {
    const ep = byId.get(meta.id);
    if (!ep) {
      return {
        id: meta.id,
        role: meta.role,
        host: meta.host,
        reachable: false,
        ip: null,
        ipDisplay: '—',
        countryCode: null,
        countryName: 'Pending',
        flag: '🌐',
        colo: null,
        httpStatus: null,
        latencyMs: null,
        latencyText: '—',
        status: 'pending',
        statusBadge: 'Probing',
        tone: 'neutral',
        detail: 'Awaiting live browser probe.',
        barWidth: 0,
        width: 0,
      };
    }

    const countryCode = ep.country ?? null;
    const countryName = countryCode ? countryCodeToEnName(countryCode) : 'Unknown';
    const flag = countryCodeToFlag(countryCode);
    const ms =
      typeof ep.latencyMs === 'number' && Number.isFinite(ep.latencyMs)
        ? Math.round(ep.latencyMs)
        : null;
    const barWidth =
      ms !== null
        ? Math.max(6, Math.min(100, Math.round((ms / 800) * 100)))
        : ep.reachable
          ? 100
          : 0;
    const { badge, tone, detail } = translateEndpointDetailEn(ep, countryName);

    return {
      id: meta.id,
      role: meta.role,
      host: meta.host,
      reachable: ep.reachable,
      ip: ep.ip,
      ipDisplay: ep.ip ? formatDisplayIp(ep.ip, maskIp) : '—',
      countryCode,
      countryName,
      flag,
      colo: ep.colo,
      httpStatus: ep.httpStatus,
      latencyMs: ms,
      latencyText: formatEndpointLatency(ms),
      status: ep.status,
      statusBadge: badge,
      tone,
      detail,
      barWidth,
      width: barWidth,
    };
  });
}

const EN_ENDPOINT_ROLE_BY_ID: Record<string, string> = {
  'claude-web': 'Web App',
  'claude-api': 'API Endpoint',
  'claude-platform': 'Developer Console',
  'claude-console': 'Anthropic Console',
};

/** Compact endpoint reachability bars with deterministic width (0–100) */
export function buildEnEndpoints(
  verdict: PlatformVerdict | null,
): EnClaudeEndpointRow[] {
  const eps: PlatformEndpointProbe[] = verdict?.endpoints ?? [];
  return eps.map((ep) => {
    const ms =
      typeof ep.latencyMs === 'number' && Number.isFinite(ep.latencyMs)
        ? Math.round(ep.latencyMs)
        : null;
    const width =
      ms !== null
        ? Math.max(4, Math.min(100, Math.round((ms / 800) * 100)))
        : ep.reachable
          ? 100
          : 0;
    const role = EN_ENDPOINT_ROLE_BY_ID[ep.id] ?? safeEnString(ep.role, ep.host);
    switch (ep.status) {
      case 'ok':
        return {
          id: ep.id,
          host: ep.host,
          role,
          text: ms !== null ? `${ms}ms` : 'Reachable',
          tone: 'ok',
          width,
        };
      case 'slow':
        return {
          id: ep.id,
          host: ep.host,
          role,
          text: ms !== null ? `${ms}ms · Slow` : 'Slow',
          tone: 'warn',
          width,
        };
      case 'restricted':
        return {
          id: ep.id,
          host: ep.host,
          role,
          text: `${ep.httpStatus ? `${ep.httpStatus} · ` : ''}Unsupported`,
          tone: 'bad',
          width: 100,
        };
      case 'blocked':
        return {
          id: ep.id,
          host: ep.host,
          role,
          text: `${ep.httpStatus ? `${ep.httpStatus} · ` : ''}Blocked`,
          tone: 'bad',
          width: 100,
        };
      default:
        return {
          id: ep.id,
          host: ep.host,
          role,
          text: 'Unreachable',
          tone: 'neutral',
          width: 0,
        };
    }
  });
}

export interface EnClaudeSplitAlert {
  tone: 'ok' | 'warn' | 'bad';
  title: string;
  detail: string;
}

export function buildEnClaudeSplitAlert(
  verdict: PlatformVerdict | null,
  maskIp: boolean,
): EnClaudeSplitAlert | null {
  if (!verdict || !verdict.endpoints || verdict.endpoints.length === 0) {
    return null;
  }
  const diag = verdict.diagnostics;
  if (!diag) return null;

  const traced = verdict.endpoints.filter((e) => e.reachable && (e.ip || e.country));
  if (diag.uniqueCountries.length > 1) {
    const pairs = traced
      .map(
        (e) =>
          `${e.host} → ${e.country ? `${countryCodeToEnName(e.country)} (${e.country})` : 'Unknown'}`,
      )
      .join('; ');
    return {
      tone: 'bad',
      title: `Cross-country split-routing detected (${diag.uniqueCountries.join(' / ')})`,
      detail: `Anthropic domains resolved to different countries (${pairs}). Mixing exit countries between web auth and API calls commonly causes OAuth refresh errors or session invalidation.`,
    };
  }

  if (diag.uniqueIps.length > 1) {
    const pairs = traced
      .filter((e) => e.ip)
      .map((e) => `${e.host} → ${formatDisplayIp(e.ip, maskIp)}`)
      .join('; ');
    return {
      tone: 'warn',
      title: `Same-country multi-IP split detected (${diag.uniqueIps.length} exit IPs)`,
      detail: `All observed domains are in the same country, but used distinct exit IPs (${pairs}). Keep all Anthropic subdomains on a single egress IP when possible.`,
    };
  }

  const webEp = verdict.endpoints.find((e) => e.id === 'claude-web');
  const apiEp = verdict.endpoints.find((e) => e.id === 'claude-api');
  if (
    webEp?.reachable &&
    apiEp?.reachable &&
    webEp.latencyMs !== null &&
    apiEp.latencyMs !== null &&
    ((apiEp.latencyMs >= webEp.latencyMs * 3 && apiEp.latencyMs > 1500) ||
      (apiEp.latencyMs > 2500 && webEp.latencyMs < 2000))
  ) {
    return {
      tone: 'warn',
      title: `API latency bottleneck on api.anthropic.com`,
      detail: `claude.ai responded in ${formatEndpointLatency(webEp.latencyMs)}, while api.anthropic.com took ${formatEndpointLatency(apiEp.latencyMs)}.`,
    };
  }

  if (diag.routingConsistent === true && diag.uniqueCountries.length === 1) {
    const cc = diag.uniqueCountries[0];
    return {
      tone: 'ok',
      title: `Consistent routing across ${traced.length} Anthropic domains`,
      detail: `All measured Anthropic endpoints share the same exit in ${countryCodeToEnName(cc)} (${cc}).`,
    };
  }

  return null;
}

/* ============================================================================
 * DNS / WebRTC / Network Type Helpers (Zero Chinese Leaks)
 * ========================================================================== */

function translateDnsProviderEn(resolver: DnsResolverInfo): string {
  const isp = (resolver.isp ?? '').trim();
  const ip = (resolver.ip ?? '').trim();
  if (/alidns|alibaba|aliyun|\u963f\u91cc/i.test(isp) || /^223\.[56]\./.test(ip)) {
    return 'Alibaba Public DNS';
  }
  if (/dnspod|tencent|\u817e\u8baf/i.test(isp) || /^119\.2[89]\./.test(ip)) {
    return 'Tencent DNSPod';
  }
  if (/chinanet|china telecom|\u7535\u4fe1/i.test(isp)) return 'China Telecom DNS';
  if (/china unicom|\u8054\u901a/i.test(isp)) return 'China Unicom DNS';
  if (/china mobile|\u79fb\u52a8/i.test(isp)) return 'China Mobile DNS';
  if (/cernet|\u6559\u80b2\u7f51/i.test(isp)) return 'CERNET DNS';
  if (/114/.test(isp) || /^114\.114\./.test(ip)) return '114 DNS';
  if (isp && !/[\u4e00-\u9fff]/.test(isp)) return isp;
  const cc = resolver.country ? countryCodeToEnName(resolver.country) : null;
  return cc ? `${cc} Recursive DNS` : 'Recursive DNS Resolver';
}

function summarizeDualIspEn(report: IpReport | null): 'verified' | 'pseudo' | 'none' {
  if (!report) return 'none';
  const status = report.subleaseInfo?.status ?? null;
  if (
    status === 'subleased_hosting' ||
    (report.flags.isSubleased && status !== 'subleased_org')
  ) {
    return 'pseudo';
  }
  if (
    status === 'native_isp' &&
    (report.ipType === 'residential' ||
      report.ipType === 'mobile' ||
      report.ipType === 'isp_unverified')
  ) {
    return 'verified';
  }
  return 'none';
}

function resolveWebRtcUnknownEn(webrtc: WebRtcReport): WebRtcUnknownReason | null {
  if (webrtc.unknownReason) return webrtc.unknownReason;
  if (webrtc.hasMdnsOnly || webrtc.candidates.some((c) => c.status === 'mdns_only')) {
    return 'mdns_only';
  }
  if (webrtc.candidates.some((c) => c.status === 'private_only')) {
    return 'private_only';
  }
  if (
    webrtc.candidates.length > 0 &&
    webrtc.candidates.every((c) => c.status === 'timeout')
  ) {
    return 'all_timeout';
  }
  if (webrtc.status === 'error' || webrtc.candidates.some((c) => c.status === 'error')) {
    return 'error';
  }
  return null;
}

function resolveWebRtcNoticeEn(webrtc: WebRtcReport): WebRtcNoticeReason {
  if (webrtc.noticeReason) return webrtc.noticeReason;
  if (webrtc.hasDomesticLeak) {
    return webrtc.globalStunIps.length > 0
      ? 'domestic_stun_with_global_match'
      : 'domestic_stun_no_global_response';
  }
  if (webrtc.protocolFamilyMismatch) return 'protocol_family_mismatch';
  return 'domestic_stun_with_global_match';
}

/* ============================================================================
 * 9-Dimension Checklist (Official Policy vs. Network-Layer Heuristic)
 * ========================================================================== */

export type PolicyLayerKind =
  | 'Official Policy'
  | 'Network Heuristic'
  | 'Browser Signal'
  | 'Local History';

export interface EnClaudeCheckCitation {
  label: string;
  url: string;
}

export interface EnClaudeCheckItem {
  key: AiEnvCheckKey;
  title: string;
  layerTag: PolicyLayerKind;
  status: AiEnvCheckItem['status'];
  statusLabel: string;
  currentValue: string;
  recommendedLabel: string;
  recommendedValue: string;
  detail: string;
  citations?: EnClaudeCheckCitation[];
  faqAnchor?: { id: string; label: string } | null;
}

export interface EnClaudeAssessmentContext {
  assessment: AiEnvironmentAssessment;
  verdict: PlatformVerdict | null;
  report: IpReport | null;
  secondaryReports?: IpReport[];
  egress?: EgressReport | null;
  webrtc?: WebRtcReport | null;
  dns?: DnsLeakReport | null;
  environment?: EnvironmentReport | null;
  timezoneAlignment?: TimezoneAlignmentResult | null;
  languageAlignment?: LanguageAlignmentResult | null;
  browserSignals?: BrowserAuthenticitySignals | null;
  cliLinkage?: CliLinkageFeedback | null;
  platformStability?: PlatformStabilitySummary | null;
  maskIp: boolean;
}

const CHECK_STATUS_LABEL_EN: Record<AiEnvCheckItem['status'], string> = {
  pass: 'Pass',
  notice: 'Notice',
  warn: 'Caution',
  fail: 'Issue',
  unknown: 'Pending',
};

function formatCountryPair(code: string | null | undefined): string {
  if (!code) return 'Unknown Region';
  const upper = code.trim().toUpperCase();
  const en = countryCodeToEnName(upper);
  return en && en !== upper ? `${en} (${upper})` : upper;
}

function formatBlacklistSummaryEn(report: IpReport): string {
  if (isExternalAbuseOnly(report)) {
    return 'External abuse intelligence flag (no public blocklist hit)';
  }
  const f = report.flags;
  const parts: string[] = [];
  if (f.inSpamhausDrop) parts.push('Spamhaus DROP');
  if (f.inAsnDrop) parts.push('Spamhaus ASN-DROP');
  if (f.inBitwire) parts.push('Bitwire');
  if (f.ipsumHits > 0) parts.push(`IPsum (${f.ipsumHits} lists)`);
  if (
    report.score.breakdown.some((b) => b.id === 'blocklist_de') ||
    Boolean(f.blacklistSummary?.includes('Blocklist.de'))
  ) {
    parts.push('Blocklist.de');
  }
  const effectiveHits = f.effectiveDnsblHits ?? [];
  if (effectiveHits.length > 0) {
    parts.push(`DNSBL (${effectiveHits.join(', ')})`);
  }
  if (f.isAbuser && parts.length === 0) {
    return 'External abuse intelligence flag (no public blocklist hit)';
  }
  return parts.join(', ') || 'Public abuse list';
}

export function buildEnClaudeChecks(
  ctx: EnClaudeAssessmentContext,
): EnClaudeCheckItem[] {
  const {
    assessment,
    verdict,
    report,
    secondaryReports = [],
    egress,
    webrtc,
    dns,
    environment,
    timezoneAlignment,
    languageAlignment,
    browserSignals,
    cliLinkage,
    platformStability,
    maskIp,
  } = ctx;

  const rawByKey = new Map(assessment.checks.map((c) => [c.key, c]));
  const exitCountry =
    verdict?.seenCountry ?? report?.geo.primary.countryCode ?? null;
  const items: EnClaudeCheckItem[] = [];

  // 1. Region Compliance (Official Policy)
  const rawRegion = rawByKey.get('region');
  const regionStatus = rawRegion?.status ?? 'unknown';
  let regionCurrent = formatCountryPair(exitCountry);
  let regionDetail = `Checked against Anthropic Supported Regions (snapshot ${AI_REGION_SNAPSHOT_DATE}).`;

  if (regionStatus === 'fail') {
    const listedRestricted = isClaudeListedRestrictedCountry(exitCountry);
    regionCurrent = listedRestricted
      ? `${formatCountryPair(exitCountry)} · Restricted List`
      : `${formatCountryPair(exitCountry)} · API Regional Restriction`;
    regionDetail = listedRestricted
      ? `Exit location (${formatCountryPair(exitCountry)}) is in Anthropic's restricted region list (snapshot ${AI_REGION_SNAPSHOT_DATE}).`
      : 'API returned a regional restriction (reference region not listed as restricted or unknown).';
  } else if (regionStatus === 'warn') {
    regionCurrent = `${formatCountryPair(exitCountry)} · HTTP ${verdict?.apiHttpStatus ?? 403} Rejected`;
    regionDetail =
      'Exit country is not on the unsupported list, yet api.anthropic.com returned HTTP 403. Depending on the response body, this may reflect an edge/policy or request-level rejection rather than an automatic ASN ban.';
  } else if (regionStatus === 'pass') {
    regionCurrent = `${formatCountryPair(exitCountry)} · Supported`;
    regionDetail =
      verdict?.apiProbeStatus === 'pass'
        ? `Exit region is supported (snapshot ${AI_REGION_SNAPSHOT_DATE}) and unauthenticated probe to api.anthropic.com reached the auth layer (HTTP ${verdict.apiHttpStatus ?? 401}).`
        : `Exit country is not on Anthropic's unsupported regions list (snapshot ${AI_REGION_SNAPSHOT_DATE}).`;
  } else {
    regionCurrent = exitCountry
      ? `${formatCountryPair(exitCountry)} · Unverified`
      : 'Region Pending';
    regionDetail = 'Awaiting full region classification and API endpoint probe.';
  }

  items.push({
    key: 'region',
    title: 'Region Compliance',
    layerTag: 'Official Policy',
    status: regionStatus,
    statusLabel: CHECK_STATUS_LABEL_EN[regionStatus],
    currentValue: regionCurrent,
    recommendedLabel: 'Policy Baseline',
    recommendedValue: `Exit located in an Anthropic-supported country/region (snapshot ${AI_REGION_SNAPSHOT_DATE})`,
    detail: regionDetail,
    citations: [
      {
        label: 'Anthropic Supported Regions',
        url: ANTHROPIC_SUPPORTED_REGIONS_URL,
      },
      { label: 'Claude Privacy Policy', url: CLAUDE_PRIVACY_URL },
    ],
  });

  // 2. IP Reputation & Network Type (Network Heuristic)
  const rawIpRep = rawByKey.get('ip_reputation');
  const ipStatus = rawIpRep?.status ?? 'unknown';
  let ipCurrent = 'Pending IP reputation data';
  let ipDetail = 'Waiting for ASN, DNSBL, and subnet reputation analysis.';

  if (verdict?.usesDifferentEgress && !report) {
    ipCurrent = 'Independent egress unverified';
    ipDetail =
      'Claude traffic used a different exit IP than the primary IPQC check. Per strict attribution isolation, the primary exit IP reputation is not cross-applied.';
  } else if (report && !report.score.insufficientEvidence) {
    const f = report.flags;
    const typeEn = formatIpTypeEn(report.ipType, report.ipTypeLabel);
    const dualIsp = summarizeDualIspEn(report);
    const purityScore =
      report.score.value !== null ? `${report.score.value}/100 Purity` : 'Unscored';
    const issues: string[] = [];

    if (f.isTor) issues.push('Tor exit');
    if (f.inSpamhausDrop || f.inAsnDrop) issues.push('Spamhaus DROP');
    if (
      f.ipsumHits >= 3 ||
      f.inBitwire ||
      (f.effectiveDnsblHits?.length ?? 0) > 0 ||
      (f.isAbuser && !f.inSpamhausDrop && !f.inAsnDrop)
    ) {
      issues.push(formatBlacklistSummaryEn(report));
    } else if (f.ipsumHits >= 1) {
      issues.push(`IPsum (${f.ipsumHits} list${f.ipsumHits > 1 ? 's' : ''})`);
    }
    if (
      (f.isVpn ||
        f.isBotProxy ||
        f.isProxy ||
        f.isBot ||
        f.isWarp ||
        f.isResidentialProxy) &&
      !f.isRelay
    ) {
      issues.push(
        f.isWarp
          ? 'Cloudflare WARP shared tunnel'
          : f.isVpn
            ? safeEnString(f.vpnProvider)
              ? `Commercial VPN (${safeEnString(f.vpnProvider)})`
              : 'Commercial VPN'
            : f.isResidentialProxy
              ? 'Residential Proxy Pool'
              : 'Proxy / Bot Relay',
      );
    } else if (dualIsp === 'pseudo') {
      issues.push('Subleased Hosting (Pseudo Dual-ISP)');
    } else if (assessment.factors.some((fac) => fac.id === 'dirty_vps')) {
      issues.push('Public VPS Hosting');
    } else if (report.ipType === 'datacenter' || f.isDatacenter) {
      issues.push('Datacenter ASN');
    } else if (report.ipTypeReasonCode === 'backbone_transit') {
      issues.push('Backbone Transit ASN');
    }

    if (report.neighbor.flaggedCount >= 5) {
      issues.push(`/24 neighbor abuse (${report.neighbor.flaggedCount})`);
    }
    if (report.nativeCheck.status === 'broadcast') {
      issues.push(
        `Broadcast (${report.nativeCheck.registeredCountry ?? '?'} → ${report.nativeCheck.locatedCountry ?? '?'})`,
      );
    }
    if (secondaryReports.length > 0 && assessment.factors.some((fac) => fac.id === 'secondary_api_ip_risk')) {
      issues.push('Secondary subdomain egress risk');
    }

    const dualIspTag =
      dualIsp === 'verified'
        ? ' · Verified Dual-ISP'
        : dualIsp === 'pseudo'
          ? ' · Pseudo Dual-ISP'
          : '';
    ipCurrent =
      issues.length > 0
        ? `${typeEn}${dualIspTag} · ${issues.slice(0, 2).join(' · ')}`
        : `${typeEn}${dualIspTag} · ${purityScore} · No blacklists`;

    ipDetail =
      issues.length > 0
        ? `${purityScore} (${typeEn}). Observed heuristic risk signals: ${issues.join('; ')}.`
        : report.ipType === 'isp_unverified'
          ? `${purityScore} (${typeEn}; residential access unconfirmed via PTR/RDAP). Clean across queried blacklists and anonymizer feeds.`
          : `${purityScore} (${typeEn}). Clean across queried public blacklists and anonymizer feeds.`;
  }

  items.push({
    key: 'ip_reputation',
    title: 'IP Reputation & Network Type',
    layerTag: 'Network Heuristic',
    status: ipStatus,
    statusLabel: CHECK_STATUS_LABEL_EN[ipStatus],
    currentValue: maskIpsInText(ipCurrent, maskIp),
    recommendedLabel: 'Baseline',
    recommendedValue: 'Verified residential/mobile ISP or clean non-blacklisted ASN',
    detail: maskIpsInText(ipDetail, maskIp),
  });

  // 3. 4-Domain & Terminal Routing Parity
  const rawRouting = rawByKey.get('routing_parity');
  const routingStatus = rawRouting?.status ?? 'unknown';
  const diag = verdict?.diagnostics ?? null;
  const crossCountrySplit = Boolean(diag && diag.uniqueCountries.length > 1);
  const sameCountryMultiIp = Boolean(
    diag && !crossCountrySplit && diag.uniqueIps.length > 1,
  );
  const rel = cliLinkage?.egressRelation;
  const cliDualStack =
    cliLinkage?.status === 'mismatch' && rel === 'dual_stack_same_asn';
  const cliMismatch =
    cliLinkage?.status === 'mismatch' &&
    !cliDualStack &&
    rel !== 'unknown' &&
    Boolean(cliLinkage?.browserIp && cliLinkage?.cliIp);
  const cliMatched = cliLinkage?.status === 'matched';

  let routingCurrent = 'Awaiting domain & CLI parity check';
  let routingDetail =
    'Waiting for 4-domain Anthropic probes or optional terminal CLI comparison.';
  if (crossCountrySplit || cliMismatch) {
    const parts: string[] = [];
    if (crossCountrySplit) {
      parts.push(`Cross-country split (${diag!.uniqueCountries.join('/')})`);
    }
    if (cliMismatch) {
      parts.push('Browser ≠ Terminal CLI');
    }
    routingCurrent = parts.join(' · ');
    routingDetail =
      'Multiple exit countries or different Browser vs. Terminal IPs detected. Split sessions can trigger OAuth errors or additional verification.';
  } else if (sameCountryMultiIp || cliDualStack) {
    const parts: string[] = [];
    if (sameCountryMultiIp) {
      parts.push(`${diag!.uniqueIps.length} same-country IPs`);
    }
    if (cliDualStack) {
      parts.push('Same-ASN IPv4/IPv6 dual-stack');
    }
    routingCurrent = parts.join(' · ');
    routingDetail = cliDualStack
      ? 'Browser and terminal share the same ASN and country over IPv4 vs. IPv6.'
      : 'Anthropic domains are in the same country but hit distinct exit IPs.';
  } else if (diag?.routingConsistent === true || cliMatched) {
    routingCurrent = cliMatched
      ? 'Domains & Terminal CLI aligned'
      : '4 Anthropic domains aligned';
    routingDetail =
      'Observed Anthropic domains and checked paths share the same exit IP and region.';
  }

  items.push({
    key: 'routing_parity',
    title: 'Domain & CLI Routing Parity',
    layerTag: 'Network Heuristic',
    status: routingStatus,
    statusLabel: CHECK_STATUS_LABEL_EN[routingStatus],
    currentValue: maskIpsInText(routingCurrent, maskIp),
    recommendedLabel: 'Baseline',
    recommendedValue: 'Same exit IP and region across Web App, API, and Claude Code CLI',
    detail: maskIpsInText(routingDetail, maskIp),
  });

  // 4. DNS Resolver Location
  const rawDns = rawByKey.get('dns_leak');
  const dnsStatus = rawDns?.status ?? 'unknown';
  let dnsCurrent = 'DNS probe pending or unavailable';
  let dnsDetail = 'Waiting for recursive DNS resolver location check.';
  if (dns && dns.status !== 'idle' && dns.status !== 'running' && dns.status !== 'unknown' && dns.status !== 'error') {
    const resolverLabels = Array.from(
      new Set(
        dns.resolvers.map((r) => {
          const provider = translateDnsProviderEn(r);
          const cc = r.country ? ` (${r.country})` : '';
          return `${provider}${cc}`;
        }),
      ),
    );
    const labelStr = resolverLabels.slice(0, 2).join(', ') || 'Detected resolvers';
    if (dnsStatus === 'fail') {
      dnsCurrent = `Restricted-region DNS (${labelStr})`;
      dnsDetail = `All tested probe domains resolved via ${labelStr}, diverging sharply from your overseas exit region.`;
    } else if (dns.cnLeakScope === 'mixed_split') {
      dnsCurrent = `Mixed DNS (${labelStr})`;
      dnsDetail = `Probe domains resolved through both overseas and restricted-region resolvers (${labelStr}), common under domain-based split routing.`;
    } else if (dnsStatus === 'warn') {
      dnsCurrent = `Cross-region DNS (${labelStr})`;
      dnsDetail = `DNS resolvers (${labelStr}) sit in a different region from your exit IP.`;
    } else {
      dnsCurrent = `No leak (${labelStr})`;
      dnsDetail = `Recursive DNS (${labelStr}) aligns with your exit region or uses compliant public anycast resolution.`;
    }
  }

  items.push({
    key: 'dns_leak',
    title: 'DNS Resolver Location',
    layerTag: 'Network Heuristic',
    status: dnsStatus,
    statusLabel: CHECK_STATUS_LABEL_EN[dnsStatus],
    currentValue: maskIpsInText(dnsCurrent, maskIp),
    recommendedLabel: 'Baseline',
    recommendedValue: 'Same-region recursive DNS or standard public anycast DoH',
    detail: maskIpsInText(dnsDetail, maskIp),
  });

  // 5. WebRTC STUN Leak
  const rawWebrtc = rawByKey.get('webrtc_leak');
  const webrtcStatus = rawWebrtc?.status ?? 'unknown';
  let webrtcCurrent = 'WebRTC STUN probe pending';
  let webrtcDetail = 'Waiting for ICE candidate results from global and domestic STUN servers.';

  if (webrtc && webrtc.status !== 'idle' && webrtc.status !== 'running') {
    if (webrtc.status === 'unknown' || webrtc.status === 'error') {
      const reason = resolveWebRtcUnknownEn(webrtc);
      const map: Record<WebRtcUnknownReason, [string, string]> = {
        webrtc_disabled: [
          'WebRTC disabled in browser',
          'RTCPeerConnection is disabled or unavailable; 0 points deducted.',
        ],
        mdns_only: [
          'mDNS (.local) candidates only',
          'STUN servers returned anonymized mDNS candidates only; 0 points deducted.',
        ],
        private_only: [
          'LAN / private candidates only',
          'Only private LAN addresses were observed; 0 points deducted.',
        ],
        all_timeout: [
          'STUN requests timed out',
          'STUN UDP probes timed out across tested servers; 0 points deducted.',
        ],
        error: [
          'WebRTC probe error',
          'Browser WebRTC probe failed to complete; 0 points deducted.',
        ],
      };
      const pair = reason
        ? map[reason]
        : ['No public STUN IP returned', 'No public reflexive IP observed; 0 points deducted.'];
      webrtcCurrent = pair[0];
      webrtcDetail = pair[1];
    } else if (webrtc.status === 'critical') {
      const leaked = webrtc.leakedIps[0]
        ? formatDisplayIp(webrtc.leakedIps[0], maskIp)
        : 'extra public IP';
      webrtcCurrent = `Foreign STUN exposed ${leaked}`;
      webrtcDetail =
        'Global STUN servers (Google/Cloudflare) observed a public IP different from your primary HTTP exit.';
    } else if (webrtc.status === 'notice') {
      const noticeReason = resolveWebRtcNoticeEn(webrtc);
      if (noticeReason === 'domestic_stun_with_global_match') {
        webrtcCurrent = 'Domestic STUN split (0 pts deducted)';
        webrtcDetail =
          'Global STUN servers matched your primary exit IP; only domestic STUN servers observed a local ISP address (standard split-tunnel behavior, 0 penalty).';
      } else if (noticeReason === 'domestic_stun_no_global_response') {
        webrtcCurrent = 'Domestic STUN observed; global STUN silent (0 pts)';
        webrtcDetail =
          'Domestic STUN returned a local ISP IP while global STUN did not respond; informational notice with 0 penalty.';
      } else if (noticeReason === 'protocol_family_mismatch') {
        webrtcCurrent = 'IPv4/IPv6 family mismatch (0 pts)';
        webrtcDetail =
          'HTTP exit and STUN reflexive candidate used different IP families; 0 penalty.';
      } else {
        webrtcCurrent = 'Informational WebRTC notice (0 pts)';
        webrtcDetail = 'Informational WebRTC observation; 0 points deducted.';
      }
    } else {
      webrtcCurrent = webrtc.hasMdnsOnly
        ? 'Protected via mDNS (.local)'
        : 'No foreign WebRTC leak';
      webrtcDetail =
        'Global STUN checks matched your primary exit or remained masked by browser mDNS.';
    }
  }

  items.push({
    key: 'webrtc_leak',
    title: 'WebRTC STUN Exposure',
    layerTag: 'Network Heuristic',
    status: webrtcStatus,
    statusLabel: CHECK_STATUS_LABEL_EN[webrtcStatus],
    currentValue: maskIpsInText(webrtcCurrent, maskIp),
    recommendedLabel: 'Baseline',
    recommendedValue: 'No non-primary public IP exposed to global STUN servers',
    detail: maskIpsInText(webrtcDetail, maskIp),
  });

  // 6. IPv6 Dual-Stack
  const rawIpv6 = rawByKey.get('ipv6_stack');
  const ipv6Status = rawIpv6?.status ?? 'unknown';
  let ipv6Current = 'Dual-stack probe pending';
  let ipv6Detail = 'Waiting for IPv4 vs. IPv6 egress check.';
  if (egress) {
    if (!egress.hasIpv6) {
      ipv6Current = 'IPv4-only (no active IPv6)';
      ipv6Detail =
        'No active IPv6 egress observed, preventing IPv4/IPv6 country divergence.';
    } else if (ipv6Status === 'notice') {
      ipv6Current = 'Domestic-only IPv6 (0 pts deducted)';
      ipv6Detail =
        'International probes and Anthropic endpoints used IPv4; IPv6 appeared only on domestic direct probes (0 penalty).';
    } else if (ipv6Status === 'fail') {
      const intlV6 = egress.endpoints.find(
        (ep) => ep.category !== 'china' && ep.ip?.includes(':'),
      );
      const v6Label = intlV6?.country
        ? formatCountryPair(intlV6.country)
        : 'Cross-region IPv6';
      ipv6Current = `Cross-country IPv6 (${v6Label})`;
      ipv6Detail =
        'International IPv6 egress resolves to a different country than your primary IPv4 exit.';
    } else {
      ipv6Current = 'Active international IPv4 + IPv6 dual-stack';
      ipv6Detail =
        'Both IPv4 and IPv6 international egress are active; keep both stacks in the same region and reputation tier.';
    }
  }

  items.push({
    key: 'ipv6_stack',
    title: 'IPv6 Dual-Stack',
    layerTag: 'Network Heuristic',
    status: ipv6Status,
    statusLabel: CHECK_STATUS_LABEL_EN[ipv6Status],
    currentValue: ipv6Current,
    recommendedLabel: 'Baseline',
    recommendedValue: 'IPv4-only or dual-stack aligned in the same country',
    detail: ipv6Detail,
  });

  // 7. Timezone & Locale Alignment (Neutral, Capped <= 5 pts, Zero Evasion Advice)
  const rawLocale = rawByKey.get('locale_timezone');
  const localeStatus = rawLocale?.status ?? 'unknown';
  const tzAlign = timezoneAlignment ?? environment?.timezoneAlignment ?? null;
  const langAlign = languageAlignment ?? environment?.languageAlignment ?? null;
  const browserTz = tzAlign?.browserTimezone ?? 'Unavailable';
  const browserLang = langAlign?.primaryLanguage ?? 'Unavailable';
  const exitTz = tzAlign?.exitTimezone ?? report?.geo.primary.timezone ?? null;
  const showMainlandTzNote =
    verdict?.apiProbeStatus !== 'restricted' &&
    verdict?.apiProbeStatus !== 'blocked' &&
    tzAlign?.isChinaMainlandTimezone === true;

  let localeCurrent = `${browserTz} · ${browserLang}`;
  let localeDetail = 'Waiting for browser timezone and language preferences.';
  const wClaude = AI_RISK_PLATFORM_WEIGHTS.claude;

  const regionIsUnsupportedOrCn =
    !exitCountry ||
    exitCountry === 'CN' ||
    regionStatus === 'fail' ||
    regionStatus === 'unknown';

  if (localeStatus === 'unknown') {
    localeCurrent = 'Browser timezone/locale unavailable';
  } else if (localeStatus === 'notice' && regionIsUnsupportedOrCn) {
    localeCurrent = `${browserTz} · ${browserLang} (0 pts · unsupported/CN exit)`;
    localeDetail =
      'Timezone and language offsets incur no additional deduction when the exit itself is outside supported regions.';
  } else {
    const mainlandTag = showMainlandTzNote ? ' (Mainland TZ: 0 extra penalty)' : '';
    const offsetNote =
      tzAlign?.status === 'aligned'
        ? 'Aligned with exit timezone.'
        : tzAlign?.status === 'offset-match'
          ? 'Different IANA zone name, within ±1h UTC offset.'
          : tzAlign?.status === 'mismatch'
            ? `Browser timezone differs >1h UTC from exit timezone (${Math.abs(wClaude.timezoneMismatch.delta)} pts).`
            : 'Exit timezone unknown.';
    const langNote =
      langAlign?.status === 'mismatch'
        ? ` Primary language differs from local region default (${Math.abs(wClaude.languageMismatch.delta)} pts).`
        : '';
    const capNote = ` Combined timezone & language impact is strictly capped at <= ${wClaude.maxLocaleAlignmentPenalty} pts; multilingual setups are normal and never trigger high-risk flags.`;
    const mainlandExtra = showMainlandTzNote
      ? ` Mainland China timezones carry 0 penalty by themselves; see the FAQ below regarding unverified CLI timezone reports.`
      : '';

    localeCurrent = `${browserTz}${mainlandTag} · ${browserLang}`;
    localeDetail = `${offsetNote}${langNote}${capNote}${mainlandExtra}`;
  }

  items.push({
    key: 'locale_timezone',
    title: 'Timezone & Browser Locale',
    layerTag: 'Network Heuristic',
    status: localeStatus,
    statusLabel: CHECK_STATUS_LABEL_EN[localeStatus],
    currentValue: localeCurrent,
    recommendedLabel: 'Comparison Baseline',
    recommendedValue: exitTz
      ? `Exit zone ${exitTz} (reference only — no need to alter your daily locale)`
      : 'Exit timezone unknown (reference only)',
    detail: localeDetail,
    faqAnchor: showMainlandTzNote
      ? {
          id: 'faq-claude-code-timezone',
          label: 'Read FAQ: Unverified Claude Code timezone report',
        }
      : null,
  });

  // 8. Browser Runtime Integrity
  const rawBrowser = rawByKey.get('browser_integrity');
  const browserStatus = rawBrowser?.status ?? 'unknown';
  let browserCurrent = 'Browser signal probe pending';
  let browserDetail =
    'Waiting for runtime consistency checks (clock offset, automation flags, OS/UA alignment).';

  if (browserSignals || environment) {
    const issues: string[] = [];
    const clockBad = Boolean(
      environment?.items.some(
        (i) => i.id === 'utc_offset' && i.status === 'severe',
      ),
    );
    if (clockBad) issues.push('Date/Intl clock contradiction');
    if (
      browserSignals &&
      (browserSignals.webdriver || browserSignals.headlessHints.length > 0)
    ) {
      const hints = [
        browserSignals.webdriver ? 'navigator.webdriver=true' : null,
        ...browserSignals.headlessHints,
      ]
        .filter(Boolean)
        .join(', ');
      issues.push(`Automation flags (${hints})`);
    }
    if (browserSignals?.platformConsistency === 'mismatch') {
      issues.push('UA / navigator.platform mismatch');
    }
    if (browserSignals?.geolocationPermission === 'granted') {
      issues.push('Geolocation permission granted');
    }

    const noiseTags = [
      browserSignals?.canvasConsistent === false
        ? 'Canvas fingerprint noise (0 pts)'
        : null,
      browserSignals?.audioConsistent === false
        ? 'Audio fingerprint noise (0 pts)'
        : null,
    ].filter((x): x is string => Boolean(x));

    if (issues.length > 0) {
      browserCurrent = issues.join(' · ');
      browserDetail = `Detected runtime anomalies: ${issues.join('; ')}.`;
    } else if (noiseTags.length > 0) {
      browserCurrent = noiseTags.join(' · ');
      browserDetail = `No runtime contradictions detected; privacy-extension rendering randomization observed (${noiseTags.join(', ')}), which carries 0 penalty.`;
    } else if (browserSignals) {
      browserCurrent = `${browserSignals.osLabel} · ${browserSignals.browserLabel} · Consistent`;
      browserDetail =
        'Browser clock offsets, platform descriptors, and automation checks are consistent.';
    } else {
      browserCurrent = 'Consistent runtime signals';
      browserDetail = 'No clock contradictions detected.';
    }
  }

  items.push({
    key: 'browser_integrity',
    title: 'Browser Runtime Integrity',
    layerTag: 'Browser Signal',
    status: browserStatus,
    statusLabel: CHECK_STATUS_LABEL_EN[browserStatus],
    currentValue: browserCurrent,
    recommendedLabel: 'Baseline',
    recommendedValue:
      'No clock contradiction, no automation/webdriver flags, no granted geolocation',
    detail: browserDetail,
  });

  // 9. 7-Day Exit IP Stability
  const rawStability = rawByKey.get('ip_stability');
  const stabilityStatus = rawStability?.status ?? 'unknown';
  let stabilityCurrent = 'No 7-day history yet';
  let stabilityDetail =
    'Stored locally in your browser (localStorage) only; future scans track 7-day exit stability.';

  if (platformStability && platformStability.records.length > 0) {
    const ipCount = platformStability.uniqueIps7d;
    const ccCount = platformStability.uniqueCountries7d || 1;
    if (platformStability.hoppingRisk === 'high') {
      stabilityCurrent = `Frequent switching (${ipCount} IPs · ${ccCount} countries)`;
      stabilityDetail = `Observed ${ipCount} distinct exit IPs across ${ccCount} countries over 7 days. Rapid cross-region or datacenter switching elevates risk triggers.`;
    } else if (platformStability.hoppingRisk === 'moderate') {
      stabilityCurrent = `Moderate changes (${ipCount} IPs · ${ccCount} region${ccCount > 1 ? 's' : ''})`;
      stabilityDetail = `Observed ${ipCount} exit IPs over 7 days; aim to keep a single consistent exit IP for long-lived sessions.`;
    } else {
      stabilityCurrent = `Steady (${ipCount} IP${ipCount > 1 ? 's' : ''} · ${ccCount} region)`;
      stabilityDetail = `Observed ${ipCount} exit IP${ipCount > 1 ? 's' : ''} in 1 region over 7 days. Same-region residential rotation carries 0 penalty.`;
    }
  }

  items.push({
    key: 'ip_stability',
    title: '7-Day Exit Stability',
    layerTag: 'Local History',
    status: stabilityStatus,
    statusLabel: CHECK_STATUS_LABEL_EN[stabilityStatus],
    currentValue: stabilityCurrent,
    recommendedLabel: 'Baseline',
    recommendedValue: 'Consistent exit IP and region across sessions',
    detail: stabilityDetail,
  });

  return items;
}

/* ============================================================================
 * Score Deduction Ledger (100% Rule-ID Mapped, Zero Chinese)
 * ========================================================================== */

export interface EnClaudeDeduction {
  id: string;
  delta: number | null;
  hardCap?: number;
  policyLayer: PolicyLayerKind;
  title: string;
  tone: 'bad' | 'warn' | 'neutral';
  tag: 'Action Needed' | 'Review' | 'Reference';
  action: string | null;
  observed: string;
  whenToCare: string | null;
  howToVerify: string | null;
  diagnosticStep: string;
  guide?: ActionGuide | null;
}

function translateFactorEn(
  factor: AiRiskFactor,
  ctx: EnClaudeAssessmentContext,
): EnClaudeDeduction {
  const { report, verdict, platformStability, timezoneAlignment, languageAlignment, maskIp } =
    ctx;
  const exitCountry = formatCountryPair(
    verdict?.seenCountry ?? report?.geo.primary.countryCode,
  );
  const provider =
    safeEnString(report?.flags.cloudProvider) ||
    safeEnString(report?.asn.org) ||
    'Hosting provider';
  const tone: EnClaudeDeduction['tone'] =
    factor.severity === 'critical' || factor.severity === 'high'
      ? 'bad'
      : factor.severity === 'medium'
        ? 'warn'
        : 'neutral';
  const tag: EnClaudeDeduction['tag'] =
    tone === 'bad' ? 'Action Needed' : tone === 'warn' ? 'Review' : 'Reference';

  const makeRow = (
    policyLayer: PolicyLayerKind,
    title: string,
    observed: string,
    diagnosticStep: string,
    whenToCare: string,
    howToVerify: string,
    guide?: ActionGuide | null,
  ): EnClaudeDeduction => {
    const cleanAction = maskIpsInText(diagnosticStep, maskIp);
    return {
      id: factor.id,
      delta: factor.impact,
      hardCap: factor.hardCap,
      policyLayer,
      title: maskIpsInText(title, maskIp),
      tone,
      tag,
      action: cleanAction,
      observed: maskIpsInText(observed, maskIp),
      whenToCare: maskIpsInText(whenToCare, maskIp),
      howToVerify: maskIpsInText(howToVerify, maskIp),
      diagnosticStep: cleanAction,
      guide: guide ?? null,
    };
  };

  switch (factor.id) {
    case 'region_unsupported': {
      const listedRestricted = isClaudeListedRestrictedCountry(exitCountry);
      return makeRow(
        'Official Policy',
        listedRestricted
          ? `Exit in restricted region list (${exitCountry})`
          : 'API returned a regional restriction (reference region not listed as restricted or unknown)',
        listedRestricted
          ? `Exit country (${exitCountry}) is in Anthropic's restricted region list (snapshot ${AI_REGION_SNAPSHOT_DATE}).`
          : 'The live API probe returned a regional restriction even though the reference region is not listed as restricted or is unknown.',
        'Verify your effective egress country against Anthropic Supported Regions and click Re-test.',
        listedRestricted
          ? 'Requests from restricted regions are typically rejected at the edge; resolve this first.'
          : 'A live regional restriction response can block Claude web, app, or API sessions; verify your active egress path.',
        'After switching to a supported egress region, click Re-test and confirm Region Policy passes.',
      );
    }
    case 'api_blocked_unknown':
      return makeRow(
        'Network Heuristic',
        `api.anthropic.com returned HTTP ${verdict?.apiHttpStatus ?? 403}`,
        'Country is not on the unsupported list, yet the API probe received HTTP 403. Depending on the response body, this may indicate an edge/policy or request-level denial rather than an automatic ASN ban.',
        'Run the read-only api.anthropic.com direct check in 3-Path Sync to inspect the exact response and trace.',
        'Whenever API calls or Claude Code fail with 403 even though the exit country is supported.',
        'Run the read-only trace and API check in your terminal and verify whether HTTP 401 (auth layer reached) returns.',
      );
    case 'tor_exit':
      return makeRow(
        'Network Heuristic',
        'Exit IP matches Tor exit node list',
        'Public Tor exit nodes face strict automated blocking across mainstream AI platforms.',
        'Switch away from shared Tor exit nodes and re-test.',
        'When facing immediate 403 blocks or infinite edge challenge loops on sign-in or chat.',
        'Change your network exit and confirm IP Reputation no longer flags Tor Exit.',
      );
    case 'spamhaus_drop':
      return makeRow(
        'Network Heuristic',
        report?.flags.inSpamhausDrop
          ? 'Exit prefix listed in Spamhaus DROP'
          : 'Origin ASN listed in Spamhaus ASN-DROP',
        'Hijacked or high-severity malicious IP space triggers edge firewall rejections.',
        'Use a clean network range not listed in Spamhaus DROP.',
        'High risk of 403 rejections or repeated challenges during login, signup, or high-frequency API calls.',
        'Switch to a different network range and re-scan to confirm zero blacklist hits.',
      );
    case 'blacklist_active':
      if (isExternalAbuseOnly(report)) {
        return makeRow(
          'Network Heuristic',
          'External abuse intelligence flag (no public blocklist hit)',
          'An external threat-intelligence source flagged abuse risk on this IP, while queried real-time DNSBL and offline blocklists show zero hits.',
          'Monitor real sign-in and chat friction; switch to a clean dedicated exit if verification challenges recur.',
          'When login, registration, or sustained sessions trigger repeated human verification despite zero public blocklist listings.',
          'Test an alternate exit IP and confirm the external abuse flag clears.',
        );
      }
      return makeRow(
        'Network Heuristic',
        `Active public blacklist hit (${report ? formatBlacklistSummaryEn(report) : 'abuse list'})`,
        'Multiple high-confidence abuse or real-time DNSBL sources flag recent malicious activity on this IP.',
        'Verify whether this IP is heavily shared; consider switching to a non-listed exit.',
        'During login, registration, or sustained sessions when 403 or repeated human verification appears.',
        'Test an alternate exit IP and confirm DNSBL and abuse-feed checks return clean.',
      );
    case 'blacklist_low':
      return makeRow(
        'Network Heuristic',
        `Low-confidence blacklist hit (IPsum ${report?.flags.ipsumHits ?? 1} source${(report?.flags.ipsumHits ?? 1) > 1 ? 's' : ''})`,
        'This IP appears on a small number of public abuse feeds, modestly raising verification frequency.',
        'Monitor for repeated CAPTCHAs and switch to a clean dedicated IP if needed.',
        'If occasional human verification prompts or secondary login confirmations keep recurring.',
        'Re-test on IPQC and confirm IPsum and DNSBL listings drop to zero on your chosen exit.',
      );
    case 'vpn_or_bot_proxy': {
      const vpnLabel = safeEnString(report?.flags.vpnProvider);
      return makeRow(
        'Network Heuristic',
        report?.flags.isWarp
          ? 'Cloudflare WARP shared tunnel exit'
          : report?.flags.isVpn
            ? vpnLabel
              ? `Commercial VPN exit (${vpnLabel})`
              : 'Commercial VPN shared exit'
            : report?.flags.isResidentialProxy
              ? 'Commercial residential proxy pool'
              : 'Open proxy or automation relay exit',
        'High-concurrency shared anonymizer subnets trigger stricter edge verification and challenges.',
        'Prefer low-contention, dedicated ISP/residential egress for sensitive workflows.',
        'When encountering frequent Cloudflare Turnstile loops, login checks, or automated edge throttling.',
        'Switch to a clean dedicated exit and verify anonymizer feeds show no hits.',
      );
    }
    case 'dirty_vps':
      return makeRow(
        'Network Heuristic',
        `High-turnover public VPS hosting (${provider})`,
        `${provider} is a widely shared VPS hosting range. Without blacklist hits it remains generally usable, though it attracts more verification challenges than residential ISPs.`,
        'Keep the exit IP fixed across sessions rather than rotating VPS nodes.',
        'Relevant for long-lived accounts or if repeated CAPTCHA challenges appear.',
        'Watch the 7-day stability log below to confirm your exit IP stays steady, or compare against a residential ISP exit.',
      );
    case 'datacenter_clean': {
      const isSublease =
        report?.subleaseInfo?.status === 'subleased_hosting' ||
        (report?.flags.isSubleased &&
          report?.subleaseInfo?.status !== 'subleased_org') ||
        factor.hardCap === 75;
      return makeRow(
        'Network Heuristic',
        isSublease
          ? `Subleased ISP subnet to hosting (${provider})`
          : `Cloud / datacenter ASN (${provider})`,
        isSublease
          ? `ASN belongs to an ISP, but RDAP/PTR/multi-source evidence shows this prefix is subleased to hosting (${provider}), capped at <= ${factor.hardCap ?? 75}.`
          : `Non-residential cloud or datacenter hosting range (cap <= ${factor.hardCap ?? 82}). Datacenter classification is separate from blocklist results.`,
        'Maintain one stable exit IP or evaluate a verified residential ISP connection if challenges persist.',
        'Matters when facing repeated CAPTCHA prompts or maintaining primary long-term accounts.',
        'Check 7-day exit stability below for zero rotation, or re-test on a verified residential ISP connection.',
      );
    }
    case 'backbone_transit':
      return makeRow(
        'Network Heuristic',
        `Tier-1 / backbone transit ASN (${provider})`,
        'IPQC scores backbone transit separately from hosting. This network type alone does not establish abuse or residential access.',
        'Check the other factors for specific issues affecting this connection.',
        'Matters when encountering frequent CAPTCHA verification or using high-priority accounts.',
        'Verify 7-day stability remains steady or re-test using a verified residential broadband exit.',
      );
    case 'apple_private_relay':
      return makeRow(
        'Network Heuristic',
        'Apple iCloud Private Relay exit',
        'Compliant privacy relay with good reputation, though shared across many users.',
        'Occasional verification challenges are normal on shared relay exits.',
        'Only worth noting if shared relay exits trigger extra Turnstile prompts.',
        'Re-test with Private Relay off or keep sessions consistent.',
      );
    case 'mobile_cgnat':
      return makeRow(
        'Network Heuristic',
        'Mobile carrier CGNAT exit',
        'Carrier-grade NAT mobile IP with strong baseline trust and minimal shared-pool deduction.',
        'No action required unless frequent challenges occur.',
        'Informational only — mobile carrier exits naturally share IPv4 CGNAT pools.',
        'No change required unless repeated challenges persist.',
      );
    case 'neighbor_high':
      return makeRow(
        'Network Heuristic',
        `Heavy /24 neighbor pollution (${report?.neighbor.flaggedCount ?? 'many'} flagged IPs)`,
        'High density of blacklisted neighbors in the same /24 subnet increases subnet-level rate limiting risk.',
        'Evaluate switching to an exit subnet with cleaner /24 neighbors.',
        'When your single IP is unlisted yet you still encounter frequent CAPTCHA loops or rate limits.',
        'Switch to another subnet and confirm /24 neighbor flagged count drops on re-test.',
      );
    case 'neighbor_medium':
      return makeRow(
        'Network Heuristic',
        `Elevated /24 neighbor pollution (${report?.neighbor.flaggedCount ?? 'several'} flagged IPs)`,
        'Multiple neighbors in this /24 block appear on public abuse lists.',
        'Monitor subnet reputation on IPQC home if challenges increase.',
        'Relevant if verification prompts increase despite a clean single-IP check.',
        'Check the /24 Neighbors evidence card after switching subnets.',
      );
    case 'asn_pollution_high':
      return makeRow(
        'Network Heuristic',
        `High ASN abuse density (${((report?.flags.abuserScore ?? 0.05) * 100).toFixed(1)}%)`,
        'Elevated share of flagged hosts across the entire origin ASN.',
        'Prefer ASNs with lower aggregate abuse density.',
        'When encountering repeated subnet-level edge challenges across the same provider.',
        'Compare ASN abuse density and Cloudflare Radar human ratio across candidate networks.',
      );
    case 'asn_pollution_elevated':
      return makeRow(
        'Network Heuristic',
        `Mild ASN abuse density (${((report?.flags.abuserScore ?? 0.015) * 100).toFixed(1)}%)`,
        'Minor abuse ratio across the parent autonomous system.',
        'Informational only; monitor if paired with other risk signals.',
        'Only meaningful alongside other flags like /24 neighbor pollution or datacenter caps.',
        'Re-test periodically if verification frequency increases.',
      );
    case 'broadcast_ip':
      return makeRow(
        'Network Heuristic',
        `Cross-region broadcast subnet (${report?.nativeCheck.registeredCountry ?? '?'} → ${report?.nativeCheck.locatedCountry ?? '?'})`,
        'RIR registration country differs from GeoIP country; third-party GeoIP updates may converge slowly.',
        'Confirm all Anthropic domain traces resolve to your expected supported country.',
        'When GeoIP country looks right locally but one service still flags an unexpected country.',
        'Inspect the 4-domain trace table to confirm all endpoints resolve to the intended country.',
      );
    case 'geo_country_discrepancy':
      return makeRow(
        'Network Heuristic',
        'Multi-GeoIP country discrepancy',
        'Independent geolocation databases disagree on the exit IP country.',
        'Verify the country reported directly by claude.ai and api.anthropic.com traces above.',
        'When different geolocation feeds place your exit IP in conflicting countries.',
        'Check the 4 Live Anthropic Domain Probes table for the live Cloudflare trace country.',
      );
    case 'secondary_api_ip_risk':
      return makeRow(
        'Network Heuristic',
        'Secondary Anthropic domain exit carries elevated risk',
        'Another Anthropic subdomain routed through a distinct IP with datacenter, blacklist, or proxy signals.',
        'Align all Anthropic subdomains onto a single clean egress path.',
        'When claude.ai works normally while api.anthropic.com or console.anthropic.com fails.',
        'Check the 4-domain table to confirm all four hosts share the same clean exit IP.',
      );
    case 'split_routing_cross_country':
      return makeRow(
        'Network Heuristic',
        `Cross-country split-routing (${verdict?.diagnostics?.uniqueCountries.join(' / ') ?? 'multiple countries'})`,
        'Anthropic web, API, and console domains resolved in different countries.',
        'Ensure claude.ai, api.anthropic.com, platform.claude.com, and console.anthropic.com exit from the same country.',
        'When experiencing login redirect loops, OAuth refresh errors, or web working while API fails.',
        'Adjust your routing rules, click Re-test, and confirm all 4 domains report the same country.',
      );
    case 'split_routing_same_country':
      return makeRow(
        'Network Heuristic',
        `Same-country multi-IP split (${verdict?.diagnostics?.uniqueIps.length ?? 2} exit IPs)`,
        'Anthropic domains share the same country but exited through different IP addresses.',
        'Align subdomain routing onto one exit IP when possible.',
        'When switching between web auth and API endpoints inside the same session.',
        'Re-test and confirm the 4-domain probe table lists a single shared exit IP.',
      );
    case 'cli_egress_mismatch':
      return makeRow(
        'Network Heuristic',
        'Browser exit IP does not match Terminal CLI exit IP',
        'Browser and terminal CLI traffic exited from different public IPs, which commonly causes browser-works / Claude Code-fails discrepancies.',
        'Inspect shell proxy environment variables (HTTP_PROXY, HTTPS_PROXY, ALL_PROXY, NO_PROXY) so terminal egress matches your intended path.',
        'Whenever running Claude Code CLI or API scripts in a terminal alongside an open browser session.',
        'Run the read-only command in 3-Path Sync again and confirm CLI and browser IPs match.',
        buildEnCliMismatchActionGuide(),
      );
    case 'cli_dual_stack_same_asn':
      return makeRow(
        'Network Heuristic',
        'Browser vs. Terminal CLI split across IPv4/IPv6 (same ASN & country)',
        'Both exits belong to the same ASN and country, using IPv4 on one side and IPv6 on the other.',
        'Optional: align IPv4/IPv6 stack preference between browser and CLI.',
        'Low impact when both stacks belong to the same ASN and supported region.',
        'Run 3-Path Sync again if you align IPv4/IPv6 preferences.',
      );
    case 'dns_leak_unsupported':
      return makeRow(
        'Network Heuristic',
        'All probe domains resolved via a restricted-region DNS resolver',
        'All tested probe domains used resolvers in a restricted region. This does not establish how Claude domains resolved or whether Claude saw your local public IP.',
        'Open browser Secure DNS (DoH): either keep it ON and pick a custom overseas public provider (Cloudflare / Google — not the default ISP provider), or turn it OFF if your OS stack manages DNS.',
        'When HTTP exits in a supported region yet all probe DNS lookups still exit through restricted-region ISP resolvers.',
        'After adjusting Secure DNS (DoH), click Re-test and confirm restricted-region ISP resolvers disappear.',
        buildEnDnsActionGuide('all_cn'),
      );
    case 'dns_leak_mixed':
      return makeRow(
        'Network Heuristic',
        'Mixed DNS resolution (overseas + restricted-region resolvers)',
        'Probe domains resolved through both overseas and restricted-region resolvers. Common under domain-based split routing; carries a mild deduction with no hard cap.',
        'Optional: if you want all probe lookups routed overseas, select a custom public DoH provider in browser settings or turn browser DoH OFF so your OS handles DNS consistently.',
        'Usually safe to leave as-is when split routing is intentional; adjust only if you want uniform overseas DNS.',
        'Click Re-test after updating Secure DNS (DoH) and confirm only overseas/public resolvers appear.',
        buildEnDnsActionGuide('mixed_split'),
      );
    case 'dns_leak_cross_region':
      return makeRow(
        'Network Heuristic',
        'Cross-region recursive DNS resolution',
        'Non-anycast DNS resolver sits in a different country than your HTTP exit.',
        'Switch browser Secure DNS (DoH) to a custom public provider (Cloudflare / Google) or turn it OFF to align with OS DNS.',
        'When DNS resolver country differs noticeably from your primary HTTP exit region.',
        'Update Secure DNS (DoH) or OS DNS settings and click Re-test.',
        buildEnDnsActionGuide('cross_region'),
      );
    case 'webrtc_global_leak':
      return makeRow(
        'Network Heuristic',
        'Global WebRTC STUN exposed a non-primary public IP',
        'Google or Cloudflare STUN returned a reflexive public IP different from your HTTP exit.',
        'Chrome/Edge have no native toggle (install Google’s WebRTC Network Limiter extension and choose option 2); in Firefox set media.peerconnection.ice.default_address_only to true in about:config.',
        'Browser-level privacy exposure: review this if you do not want websites discovering a secondary public IP via WebRTC ICE.',
        'Adjust your browser WebRTC policy, click Re-test, and confirm global STUN no longer exposes an extra IP.',
        buildEnWebRtcActionGuide(),
      );
    case 'ipv6_cross_country':
      return makeRow(
        'Network Heuristic',
        'International IPv6 egress country differs from IPv4',
        'Happy Eyeballs can prefer IPv6 over IPv4, exposing a different country on dual-stack hosts.',
        'Fastest fix: set IPv6 to Link-Local Only (macOS) or uncheck TCP/IPv6 (Windows), or align both stacks to the same country.',
        'When dual-stack connections resolve to a different country over IPv6 than IPv4.',
        'Disable mismatched IPv6 or align routing, then click Re-test to confirm parity.',
        buildEnIpv6ActionGuide(),
      );
    case 'ipv6_active_dual_stack':
      return makeRow(
        'Network Heuristic',
        'Active international IPv4 + IPv6 dual-stack',
        'Both IPv4 and IPv6 international exits are active; subdomains may alternate between stacks.',
        'Verify your IPv6 address has comparable reputation and regional compliance.',
        'Informational notice when both IPv4 and IPv6 international exits are live simultaneously.',
        'Confirm both IPv4 and IPv6 exit in the same supported region.',
      );
    case 'timezone_mismatch':
      return makeRow(
        'Network Heuristic',
        'Browser timezone UTC offset differs (>1h) from exit IP',
        `Detected ${timezoneAlignment?.browserTimezone ?? 'browser timezone'} vs. ${timezoneAlignment?.exitTimezone ?? 'exit timezone'}. Standard ${Math.abs(AI_RISK_PLATFORM_WEIGHTS.claude.timezoneMismatch.delta)}-pt heuristic reference; mainland timezone itself carries 0 extra penalty.`,
        'Informational only — no need to alter your system clock or timezone for normal cross-region work.',
        'Minor informational reference capped inside 5 pts combined with language; safe to leave untouched.',
        'No verification needed unless troubleshooting an unexpected timezone extension.',
      );
    case 'language_mismatch':
      return makeRow(
        'Network Heuristic',
        'Primary browser language differs from exit region default',
        `Detected ${languageAlignment?.primaryLanguage ?? 'browser language'}. Standard ${Math.abs(AI_RISK_PLATFORM_WEIGHTS.claude.languageMismatch.delta)}-pt reference capped inside <= ${AI_RISK_PLATFORM_WEIGHTS.claude.maxLocaleAlignmentPenalty} pts combined with timezone.`,
        'Informational only — multilingual browser preferences are completely normal.',
        'Informational only — multilingual browser setups are normal and never trigger high-risk flags.',
        'No change required.',
      );
    case 'clock_contradiction':
      return makeRow(
        'Browser Signal',
        'Browser internal clock contradiction (Date vs. Intl)',
        'Date.getTimezoneOffset() disagrees with Intl.DateTimeFormat resolved offset, often caused by incomplete timezone extensions.',
        'Disable conflicting timezone extensions so Date and Intl agree.',
        'Investigate immediately whenever present — clock contradiction is a strong anti-bot mismatch signal.',
        'Disable conflicting extensions, reload this page, and verify Browser Runtime Integrity passes.',
        buildEnClockContradictionActionGuide(),
      );
    case 'webdriver_or_headless':
      return makeRow(
        'Browser Signal',
        'Automation or headless browser signal detected',
        'navigator.webdriver or headless runtime properties are exposed, which anti-bot defenses strongly flag.',
        'Use a standard interactive desktop browser session without automation flags.',
        'When accessing Claude from an automated driver or remote-debugging browser profile.',
        'Open this page in a normal interactive browser profile and confirm zero automation flags appear.',
      );
    case 'platform_consistency_mismatch':
      return makeRow(
        'Browser Signal',
        'User-Agent OS conflicts with navigator.platform',
        'Browser User-Agent header claims a different OS than navigator.platform or userAgentData.platform.',
        'Remove conflicting User-Agent overrides so browser descriptors align naturally.',
        'When an extension or custom flag overrides User-Agent without matching platform descriptors.',
        'Disable UA-spoofing extensions, refresh, and confirm OS & Browser consistency passes.',
        buildEnPlatformMismatchActionGuide(),
      );
    case 'geolocation_granted':
      return makeRow(
        'Browser Signal',
        'Geolocation permission pre-granted to site',
        'Browser geolocation permission is set to granted, which can expose GPS/Wi-Fi coordinates conflicting with your exit region.',
        'Reset site location permission to "Ask" or "Block" in browser settings if unintended.',
        'If unintended location permissions expose local coordinates alongside a remote exit IP.',
        'Reset site location permission to Ask/Block in browser settings and re-test.',
        buildEnGeolocationActionGuide(),
      );
    case 'ip_hopping_high':
      return makeRow(
        'Local History',
        `Frequent 7-day exit switching (${platformStability?.uniqueIps7d ?? '?'} IPs · ${platformStability?.uniqueCountries7d ?? '?'} countries)`,
        'Rapidly changing exit countries or datacenter IPs within 7 days increases anomaly risk.',
        'Keep a single fixed exit IP and region across sessions.',
        'When maintaining long-lived sessions or seeing repeated re-authentication and security checks.',
        'Use one steady exit IP over several days; the local 7-day stability counter resets to Steady.',
      );
    case 'ip_hopping_moderate':
      return makeRow(
        'Local History',
        `Moderate 7-day exit changes (${platformStability?.uniqueIps7d ?? '?'} IPs)`,
        'Multiple exit changes observed over the past 7 days.',
        'Prefer one steady exit node over multi-region switching.',
        'Relevant for keeping login sessions stable over time.',
        'Keep one consistent exit node across sessions and review the 7-day history panel.',
      );
    default:
      return makeRow(
        'Network Heuristic',
        'Environment risk signal observed',
        'A network-layer heuristic deduction applied.',
        'Review the 9-dimension checklist above.',
        'Check if paired with repeated verification challenges.',
        'Re-test after adjusting the flagged dimension.',
      );
  }
}

export function buildEnClaudeDeductions(
  ctx: EnClaudeAssessmentContext,
): {
  deductions: EnClaudeDeduction[];
  equationText: string;
  hardCapText: string | null;
} {
  const negatives = ctx.assessment.factors
    .filter((f) => f.impact < 0)
    .sort((a, b) => a.impact - b.impact);
  const deductions = negatives.map((f) => translateFactorEn(f, ctx));

  const totalDeducted = Math.round(
    -ctx.assessment.factors.reduce((acc, f) => acc + f.impact, 0),
  );
  const raw = Math.max(0, Math.min(100, 100 - totalDeducted));
  const cap = ctx.assessment.hardCapApplied;
  const capBinds = Boolean(cap && raw > cap.cap);

  let hardCapText: string | null = null;
  if (cap) {
    const cappingFactor = negatives.find((f) => f.hardCap === cap.cap);
    const reasonEn = cappingFactor
      ? translateFactorEn(cappingFactor, ctx).title
      : 'Hard policy/risk cap applied';
    hardCapText = `Capped at <= ${cap.cap} (${reasonEn})`;
  }

  const equationText =
    totalDeducted > 0
      ? capBinds && cap
        ? `100 - ${totalDeducted} = ${raw} → capped at ${ctx.assessment.score}`
        : `100 - ${totalDeducted} = ${ctx.assessment.score}`
      : capBinds && cap
        ? `100 → capped at ${ctx.assessment.score}`
        : '100 - 0 = 100 (No deductions)';

  return { deductions, equationText, hardCapText };
}

/* ============================================================================
 * English Exit Drift Badge & Terminal Exit Row Helpers
 * ========================================================================== */

function shortIpTypeEn(ipType: string | null | undefined): string {
  switch (ipType) {
    case 'residential':
      return 'Residential';
    case 'mobile':
      return 'Mobile';
    case 'isp_unverified':
      return 'ISP';
    case 'datacenter':
      return 'Datacenter';
    case 'business':
      return 'Business';
    case 'education':
      return 'Education';
    default:
      return 'Other';
  }
}

function formatRelativeAgoEn(
  seenAt: number,
  now: number,
): { label: string; bucket: AiExitAgoBucket } {
  const diffMs = Math.max(0, now - seenAt);
  const mins = Math.floor(diffMs / 60_000);
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(diffMs / 86_400_000);

  let label: string;
  if (mins < 1) label = 'just now';
  else if (mins < 60) label = `${mins}m ago`;
  else if (hours < 24) label = `${hours}h ago`;
  else label = `${days}d ago`;

  const bucket: AiExitAgoBucket =
    hours < 1 ? '<1h' : hours < 24 ? '1-24h' : days <= 7 ? '1-7d' : '7d+';
  return { label, bucket };
}

function formatShortTimestampEn(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Pure English version of `buildExitDrift` for comparing current exit vs. previous 7-day record.
 */
export function buildEnExitDrift(
  prev: PlatformPrevExit | null | undefined,
  current: {
    ip: string | null | undefined;
    countryCode: string | null | undefined;
    ipType: string | null | undefined;
  },
  stability: AiEnvCheckItem | undefined,
  uniqueIps7d: number,
  now: number = Date.now(),
): AiExitDrift | null {
  if (!prev || !prev.ip || !current.ip) return null;

  const { label: ago, bucket: agoBucket } = formatRelativeAgoEn(prev.seenAt, now);
  const prevIpNorm = prev.ip.trim().toLowerCase();
  const currIpNorm = current.ip.trim().toLowerCase();
  const prevCc = prev.countryCode?.trim().toUpperCase() || null;
  const currCc = current.countryCode?.trim().toUpperCase() || null;
  const prevType = shortIpTypeEn(prev.ipType);
  const currType = shortIpTypeEn(current.ipType);

  let kind: AiExitDriftKind;
  if (prevIpNorm === currIpNorm) {
    kind = 'same';
  } else if (prevCc && currCc && prevCc !== currCc) {
    kind = 'country';
  } else if (prev.ipType && current.ipType && prevType !== currType) {
    kind = 'type';
  } else {
    kind = 'ip_only';
  }

  const soft = stability?.status === 'warn' || stability?.status === 'fail';
  const countPrefix = uniqueIps7d > 1 ? `${uniqueIps7d} exits in 7d` : 'Exit changed in 7d';

  const prevCountryEn = prevCc ? countryCodeToEnName(prevCc) : safeEnString(prev.countryName, 'Unknown');
  const currCountryEn = currCc ? countryCodeToEnName(currCc) : 'Unknown';
  const prevTimeStr = formatShortTimestampEn(prev.seenAt);
  const title = `Previous${prevTimeStr ? ` (${prevTimeStr})` : ''}: ${prevCountryEn} · ${prevType}  Current: ${currCountryEn} · ${currType}`;

  let text: string;
  let ariaLabel: string;

  if (soft) {
    if (kind === 'same') {
      text = `${countPrefix} · Same as ${ago} ↓`;
      ariaLabel = `${uniqueIps7d || 'Multiple'} exit IPs seen over 7 days; current matches ${ago}. View 7-day history`;
    } else if (kind === 'country') {
      text = `${countPrefix} · ${prevCc} → ${currCc} (${ago}) ↓`;
      ariaLabel = `${uniqueIps7d || 'Multiple'} exits over 7 days; country changed from ${prevCountryEn} (${ago}) to ${currCountryEn}. View 7-day history`;
    } else if (kind === 'type') {
      text = `${countPrefix} · ${prevType} → ${currType} (${ago}) ↓`;
      ariaLabel = `${uniqueIps7d || 'Multiple'} exits over 7 days; network type changed from ${prevType} to ${currType}. View 7-day history`;
    } else {
      text = `${countPrefix} · IP changed (${ago}) ↓`;
      ariaLabel = `${uniqueIps7d || 'Multiple'} exits over 7 days; exit IP changed within the same region. View 7-day history`;
    }
  } else if (kind === 'same') {
    text = ago === 'just now' ? 'Same as just now' : `Same as ${ago}`;
    ariaLabel = `Exit matches check from ${ago}`;
  } else if (kind === 'country') {
    text = `${prevCc} → ${currCc} vs. ${ago} ↓`;
    ariaLabel = `Exit country changed from ${prevCountryEn} (${ago}) to ${currCountryEn}. View 7-day history`;
  } else if (kind === 'type') {
    text = `${prevType} → ${currType} vs. ${ago} ↓`;
    ariaLabel = `Exit type changed from ${prevType} (${ago}) to ${currType}. View 7-day history`;
  } else {
    text = `New IP · same region (${ago}) ↓`;
    ariaLabel = `Exit IP changed since ${ago} within ${currCountryEn}. View 7-day history`;
  }

  return {
    kind,
    soft,
    text,
    ariaLabel,
    title,
    agoBucket,
    interactive: soft || kind !== 'same',
  };
}

export function buildEnTerminalExitRow(
  cliLinkage: CliLinkageFeedback | null | undefined,
  maskIp: boolean,
): EnClaudeExitRoute {
  if (!cliLinkage) {
    return {
      key: 'terminal',
      label: 'Terminal CLI',
      ip: null,
      display: null,
      note: 'Not checked',
      tone: 'pending',
      terminal: { state: 'unchecked' },
    };
  }

  const cliIp = cliLinkage.cliIp ?? null;
  const rel =
    cliLinkage.egressRelation ??
    (cliLinkage.status === 'matched'
      ? 'exact'
      : cliLinkage.status === 'mismatch'
        ? 'different'
        : 'unknown');

  if (rel === 'exact' && cliIp) {
    return {
      key: 'terminal',
      label: 'Terminal CLI',
      ip: cliIp,
      display: formatDisplayIp(cliIp, maskIp),
      note: 'Matches browser',
      tone: 'ok',
      terminal: { state: 'exact' },
    };
  }
  if (rel === 'dual_stack_same_asn' && cliIp) {
    return {
      key: 'terminal',
      label: 'Terminal CLI',
      ip: cliIp,
      display: formatDisplayIp(cliIp, maskIp),
      note: 'Same ASN (v4/v6)',
      tone: 'normal',
      terminal: { state: 'dual_stack' },
    };
  }
  if (rel === 'different' && cliIp) {
    return {
      key: 'terminal',
      label: 'Terminal CLI',
      ip: cliIp,
      display: formatDisplayIp(cliIp, maskIp),
      note: 'Differs from browser',
      tone: 'warn',
      terminal: { state: 'different' },
    };
  }
  return {
    key: 'terminal',
    label: 'Terminal CLI',
    ip: cliIp,
    display: cliIp ? formatDisplayIp(cliIp, maskIp) : 'Reported',
    note: 'Partial info',
    tone: 'muted',
    terminal: { state: 'unknown' },
  };
}

/* ============================================================================
 * Complete English Workbench View Model
 * ========================================================================== */

export interface EnClaudeFact {
  key: 'region' | 'reach' | 'network' | 'purity' | 'routing' | 'leak';
  label: string;
  value: string;
  tone: EnTone;
  href?: string;
}

export const EN_CLAUDE_FACT_LABELS: ReadonlyArray<{
  key: EnClaudeFact['key'];
  label: string;
}> = [
  { key: 'region', label: 'Region Policy' },
  { key: 'reach', label: 'API & Web Reach' },
  { key: 'network', label: 'Network Type' },
  { key: 'purity', label: 'IP Purity' },
  { key: 'routing', label: 'Routing Parity' },
  { key: 'leak', label: 'Transport Leaks' },
];

export interface EnClaudeExitRoute {
  key: 'domestic' | 'site' | 'platform' | 'webrtc' | 'ipv6' | 'terminal';
  label: string;
  ip: string | null;
  display: string | null;
  note: string;
  tone: 'normal' | 'bad' | 'pending' | 'ok' | 'warn' | 'muted';
  terminal?: { state: TerminalState };
}

export interface EnClaudeViewModel {
  score: number | null;
  riskIndex: number | null;
  tierIndex: number | null;
  tierMeta: EnClaudeTierMeta | null;
  verdictSummary: string | null;
  mrz: string | null;
  facts: EnClaudeFact[];
  exits: EnClaudeExitRoute[];
  route: { text: string; tone: EnTone } | null;
  domainRows: EnClaudeDomainProbeRow[];
  endpoints: EnClaudeEndpointRow[];
  splitAlert: EnClaudeSplitAlert | null;
  checks: EnClaudeCheckItem[];
  deductions: EnClaudeDeduction[];
  equationText: string | null;
  sum: string | null;
  hardCapText: string | null;
  dualIsp: DualIspStatus;
  isPartial: boolean;
}

export function buildEnClaudeViewModel(
  ctx: EnClaudeAssessmentContext | null,
  verdict: PlatformVerdict | null,
  report: IpReport | null,
  egress: EgressReport | null,
  webrtc: WebRtcReport | null,
  cliLinkage: CliLinkageFeedback | null,
  maskIp: boolean,
  completedAt?: string | null,
): EnClaudeViewModel {
  const domainRows = buildEnClaudeDomainRows(verdict, maskIp);
  const endpoints = buildEnEndpoints(verdict);
  const splitAlert = buildEnClaudeSplitAlert(verdict, maskIp);
  const dualIsp = summarizeDualIspEn(report);

  const leakIds = new Set([
    'webrtc_global_leak',
    'ipv6_cross_country',
    'dns_leak_unsupported',
    'dns_leak_mixed',
    'dns_leak_cross_region',
  ]);
  const leakFactors = (ctx?.assessment.factors ?? []).filter(
    (f) => f.impact < 0 && leakIds.has(f.id),
  );
  const leakShortNames = Array.from(
    new Set(
      leakFactors.map((f) =>
        f.id === 'webrtc_global_leak'
          ? 'WebRTC'
          : f.id === 'ipv6_cross_country'
            ? 'IPv6'
            : 'DNS',
      ),
    ),
  );

  // Build exits & route whenever report, egress, or verdict is available
  const hasExitEvidence = Boolean(report || egress || verdict);
  const exits: EnClaudeExitRoute[] = [];
  if (hasExitEvidence) {
    const chinaEp = egress?.endpoints.find((e) => e.category === 'china') ?? null;
    const chinaIp = egress?.chinaIp ?? chinaEp?.ip ?? null;
    const selfEp = egress?.endpoints.find((e) => e.category === 'self') ?? null;
    const siteIp =
      selfEp?.ip ??
      egress?.ipv4 ??
      (verdict?.usesDifferentEgress ? null : (report?.ip ?? null));
    const siteCc =
      selfEp?.country ??
      (verdict?.usesDifferentEgress ? null : (report?.geo.primary.countryCode ?? null));
    const platformIp = verdict?.seenIp ?? verdict?.targetIp ?? null;

    if (chinaIp) {
      exits.push({
        key: 'domestic',
        label: 'Domestic Direct',
        ip: chinaIp,
        display: formatDisplayIp(chinaIp, maskIp),
        note: `${countryCodeToEnName(chinaEp?.country ?? 'CN')} · Direct`,
        tone: 'normal',
      });
    }
    exits.push({
      key: 'site',
      label: 'IPQC Web Exit',
      ip: siteIp,
      display: siteIp ? formatDisplayIp(siteIp, maskIp) : null,
      note: siteCc ? countryCodeToEnName(siteCc) : 'Pending',
      tone: siteIp ? 'normal' : 'pending',
    });
    exits.push({
      key: 'platform',
      label: 'Claude Exit',
      ip: platformIp,
      display: platformIp ? formatDisplayIp(platformIp, maskIp) : null,
      note: verdict?.seenCountry ? countryCodeToEnName(verdict.seenCountry) : 'Pending',
      tone: platformIp ? 'normal' : 'pending',
    });
    if (leakFactors.some((f) => f.id === 'webrtc_global_leak')) {
      const known = new Set([siteIp, platformIp].filter(Boolean));
      const leaked =
        (webrtc?.globalStunIps ?? []).find((ip) => !known.has(ip)) ??
        webrtc?.leakedIps?.[0] ??
        null;
      exits.push({
        key: 'webrtc',
        label: 'Global WebRTC',
        ip: leaked,
        display: leaked ? formatDisplayIp(leaked, maskIp) : null,
        note: 'Cross-border leak',
        tone: 'bad',
      });
    }
    if (leakFactors.some((f) => f.id === 'ipv6_cross_country')) {
      const v6 =
        egress?.endpoints.find(
          (e) => e.category !== 'china' && Boolean(e.ip?.includes(':')),
        )?.ip ??
        egress?.ipv6 ??
        null;
      exits.push({
        key: 'ipv6',
        label: 'Global IPv6',
        ip: v6,
        display: v6 ? formatDisplayIp(v6, maskIp) : null,
        note: 'Cross-border v6',
        tone: 'bad',
      });
    }
    exits.push(buildEnTerminalExitRow(cliLinkage, maskIp));
  }

  const route: EnClaudeViewModel['route'] = !verdict
    ? null
    : leakShortNames.length > 0
      ? {
          text: `${leakFactors.length} cross-border leak${leakFactors.length > 1 ? 's' : ''}`,
          tone: 'bad',
        }
      : verdict.diagnostics?.routingConsistent === false
        ? { text: 'Split routing', tone: 'warn' }
        : verdict.diagnostics?.routingConsistent === true
          ? { text: 'Routing aligned', tone: 'ok' }
          : null;

  if (!ctx || !report) {
    return {
      score: null,
      riskIndex: null,
      tierIndex: null,
      tierMeta: null,
      verdictSummary: null,
      mrz: null,
      facts: [],
      exits,
      route,
      domainRows,
      endpoints,
      splitAlert,
      checks: [],
      deductions: [],
      equationText: null,
      sum: null,
      hardCapText: null,
      dualIsp,
      isPartial: ctx?.assessment.isPartial ?? true,
    };
  }

  const { assessment } = ctx;
  const tierMeta = getEnClaudeTierMeta(assessment.tier);
  const tierIndex = enAiTierIndex(assessment.tier);
  const checks = buildEnClaudeChecks(ctx);
  const { deductions, equationText, hardCapText } = buildEnClaudeDeductions(ctx);

  const checkByKey = new Map(checks.map((c) => [c.key, c]));
  const exitCc = verdict?.seenCountry ?? report.geo.primary.countryCode ?? null;
  const exitCountryName = countryCodeToEnName(exitCc);

  // 6 Fixed Hero Facts
  const regionCheck = checkByKey.get('region');
  const reachOkCount = domainRows.filter(
    (d) => d.tone === 'ok' || d.tone === 'warn',
  ).length;
  const restrictedDomain = domainRows.find((d) => d.tone === 'bad');

  const reachFact: EnClaudeFact = restrictedDomain
    ? {
        key: 'reach',
        label: 'API & Web Reach',
        value: `${restrictedDomain.host} ${restrictedDomain.statusBadge}`,
        tone: 'bad',
      }
    : reachOkCount === domainRows.length
      ? {
          key: 'reach',
          label: 'API & Web Reach',
          value: `${reachOkCount} / ${domainRows.length} domains reachable`,
          tone: 'ok',
        }
      : {
          key: 'reach',
          label: 'API & Web Reach',
          value: `${reachOkCount} / ${domainRows.length} domains reachable`,
          tone: reachOkCount > 0 ? 'warn' : 'neutral',
        };

  const isDirtyVps = assessment.factors.some((f) => f.id === 'dirty_vps');
  const baseNetType = formatIpTypeEn(report.ipType, report.ipTypeLabel);
  const netValue =
    dualIsp === 'pseudo'
      ? 'Subleased Hosting (Pseudo Dual-ISP)'
      : dualIsp === 'verified'
        ? `${baseNetType} · Dual-ISP`
        : isDirtyVps
          ? 'Datacenter · Public VPS'
          : baseNetType;
  const netTone: EnTone =
    dualIsp === 'pseudo' ||
    report.ipType === 'datacenter'
      ? 'warn'
      : report.ipType === 'residential' || report.ipType === 'mobile'
        ? 'ok'
        : 'neutral';

  const purityGradeEn = formatPurityGradeEn(report.score.grade);
  const purityValue =
    report.score.value !== null
      ? `${report.score.value}/100 · ${purityGradeEn.label}`
      : purityGradeEn.label;
  const purityTone: EnTone =
    report.score.value === null
      ? 'neutral'
      : report.score.value >= 80
        ? 'ok'
        : report.score.value < 50
          ? 'bad'
          : 'neutral';

  const routingCheck = checkByKey.get('routing_parity');

  const toneForCheck = (st: AiEnvCheckItem['status'] | undefined): EnTone =>
    st === 'pass'
      ? 'ok'
      : st === 'warn'
        ? 'warn'
        : st === 'fail'
          ? 'bad'
          : 'neutral';

  const facts: EnClaudeFact[] = [
    {
      key: 'region',
      label: 'Region Policy',
      value: regionCheck?.currentValue ?? exitCountryName,
      tone: toneForCheck(regionCheck?.status),
    },
    reachFact,
    {
      key: 'network',
      label: 'Network Type',
      value: netValue,
      tone: netTone,
      ...(dualIsp !== 'none' ? { href: `#${DUAL_ISP_FAQ_ID}` } : {}),
    },
    {
      key: 'purity',
      label: 'IP Purity',
      value: purityValue,
      tone: purityTone,
      href: '/en',
    },
    {
      key: 'routing',
      label: 'Routing Parity',
      value: routingCheck?.currentValue ?? 'Pending',
      tone: toneForCheck(routingCheck?.status),
    },
    {
      key: 'leak',
      label: 'Transport Leaks',
      value:
        leakShortNames.length > 0
          ? `${leakShortNames.length} leak${leakShortNames.length > 1 ? 's' : ''} (${leakShortNames.join(', ')})`
          : assessment.mode === 'lookup'
            ? 'Not measured on static IP lookup'
            : 'No cross-border leaks',
      tone:
        leakShortNames.length > 0
          ? 'bad'
          : assessment.mode === 'lookup'
            ? 'neutral'
            : 'ok',
    },
  ];

  // One-line Verdict Summary
  let verdictSummary: string;
  if (regionCheck?.status === 'fail') {
    verdictSummary = isClaudeListedRestrictedCountry(exitCc)
      ? `Exit in ${formatCountryPair(exitCc)} is in Anthropic's restricted region list (snapshot ${AI_REGION_SNAPSHOT_DATE}).`
      : 'API returned a regional restriction (reference region not listed as restricted or unknown).';
  } else if (deductions.length === 0) {
    verdictSummary = `${formatCountryPair(exitCc)} (${netValue}) passed all 4 domain probes with zero risk deductions.`;
  } else {
    const top = deductions[0];
    verdictSummary = `${formatCountryPair(exitCc)} (${netValue}) scored ${assessment.score}/100 (${tierMeta.badgeText}); primary factor: ${top.title}.`;
  }

  // MRZ Fingerprint Line
  const ipPart = maskIp
    ? formatDisplayIp(report.ip, true).replace(/\*/g, 'X')
    : report.ip;
  const asnPart = report.asn.asn ? `AS${report.asn.asn}` : 'AS?';
  const netCode =
    dualIsp === 'pseudo'
      ? 'SUBLEASE'
      : dualIsp === 'verified'
        ? 'ISP<DUAL'
        : report.ipType === 'datacenter'
          ? 'DC'
          : report.ipType === 'residential'
            ? 'RES'
            : report.ipType === 'mobile'
              ? 'MOB'
              : 'ISP';
  const dateObj = completedAt ? new Date(completedAt) : new Date();
  const ymd = Number.isNaN(dateObj.getTime())
    ? ''
    : `${dateObj.getFullYear()}${String(dateObj.getMonth() + 1).padStart(2, '0')}${String(dateObj.getDate()).padStart(2, '0')}`;
  const epToken = `EP${reachOkCount}/${domainRows.length}`;
  const mrz = [
    'IPQC',
    'CLAUDE',
    ipPart,
    exitCc ?? 'XX',
    asnPart,
    netCode,
    leakShortNames.length > 0 ? `${epToken}<LEAK${leakFactors.length}` : epToken,
    String(assessment.score).padStart(3, '0'),
    `<<<<${ymd}`,
  ].join('<<');

  return {
    score: assessment.score,
    riskIndex: assessment.riskIndex,
    tierIndex,
    tierMeta,
    verdictSummary,
    mrz,
    facts,
    exits,
    route,
    domainRows,
    endpoints,
    splitAlert,
    checks,
    deductions,
    equationText,
    sum: equationText,
    hardCapText,
    dualIsp,
    isPartial: assessment.isPartial,
  };
}

/* ============================================================================
 * Masked Markdown Diagnostic Card Exporter
 * ========================================================================== */

export function buildClaudeEnMarkdownCard(params: {
  report: IpReport;
  view: EnClaudeViewModel;
  checkedAtIso?: string | null;
}): string {
  const { report, view, checkedAtIso } = params;
  const maskedIp = formatDisplayIp(report.ip, true);
  const cc = report.geo.primary.countryCode ?? null;
  const safeCity = safeEnString(report.geo.primary.city) || safeEnString(report.geo.primary.region);
  const locationParts = [countryCodeToEnName(cc), safeCity].filter(Boolean);
  const safeAsnOrg = safeEnString(report.asn.org);
  const asnLine = [
    report.asn.asn ? `AS${report.asn.asn}` : null,
    safeAsnOrg || null,
  ]
    .filter(Boolean)
    .join(' ');
  const ptrMasked = report.ptr?.hostname
    ? safeEnString(maskPtrHostname(report.ptr.hostname, true), 'Masked PTR')
    : report.ptr?.status === 'nxdomain'
      ? 'NXDOMAIN'
      : 'Not queried';
  const purityGrade = formatPurityGradeEn(report.score.grade);
  const dateStr = (checkedAtIso ? new Date(checkedAtIso) : new Date())
    .toISOString()
    .slice(0, 10);

  const lines: string[] = [
    `### Claude Environment & IP Diagnostic Card (${dateStr})`,
    '',
    `- **Claude Environment Score**: ${view.score ?? '—'}/100 (${view.tierMeta?.badgeText ?? 'Pending'}) · Risk Index ${view.riskIndex ?? '—'}`,
    `- **Exit IP (Masked)**: \`${maskedIp}\` (${locationParts.join(', ') || 'Unknown'})`,
    `- **ASN / Network Type**: ${asnLine || 'Unknown'} · ${formatIpTypeEn(report.ipType, report.ipTypeLabel)}`,
    `- **IP Purity**: ${report.score.value !== null ? `${report.score.value}/100 (${purityGrade.label})` : purityGrade.label} · PTR: \`${ptrMasked}\``,
  ];

  if (view.hardCapText) {
    lines.push(`- **Hard Cap**: ${maskIpsInText(view.hardCapText, true)}`);
  }

  lines.push('', '| Anthropic Domain | Country | Status / Latency |', '|---|---|---|');
  for (const row of view.domainRows) {
    lines.push(
      `| \`${row.host}\` | ${row.countryCode ? `${row.countryName} (${row.countryCode})` : row.countryName} | ${row.statusBadge} (${row.latencyText}) |`,
    );
  }

  lines.push('', '| Check Dimension | Layer | Result |', '|---|---|---|');
  for (const chk of view.checks) {
    lines.push(
      `| ${chk.title} | ${chk.layerTag} | ${chk.statusLabel}: ${maskIpsInText(chk.currentValue, true)} |`,
    );
  }

  if (view.deductions.length > 0) {
    lines.push('', '**Score Deductions**:');
    for (const d of view.deductions) {
      const deltaLabel = d.delta !== null ? `${d.delta} pts` : 'Advisory';
      lines.push(
        `- \`${deltaLabel}\` — ${maskIpsInText(d.title, true)}${typeof d.hardCap === 'number' ? ` (cap <= ${d.hardCap})` : ''}`,
      );
    }
    if (view.equationText) {
      lines.push(`- Formula: \`${view.equationText}\``);
    }
  }

  lines.push(
    '',
    `> ${EN_CLAUDE_DISCLAIMER}`,
    '',
    'Generated by [IPQC Claude IP Check](https://ipqc.cc/en/claude)',
  );

  return lines.join('\n');
}
