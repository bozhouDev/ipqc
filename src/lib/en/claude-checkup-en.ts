/**
 * English Instrument Workbench View Model for `/en/claude`:
 * - 4-card deep evidence strip (Cloudflare Radar human ratio / RDAP Dual-ISP / /24 neighbors / Canvas-Audio determinism)
 * - 21-item checkup coverage checklist (14 automated + 3 CLI/mobile path checks + 4 manual self-checks)
 * - 3-path access comparison (Browser / Claude Code CLI / Mobile App)
 * - Transparent read-only terminal diagnostic commands (ipqc-cli, macOS/Linux, PowerShell, curl, Claude Code prompt)
 * - 100% local error matcher (zero upload, includes 429 reverse triage and OAuth localhost NO_PROXY attribution)
 *
 * Honesty & compliance boundaries:
 * - Every value reflects live measured data; missing metrics are labeled "Unavailable" or "Not read", never fabricated.
 * - CLI, mobile sync, and manual self-checks count toward coverage only and never alter the 0-100 environment score.
 * - Zero ban-immunity promises, zero evasion advice, and zero proxy client names.
 */

import type { DerivedClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
import { formatDisplayIp, maskIpsInText } from '@/components/ui/theme-tokens';
import {
  EMPTY_MANUAL_CHECKS,
  loadManualChecks,
  MANUAL_CHECKS_STORAGE_KEY,
  saveManualChecks,
  type EvidenceCardItem,
  type ManualCheckDef,
  type ManualCheckId,
  type ManualCheckState,
  type MatchedErrorCard,
  type MatchedErrorSignal,
  type TerminalOs,
  type ThreePathSummary,
} from '@/lib/ai-page/checkup-model';
import {
  classifyDualIsp,
  DUAL_ISP_FAQ_ID,
  type AiExitDrift,
  type AiPageView,
  type AiTone,
} from '@/lib/ai-page/view-model';
import {
  deriveEnClaudeStatus,
  type EnClaudeStatusView,
  type EnClaudeViewModel,
} from '@/lib/en/claude-en-view';
import { countryCodeToEnName, formatIpTypeEn } from '@/lib/en/formatters';
import type {
  AiEnvironmentAssessment,
  BrowserAuthenticitySignals,
  ClaudeServiceStatusPayload,
  CliDeepReport,
  CliLinkageFeedback,
  DnsLeakReport,
  EgressReport,
  EnvironmentReport,
  IpReport,
  MobileSyncReport,
  PlatformVerdict,
  WebRtcReport,
} from '@/types/ipqc';

export {
  EMPTY_MANUAL_CHECKS,
  loadManualChecks,
  MANUAL_CHECKS_STORAGE_KEY,
  saveManualChecks,
  type EvidenceCardItem,
  type ManualCheckDef,
  type ManualCheckId,
  type ManualCheckState,
  type MatchedErrorCard,
  type MatchedErrorSignal,
  type TerminalOs,
  type ThreePathSummary,
};

export type EnChecklistLayer = 'Network Layer' | 'Browser Layer' | 'Service Layer';
export const EN_CHECKLIST_LAYERS: readonly EnChecklistLayer[] = [
  'Network Layer',
  'Browser Layer',
  'Service Layer',
];

export interface EnAutoCheckRow {
  id: string;
  layer: EnChecklistLayer;
  name: string;
  measured: boolean;
  tone: AiTone;
  value: string;
  note?: string;
  jumpId?: string;
}

export interface EnInteractivePathCheckRow {
  id: 'term_match' | 'term_env' | 'mobile_match';
  name: string;
  done: boolean;
  tone: AiTone;
  value: string;
  actionTarget: 'term' | 'phone';
  actionLabel: string;
}

export interface EnClaudeCheckupModel {
  autoRows: EnAutoCheckRow[];
  interactiveRows: EnInteractivePathCheckRow[];
  manualDoneCount: number;
  autoMeasuredCount: number;
  interactiveDoneCount: number;
  coverageDone: number;
  coverageTotal: number;
  issueCount: number;
  paths: ThreePathSummary;
}

export type EnTerminalCmdMode = 'ipqc-cli' | 'deep' | 'simple';
export type EnTerminalOsKind = 'unix' | 'powershell';

export interface EnTerminalCommands {
  ipqcCli: string;
  unix: string;
  powershell: string;
  simpleCurl: string;
  claudeCodePrompt: string;
}

export function buildEnClaudeCodePrompt(
  commands: Pick<EnTerminalCommands, 'ipqcCli' | 'unix' | 'powershell' | 'simpleCurl'>,
  mode: EnTerminalCmdMode,
  osKind: EnTerminalOsKind = 'unix',
): string {
  if (mode === 'simple') {
    const simpleUrlMatch = commands.simpleCurl.match(/https?:\/\/[^\s"']+/);
    const simpleSilentCmd = simpleUrlMatch
      ? `curl -fsS -o /dev/null "${simpleUrlMatch[0]}" && echo "IPQC check submitted."`
      : `${commands.simpleCurl} >/dev/null && echo "IPQC check submitted."`;
    return [
      'Please run this single read-only silent curl request in my local terminal within 2 minutes. Do not modify any files, environment variables, or system settings, and do not read or print any environment variables or raw IP response bodies:',
      '',
      simpleSilentCmd,
      '',
      'Report only whether the submission succeeded (do not print raw IP addresses or session tokens), and I will review the redacted comparison on the web page. Note: if you run inside a remote cloud sandbox, it measures the cloud runner exit rather than my local machine.',
    ].join('\n');
  }
  if (mode === 'ipqc-cli') {
    return [
      'Please run this one-line read-only ipqc-cli check in my local terminal within 2 minutes. Do not modify any files, environment variables, or system settings, and never print any environment variable values (they may contain credentials):',
      '',
      commands.ipqcCli,
      '',
      'Report only the command output back to me without altering my configuration, and I will review the comparison on the web page. Note: if you run inside a remote cloud sandbox, it measures the cloud runner exit rather than my local machine.',
    ].join('\n');
  }
  const shellLabel = osKind === 'powershell' ? 'PowerShell' : 'macOS / Linux shell';
  const snippet = osKind === 'powershell' ? commands.powershell : commands.unix;
  return [
    `Please run this read-only ${shellLabel} check in my local terminal within 2 minutes. Do not modify any files, environment variables, or system settings, and never print any environment variable values (they may contain credentials):`,
    '',
    snippet,
    '',
    'Report only the command output back to me without altering my configuration, and I will review the comparison on the web page. Note: if you run inside a remote cloud sandbox, it measures the cloud runner exit rather than my local machine.',
  ].join('\n');
}

export interface EnErrorPresetChip {
  id: '403' | 'captcha' | 'cli' | '429' | 'oauth' | 'disabled';
  label: string;
  domId?: string;
  sampleText: string;
  triageSymptom?: '403' | 'captcha' | 'cli';
}

export interface EnOfficialStatusSummary {
  tone: AiTone;
  badgeLabel: string;
  headline: string;
  detail: string;
  isUnavailable: boolean;
}

const CJK_RE = /[\u4e00-\u9fff]/;

function hasCjk(value: string | null | undefined): boolean {
  return Boolean(value && CJK_RE.test(value));
}

function safeAscii(
  value: string | null | undefined,
  fallback: string = '',
): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (!trimmed || hasCjk(trimmed)) return fallback;
  return trimmed;
}

function checkStatusToTone(status: string | undefined): AiTone {
  if (status === 'pass') return 'ok';
  if (status === 'warn' || status === 'notice') return 'warn';
  if (status === 'fail') return 'bad';
  return 'neutral';
}

function shortNetLabelEn(report: IpReport | null): string {
  if (!report) return '';
  switch (report.ipType) {
    case 'residential':
      return 'Residential';
    case 'mobile':
      return 'Mobile';
    case 'datacenter':
      return 'Datacenter';
    case 'business':
      return 'Business';
    case 'education':
      return 'Education';
    case 'isp_unverified':
      return 'ISP';
    default:
      return formatIpTypeEn(report.ipType, report.ipTypeLabel);
  }
}

export function formatCountryShortEn(cc: string | null | undefined): string {
  if (!cc) return '';
  return countryCodeToEnName(cc);
}

/* ============================================================================
 * 0. Manual Self-Checks (4 Items, Local-Only)
 * ========================================================================== */

export const EN_CLAUDE_MANUAL_CHECKS: readonly ManualCheckDef[] = [
  {
    id: 'kill_switch',
    title: 'Client Kill Switch Protection',
    howLead:
      'How to verify: confirm the kill switch toggle is enabled in your network client settings.',
    caution:
      'Do not test by manually disconnecting mid-session: open Claude web tabs, desktop apps, and terminal sessions immediately fall back to your local network, creating a cross-region request trail.',
    howRest: '',
  },
  {
    id: 'browser_profile',
    title: 'Dedicated Browser Profile',
    howLead: 'How to verify: open',
    howCode: 'chrome://version',
    howRest:
      'and inspect "Profile Path"; ensure this profile is dedicated to daily work rather than shared across unrelated accounts or temporary sessions.',
  },
  {
    id: 'extensions',
    title: 'Browser Extensions & 3P Cookies',
    howLead: 'How to verify: open',
    howCode: 'chrome://extensions',
    howRest:
      'and check for extensions that rewrite User-Agent, timezone, WebRTC, or inject random render noise; fewer unrelated extensions simplify isolation.',
  },
  {
    id: 'mobile_vpn',
    title: 'Mobile App System-Level Tunnel',
    howLead:
      'How to verify: confirm in your device OS network settings that traffic routes through a system-level tunnel.',
    caution:
      'Honest boundary: if your mobile client uses per-app split routing, the exit observed by your mobile browser may differ from the Claude mobile app.',
    howRest: '',
  },
];

/* ============================================================================
 * Official Claude Service Status Summary (100% English)
 * ========================================================================== */

export function deriveEnOfficialStatus(
  payload: ClaudeServiceStatusPayload | null,
  isLoading: boolean,
): EnOfficialStatusSummary {
  const view = deriveEnClaudeStatus(payload, isLoading);
  const tone: AiTone =
    view.tone === 'ok'
      ? 'ok'
      : view.tone === 'bad'
        ? 'bad'
        : view.tone === 'warn' || view.tone === 'info'
          ? 'warn'
          : 'neutral';

  let detail: string;
  if (isLoading && !payload) {
    detail = 'Fetching live component status from status.claude.com.';
  } else if (view.isUnavailable) {
    detail =
      'Unable to reach status.claude.com feed right now; check status.claude.com directly if needed.';
  } else if (view.incidents.length > 0) {
    detail = `${view.incidents.length} active incident${view.incidents.length > 1 ? 's' : ''} posted on status.claude.com (not counted in your IP score).`;
  } else if (view.maintenances.length > 0) {
    detail = `${view.maintenances.length} scheduled maintenance window${view.maintenances.length > 1 ? 's' : ''} in progress (not counted in your IP score).`;
  } else if (view.tone === 'ok') {
    detail =
      'All reported Claude components are operational. Server health is independent of your local IP or account standing.';
  } else {
    detail =
      'One or more official Claude components report degraded or partial availability on status.claude.com.';
  }

  return {
    tone,
    badgeLabel: view.badgeLabel,
    headline: view.headline,
    detail,
    isUnavailable: view.isUnavailable,
  };
}

/* ============================================================================
 * 1. Same-Score 4-Card Deep Evidence Strip
 * ========================================================================== */

export function buildEnEvidenceCards(input: {
  report: IpReport | null;
  browserSignals: BrowserAuthenticitySignals | null | undefined;
  isScanning: boolean;
  maskIp?: boolean;
}): EvidenceCardItem[] {
  const { report, browserSignals, isScanning, maskIp = false } = input;

  // 1. Cloudflare Radar ASN Human Traffic Ratio
  const humanRatio = report?.asnTraffic?.humanRatio;
  const windowDays = report?.asnTraffic?.windowDays ?? 30;
  let radar: EvidenceCardItem;
  if (typeof humanRatio === 'number' && Number.isFinite(humanRatio)) {
    const pct = Math.round(Math.max(0, Math.min(1, humanRatio)) * 100);
    const customSource = safeAscii(report?.asnTraffic?.source);
    const sourceText =
      customSource && customSource !== 'Cloudflare Radar'
        ? `${customSource} — public ASN traffic mix (human vs. automated)`
        : 'Cloudflare Radar public ASN traffic mix (human vs. automated)';
    radar = {
      id: 'radar',
      tone: pct >= 70 ? 'ok' : pct >= 40 ? 'warn' : 'bad',
      headline: `Human Traffic ${pct}%`,
      subtitle: 'Cloudflare Radar',
      source: sourceText,
      windowLabel: `Rolling ${windowDays}-day`,
      cannotTell:
        'This is an aggregate ratio across the entire ASN, not an IP-specific metric; a high or low ratio alone cannot tell whether an account will face extra verification.',
    };
  } else {
    radar = {
      id: 'radar',
      tone: 'neutral',
      headline: isScanning
        ? 'Human Traffic Checking...'
        : 'Human Traffic Unavailable',
      subtitle: 'Cloudflare Radar',
      source:
        'Cloudflare Radar public ASN traffic mix (requires full online intelligence lookup)',
      windowLabel: 'Rolling 30-day',
      cannotTell:
        'Unavailable in offline fast-check or when upstream ASN telemetry is missing; shown as-is without guessing.',
    };
  }

  // 2. RDAP Verified Dual-ISP vs. Pseudo Dual-ISP vs. Hosting/Residential
  const dualIsp = classifyDualIsp(report);
  let rdapHeadline = isScanning ? 'RDAP Checking...' : 'Registry Unverified';
  let rdapTone: AiTone = 'neutral';
  let rdapHref: string | undefined;
  if (report) {
    if (dualIsp === 'pseudo') {
      rdapHeadline = 'Subleased · Pseudo Dual-ISP';
      rdapTone = 'bad';
      rdapHref = `#${DUAL_ISP_FAQ_ID}`;
    } else if (dualIsp === 'verified' && report.ipType === 'residential') {
      rdapHeadline = 'True Residential · Dual-ISP';
      rdapTone = 'ok';
      rdapHref = `#${DUAL_ISP_FAQ_ID}`;
    } else if (dualIsp === 'verified') {
      rdapHeadline = 'Carrier Dual-ISP';
      rdapTone = 'ok';
      rdapHref = `#${DUAL_ISP_FAQ_ID}`;
    } else if (report.ipType === 'residential') {
      rdapHeadline = 'Residential ISP';
      rdapTone = 'ok';
    } else if (report.ipType === 'datacenter') {
      rdapHeadline = 'Datacenter Range';
      rdapTone = 'bad';
    } else if (report.ipType === 'mobile') {
      rdapHeadline = 'Mobile Broadband';
      rdapTone = 'warn';
    } else {
      rdapHeadline = formatIpTypeEn(report.ipType, report.ipTypeLabel);
      rdapTone =
        report.ipType === 'education' || report.ipType === 'business'
          ? 'ok'
          : 'neutral';
    }
  }
  const directRegName = safeAscii(report?.registry?.directRegistrant?.name);
  const rdap: EvidenceCardItem = {
    id: 'rdap',
    tone: rdapTone,
    headline: rdapHeadline,
    subtitle: 'RDAP Registry Audit',
    source: directRegName
      ? `RDAP direct registrant: ${directRegName} (cross-checked with sublease & FCrDNS PTR)`
      : 'RIR RDAP direct registrant + sublease check + forward-confirmed PTR',
    windowLabel: 'Live lookup · 72h shared cache',
    cannotTell:
      'Shows only which organization holds the RIR registration for this block; it cannot reveal how many concurrent users share this exit or prove platform acceptance.',
    href: rdapHref,
  };

  // 3. /24 Neighbor Abuse Flags
  const nb = report?.neighbor;
  let neighbor: EvidenceCardItem;
  if (!nb || nb.level === 'unknown' || !nb.cidr24) {
    neighbor = {
      id: 'neighbor',
      tone: 'neutral',
      headline: isScanning
        ? '/24 Neighbors Checking...'
        : '/24 Neighbors Unavailable',
      subtitle: '256-IP Subnet Block',
      source:
        'Multi-source public blocklists and abuse feeds across the same /24 subnet (IPv6 is not grouped by /24)',
      windowLabel: 'Rolling 30-day',
      cannotTell:
        'Not estimated when dataset coverage is absent or on IPv6 prefixes; review direct IP blocklist checks separately.',
    };
  } else {
    const flagged = nb.flaggedCount;
    const displayCidr = maskIpsInText(nb.cidr24, maskIp);
    neighbor = {
      id: 'neighbor',
      tone: flagged === 0 ? 'ok' : flagged <= 3 ? 'warn' : 'bad',
      headline: `/24 Neighbors: ${flagged} flagged`,
      subtitle: '256-IP Subnet Block',
      source: `Public blocklists and abuse feed hits within the same /24 (${displayCidr})`,
      windowLabel: 'Rolling 30-day',
      cannotTell:
        flagged === 0
          ? 'Clean /24 neighbors do not guarantee this specific IP has a clean history; it only removes one shared-subnet suspicion.'
          : 'Flagged neighbors in the same /24 do not prove your exact IP is blacklisted, though shared blocks are more likely to hit CAPTCHAs.',
    };
  }

  // 4. Canvas / Audio Double-Render Noise Consistency
  const cOk = browserSignals?.canvasConsistent ?? null;
  const aOk = browserSignals?.audioConsistent ?? null;
  let fpHeadline = isScanning
    ? 'Noise Check Running...'
    : 'Render Noise Unavailable';
  let fpSub = 'Canvas / Audio';
  let fpTone: AiTone = 'neutral';
  if (cOk === false || aOk === false) {
    fpHeadline = 'Canvas/Audio Mismatch';
    fpSub = 'Random noise injection suspected';
    fpTone = 'bad';
  } else if (cOk === true && aOk === true) {
    fpHeadline = 'Canvas/Audio Consistent';
    fpSub = 'No random noise spoofing';
    fpTone = 'ok';
  } else if (cOk === true || aOk === true) {
    fpHeadline =
      cOk === true ? 'Canvas Consistent (2x)' : 'Audio Consistent (2x)';
    fpSub = 'Tested render deterministic';
    fpTone = 'ok';
  }
  const fingerprint: EvidenceCardItem = {
    id: 'fingerprint',
    tone: fpTone,
    headline: fpHeadline,
    subtitle: fpSub,
    source:
      'Renders Canvas and OfflineAudioContext twice with identical parameters and compares hashes',
    windowLabel: 'Live in-page test',
    cannotTell:
      'Detects per-draw random noise spoofing only; it cannot detect fixed spoofing templates or engine-level overrides, nor identify specific browser software.',
  };

  return [radar, rdap, neighbor, fingerprint];
}

/* ============================================================================
 * 2. 21-Item Checkup Checklist & Coverage Model (14 Auto + 3 Path + 4 Manual)
 * ========================================================================== */

const CN_SIGNAL_LABELS_EN: Record<string, string> = {
  chinese_fonts: 'Chinese system fonts',
  speech_voices: 'Chinese speech voices',
  currency_format: 'CNY currency format',
  flag_emoji: 'Regional flag glyphs',
};

export function buildEnClaudeCheckupModel(input: {
  report: IpReport | null;
  siteIp?: string | null;
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  egress: EgressReport | null;
  environment: EnvironmentReport | null;
  browserSignals: BrowserAuthenticitySignals | null | undefined;
  drift: AiExitDrift | 'pending' | null | undefined;
  statusView?:
    | EnClaudeStatusView
    | EnOfficialStatusSummary
    | DerivedClaudeStatusView
    | null
    | undefined;
  statusLoading?: boolean;
  cliLinkage: CliLinkageFeedback | null | undefined;
  cliDeep: CliDeepReport | null | undefined;
  mobileSync: MobileSyncReport | null | undefined;
  manualChecks: ManualCheckState;
  maskIp: boolean;
  isScanning: boolean;
  dns?: DnsLeakReport | null;
  webrtc?: WebRtcReport | null;
}): EnClaudeCheckupModel {
  const {
    report,
    siteIp = null,
    assessment,
    verdict,
    egress,
    environment,
    browserSignals,
    drift,
    cliLinkage,
    cliDeep,
    mobileSync,
    manualChecks,
    maskIp,
    isScanning,
    webrtc = null,
  } = input;

  const findCheck = (key: string) =>
    assessment?.checks.find((c) => c.key === key);
  const showIp = (ip: string | null | undefined) =>
    ip ? formatDisplayIp(ip, maskIp) : '—';

  const regionChk = findCheck('region');
  const routingChk = findCheck('routing_parity');
  const dnsChk = findCheck('dns_leak');
  const webrtcChk = findCheck('webrtc_leak');
  const v6Chk = findCheck('ipv6_stack');
  const stabChk = findCheck('ip_stability');
  const tzChk = findCheck('locale_timezone');

  // 1. Region Support
  const exitCc = verdict?.seenCountry ?? report?.geo.primary.countryCode ?? null;
  const exitPlace = exitCc ? `${countryCodeToEnName(exitCc)} (${exitCc})` : null;
  const regionMeasured = Boolean(regionChk && regionChk.status !== 'unknown');
  const regionVal =
    regionChk?.status === 'fail'
      ? exitPlace
        ? `${exitPlace} · Unsupported`
        : 'Unsupported region'
      : regionChk?.status === 'warn'
        ? exitPlace
          ? `${exitPlace} · HTTP ${verdict?.apiHttpStatus ?? 403} Rejected`
          : `HTTP ${verdict?.apiHttpStatus ?? 403} Rejected`
        : regionChk?.status === 'pass'
          ? exitPlace
            ? `${exitPlace} · Supported`
            : 'Supported region'
          : exitPlace
            ? `${exitPlace} · Unverified`
            : isScanning
              ? 'Checking...'
              : 'Pending';

  // 2. 4-Domain Egress Parity
  const eps = verdict?.endpoints ?? [];
  const reachableEps = eps.filter((e) => e.reachable);
  const primaryClaudeIp =
    verdict?.seenIp ?? verdict?.targetIp ?? report?.ip ?? null;
  const sameExitEps = primaryClaudeIp
    ? eps.filter((e) => e.ip && e.ip === primaryClaudeIp)
    : [];
  const splitMeasured =
    eps.length > 0 || Boolean(routingChk && routingChk.status !== 'unknown');
  const splitTone: AiTone = !splitMeasured
    ? 'neutral'
    : verdict?.diagnostics?.routingConsistent === false
      ? 'bad'
      : checkStatusToTone(routingChk?.status);
  const splitVal = !splitMeasured
    ? isScanning
      ? 'Probing...'
      : 'Unmeasured'
    : verdict?.diagnostics?.routingConsistent === false
      ? `${sameExitEps.length}/${eps.length} shared exit · Split routing`
      : eps.length > 0 && sameExitEps.length > 0
        ? `${sameExitEps.length}/${eps.length} shared exit`
        : routingChk?.status === 'fail'
          ? 'Cross-region split detected'
          : routingChk?.status === 'warn'
            ? 'Same-region multi-IP split'
            : 'Routing aligned';

  // 3. Network Type (RDAP Verified)
  const dualIsp = classifyDualIsp(report);
  const netTone: AiTone = !report
    ? 'neutral'
    : dualIsp === 'pseudo' || report.ipType === 'datacenter'
      ? 'bad'
      : report.ipType === 'mobile'
        ? 'warn'
        : 'ok';
  const netVal = !report
    ? isScanning
      ? 'Checking...'
      : 'Unidentified'
    : dualIsp === 'pseudo'
      ? 'Subleased Hosting · Pseudo Dual-ISP'
      : dualIsp === 'verified'
        ? `${formatIpTypeEn(report.ipType, report.ipTypeLabel)} · Dual-ISP Verified`
        : formatIpTypeEn(report.ipType, report.ipTypeLabel);

  // 4. DNS Resolver Exit
  const dnsMeasured = Boolean(dnsChk && dnsChk.status !== 'unknown');
  const dnsTone = checkStatusToTone(dnsChk?.status);
  const dnsVal = !dnsMeasured
    ? isScanning
      ? 'Probing...'
      : 'Unmeasured'
    : dnsChk?.status === 'fail'
      ? 'Unsupported-region DNS leak'
      : dnsChk?.status === 'warn'
        ? 'Cross-region recursive DNS'
        : dnsChk?.status === 'notice'
          ? 'Informational DNS notice (0 pts)'
          : 'Aligned · No cross-border leak';

  // 5. WebRTC Local Address
  const webrtcMeasured = Boolean(webrtcChk && webrtcChk.status !== 'unknown');
  const webrtcTone = checkStatusToTone(webrtcChk?.status);
  const webrtcVal = !webrtcMeasured
    ? isScanning
      ? 'Probing...'
      : 'Unmeasured'
    : webrtcChk?.status === 'fail'
      ? webrtc?.leakedIps?.[0]
        ? `Foreign STUN exposed ${showIp(webrtc.leakedIps[0])}`
        : 'Foreign STUN exposed extra public IP'
      : webrtcChk?.status === 'warn'
        ? 'WebRTC STUN mismatch'
        : webrtcChk?.status === 'notice'
          ? 'Domestic STUN split (0 pts deducted)'
          : 'Protected · No foreign STUN leak';

  // 6. IPv6 Dual-Stack Exit
  const v6Measured = Boolean((v6Chk && v6Chk.status !== 'unknown') || egress);
  const v6Tone: AiTone = v6Chk
    ? checkStatusToTone(v6Chk.status)
    : egress?.hasIpv6
      ? 'warn'
      : 'ok';
  const v6Val =
    egress && !egress.hasIpv6
      ? 'No active IPv6 egress'
      : v6Chk?.status === 'fail'
        ? egress?.ipv6
          ? `Cross-country IPv6 (${showIp(egress.ipv6)})`
          : 'Cross-country IPv6 egress'
        : v6Chk?.status === 'notice'
          ? 'Domestic-only IPv6 (0 pts deducted)'
          : v6Chk?.status === 'warn'
            ? egress?.ipv6
              ? `Active international IPv6 (${showIp(egress.ipv6)})`
              : 'Active international IPv6'
            : v6Chk?.status === 'pass'
              ? egress?.hasIpv6
                ? `Aligned IPv6 (${showIp(egress.ipv6)})`
                : 'No active IPv6 egress'
              : egress
                ? egress.hasIpv6
                  ? `IPv6 egress (${showIp(egress.ipv6)})`
                  : 'No active IPv6 egress'
                : isScanning
                  ? 'Probing...'
                  : 'Unmeasured';

  // 7. Exit Stability & Drift
  const driftMeasured = Boolean(
    (drift && drift !== 'pending') ||
      (stabChk && stabChk.status !== 'unknown'),
  );
  const driftTone: AiTone =
    drift && drift !== 'pending'
      ? drift.soft
        ? 'bad'
        : drift.kind === 'same'
          ? 'ok'
          : 'warn'
      : checkStatusToTone(stabChk?.status);
  let driftVal: string;
  if (drift && drift !== 'pending') {
    const cleanDriftText = safeAscii(drift.text.replace(/\s*↓$/, ''));
    if (cleanDriftText) {
      driftVal = cleanDriftText;
    } else if (drift.kind === 'same') {
      driftVal = 'Same exit as previous check';
    } else if (drift.kind === 'country') {
      driftVal = 'Exit country changed';
    } else if (drift.kind === 'type') {
      driftVal = 'Network type changed';
    } else {
      driftVal = 'Exit IP changed (same region)';
    }
  } else if (stabChk && stabChk.status !== 'unknown') {
    driftVal =
      stabChk.status === 'fail'
        ? 'Frequent exit switching (7-day)'
        : stabChk.status === 'warn'
          ? 'Moderate exit changes (7-day)'
          : 'Consistent exit (7-day)';
  } else {
    driftVal = isScanning ? 'Reading history...' : 'First baseline recorded';
  }

  // 8. Render Determinism (Canvas / Audio)
  const cOk = browserSignals?.canvasConsistent ?? null;
  const aOk = browserSignals?.audioConsistent ?? null;
  const noiseMeasured = cOk !== null || aOk !== null;
  const noiseTone: AiTone =
    cOk === false || aOk === false ? 'bad' : noiseMeasured ? 'ok' : 'neutral';
  const noiseVal =
    cOk === false || aOk === false
      ? 'Inconsistent renders — random noise injection suspected'
      : cOk === true && aOk === true
        ? 'Canvas & Audio renders both consistent'
        : noiseMeasured
          ? 'Tested render consistent'
          : isScanning
            ? 'Sampling...'
            : 'Browser API restricted or unavailable';

  // 9. Automation Signals
  const autoMeasured = Boolean(browserSignals);
  const hasAutoTrace = Boolean(
    browserSignals &&
      (browserSignals.webdriver || browserSignals.headlessHints.length > 0),
  );
  const autoTone: AiTone = !autoMeasured
    ? 'neutral'
    : hasAutoTrace
      ? 'bad'
      : 'ok';
  const autoHints = [
    browserSignals?.webdriver ? 'webdriver' : null,
    ...(browserSignals?.headlessHints ?? []).map((h) => safeAscii(h)),
  ].filter(Boolean);
  const autoVal = !autoMeasured
    ? isScanning
      ? 'Sampling...'
      : 'Not read'
    : hasAutoTrace
      ? `Detected ${autoHints.join(' / ') || 'automation flag'}`
      : 'No webdriver or headless flags';

  // 10. Timezone vs. Exit Alignment (explicitly keep unknown unmeasured)
  const tzAlign = environment?.timezoneAlignment;
  const tzAlignKnown = Boolean(tzAlign && tzAlign.status !== 'unknown');
  const tzMeasured = Boolean(
    tzAlignKnown || (tzChk && tzChk.status !== 'unknown'),
  );
  const tzTone: AiTone = !tzMeasured
    ? 'neutral'
    : tzAlign?.status === 'mismatch'
      ? 'warn'
      : tzAlign?.status === 'aligned' || tzAlign?.status === 'offset-match'
        ? 'ok'
        : checkStatusToTone(tzChk?.status);
  const tzVal =
    tzAlignKnown && tzAlign
      ? `${safeAscii(tzAlign.browserTimezone, 'Unknown')} · ${tzAlign.status === 'mismatch' ? '>1h UTC offset from exit' : 'Aligned with exit offset'}`
      : tzChk && tzChk.status !== 'unknown'
        ? tzChk.status === 'notice'
          ? '0 pts · Unsupported/CN exit'
          : tzChk.status === 'warn'
            ? '>1h UTC offset or locale variance'
            : 'Within exit timezone offset'
        : isScanning
          ? 'Comparing...'
          : 'Unable to compare timezone';

  // 11. Capped/0-pt Locales & Chinese Font/Currency Signals (never penalized)
  const cnSignals = environment?.chineseBrowserSignals ?? [];
  const cnMatchedLabels = cnSignals
    .filter((s) => s.state === 'matched')
    .map((s) => CN_SIGNAL_LABELS_EN[s.id] ?? safeAscii(s.label, s.id));
  const cnMeasured = cnSignals.length > 0;
  const cnVal = !cnMeasured
    ? isScanning
      ? 'Sampling...'
      : 'Not read'
    : cnMatchedLabels.length > 0
      ? `Detected ${cnMatchedLabels.slice(0, 2).join(', ')} · 0 pts deducted`
      : 'No CJK font/voice markers matched · 0 pts deducted';

  // 12. UA & OS Platform Consistency
  const uaMeasured = Boolean(
    browserSignals && browserSignals.platformConsistency !== 'unknown',
  );
  const uaTone: AiTone = !uaMeasured
    ? 'neutral'
    : browserSignals?.platformConsistency === 'mismatch'
      ? 'bad'
      : 'ok';
  const safeMismatchDetail = safeAscii(browserSignals?.platformMismatchDetail);
  const uaVal = !browserSignals
    ? isScanning
      ? 'Sampling...'
      : 'Not read'
    : browserSignals.platformConsistency === 'mismatch'
      ? safeMismatchDetail || 'UA conflicts with navigator.platform'
      : `${safeAscii(browserSignals.osLabel, 'OS')} · Consistent`;

  // 13. api.anthropic.com Direct Auth Probe
  const apiStatus = verdict?.apiProbeStatus;
  const apiCode = verdict?.apiHttpStatus ?? null;
  const apiMeasured = Boolean(apiStatus && apiStatus !== 'unverified');
  const apiTone: AiTone = !apiMeasured
    ? 'neutral'
    : apiStatus === 'pass'
      ? 'ok'
      : apiStatus === 'restricted' || apiStatus === 'blocked'
        ? 'bad'
        : 'warn';
  const apiVal = !apiMeasured
    ? isScanning
      ? 'Probing directly...'
      : 'Unmeasured'
    : apiStatus === 'pass'
      ? `HTTP ${apiCode ?? 401} · Reached auth layer`
      : apiStatus === 'restricted'
        ? `HTTP ${apiCode ?? 403} · Request rejected`
        : apiStatus === 'blocked'
          ? 'Connection blocked or unreachable'
          : 'Direct probe timed out or failed';

  // 14. 4-Domain Reachability & Median Latency
  const latencies = reachableEps
    .map((e) => e.latencyMs)
    .filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms))
    .sort((a, b) => a - b);
  const midIdx = Math.floor(latencies.length / 2);
  const medianMs =
    latencies.length === 0
      ? null
      : latencies.length % 2 === 1
        ? latencies[midIdx]
        : (latencies[midIdx - 1] + latencies[midIdx]) / 2;
  const reachMeasured = eps.length > 0;
  const reachTone: AiTone = !reachMeasured
    ? 'neutral'
    : reachableEps.length === eps.length
      ? 'ok'
      : reachableEps.length === 0
        ? 'bad'
        : 'warn';
  const reachVal = !reachMeasured
    ? isScanning
      ? 'Probing...'
      : 'Not probed'
    : `${reachableEps.length}/${eps.length} reachable${medianMs !== null ? ` · median ${Math.round(medianMs)}ms` : ''}`;

  const autoRows: EnAutoCheckRow[] = [
    {
      id: 'region',
      layer: 'Network Layer',
      name: 'Region Support',
      measured: regionMeasured,
      tone: checkStatusToTone(regionChk?.status),
      value: regionVal,
      jumpId: 'qc-chk-region',
    },
    {
      id: 'split',
      layer: 'Network Layer',
      name: '4-Domain Egress Parity',
      measured: splitMeasured,
      tone: splitTone,
      value: splitVal,
      jumpId: 'qc-chk-routing_parity',
    },
    {
      id: 'nettype',
      layer: 'Network Layer',
      name: 'Network Type (RDAP Verified)',
      measured: Boolean(report),
      tone: netTone,
      value: netVal,
      jumpId: 'qc-chk-ip_reputation',
    },
    {
      id: 'dns',
      layer: 'Network Layer',
      name: 'DNS Resolver Exit',
      measured: dnsMeasured,
      tone: dnsTone,
      value: dnsVal,
      jumpId: 'qc-chk-dns_leak',
    },
    {
      id: 'webrtc',
      layer: 'Network Layer',
      name: 'WebRTC Local Address',
      measured: webrtcMeasured,
      tone: webrtcTone,
      value: webrtcVal,
      jumpId: 'qc-chk-webrtc_leak',
    },
    {
      id: 'v6',
      layer: 'Network Layer',
      name: 'IPv6 Dual-Stack Exit',
      measured: v6Measured,
      tone: v6Tone,
      value: v6Val,
      jumpId: 'qc-chk-ipv6_stack',
    },
    {
      id: 'drift',
      layer: 'Network Layer',
      name: 'Exit Stability & Drift',
      measured: driftMeasured || Boolean(report),
      tone: driftTone,
      value: driftVal,
      jumpId: 'qc-chk-ip_stability',
    },
    {
      id: 'noise',
      layer: 'Browser Layer',
      name: 'Render Determinism (Canvas / Audio)',
      measured: noiseMeasured,
      tone: noiseTone,
      value: noiseVal,
      jumpId: 'qc-chk-browser_integrity',
    },
    {
      id: 'auto',
      layer: 'Browser Layer',
      name: 'Automation Signals (webdriver, etc.)',
      measured: autoMeasured,
      tone: autoTone,
      value: autoVal,
      jumpId: 'qc-chk-browser_integrity',
    },
    {
      id: 'tz',
      layer: 'Browser Layer',
      name: 'Timezone vs. Exit Alignment',
      measured: tzMeasured,
      tone: tzTone,
      value: tzVal,
      jumpId: 'qc-chk-locale_timezone',
    },
    {
      id: 'cn',
      layer: 'Browser Layer',
      name: 'Capped/0-pt Locales & Chinese Font/Currency Signals',
      measured: cnMeasured,
      tone: 'neutral',
      value: cnVal,
      note: 'Why 0 pts deducted: multilingual users, travelers, and overseas residents commonly have CJK fonts or locale settings installed, so these markers alone prove nothing. Measured transparently, never penalized.',
      jumpId: 'qc-chk-locale_timezone',
    },
    {
      id: 'ua',
      layer: 'Browser Layer',
      name: 'UA & OS Platform Consistency',
      measured: uaMeasured,
      tone: uaTone,
      value: uaVal,
      jumpId: 'qc-chk-browser_integrity',
    },
    {
      id: 'api_auth',
      layer: 'Service Layer',
      name: 'api.anthropic.com Direct Auth Probe',
      measured: apiMeasured,
      tone: apiTone,
      value: apiVal,
      jumpId: 'qc-eps-claude',
    },
    {
      id: 'reach',
      layer: 'Service Layer',
      name: '4-Domain Reachability & Latency',
      measured: reachMeasured,
      tone: reachTone,
      value: reachVal,
      jumpId: 'qc-eps-claude',
    },
  ];

  // ---- CLI / Mobile Layer (3 items, strict target-domain matching) ----
  const browserClaudeIp =
    verdict?.seenIp ?? verdict?.targetIp ?? report?.ip ?? null;
  const browserSiteIp = siteIp ?? cliLinkage?.browserIp ?? report?.ip ?? null;
  const browserClaudeCc =
    verdict?.seenCountry ?? report?.geo.primary.countryCode ?? null;

  const hasTermApiTrace = Boolean(cliDeep?.anthropicIp);
  const hasTermSiteOnly = !hasTermApiTrace && Boolean(cliLinkage?.cliIp);
  const termDone = hasTermApiTrace || hasTermSiteOnly;

  let termMatchTone: AiTone = 'neutral';
  let termMatchVal = '';
  let termShortHeadline = 'Not checked';
  let termDetailLine =
    'Terminal CLI and browser may route through different exits';

  if (hasTermApiTrace && cliDeep?.anthropicIp) {
    const apiIp = cliDeep.anthropicIp;
    const locCc = cliDeep.anthropicLoc?.trim().toUpperCase() || null;
    const locEn = locCc ? countryCodeToEnName(locCc) : null;
    const sameClaude = Boolean(browserClaudeIp && apiIp === browserClaudeIp);
    const sameLoc = Boolean(
      !sameClaude && locCc && browserClaudeCc && locCc === browserClaudeCc,
    );
    termMatchTone = !browserClaudeIp
      ? 'neutral'
      : sameClaude
        ? 'ok'
        : sameLoc
          ? 'warn'
          : 'bad';
    termMatchVal = !browserClaudeIp
      ? `CLI api.anthropic.com exit ${showIp(apiIp)}`
      : sameClaude
        ? `api.anthropic.com matches browser (${showIp(apiIp)})`
        : `Exit mismatch: CLI ${showIp(apiIp)}${locCc ? ` (${locCc})` : ''}, browser ${showIp(browserClaudeIp)}`;
    termShortHeadline = !browserClaudeIp
      ? `${locEn || locCc || 'Checked'} · API exit`
      : sameClaude
        ? `${locCc || browserClaudeCc || ''} · Matches browser`.replace(
            /^ · /,
            '',
          )
        : sameLoc
          ? `${locCc} · Same region, different IP`
          : `${locCc || 'Cross-exit'} · Exit mismatch`;
    termDetailLine = `api.anthropic.com exit ${showIp(apiIp)}${cliDeep.anthropicColo ? ` · ${cliDeep.anthropicColo}` : ''}`;
  } else if (hasTermSiteOnly && cliLinkage?.cliIp) {
    const cliSiteIp = cliLinkage.cliIp;
    const rel = cliLinkage.egressRelation;
    const sameSite =
      rel === 'exact' || Boolean(browserSiteIp && cliSiteIp === browserSiteIp);
    const dualStack = rel === 'dual_stack_same_asn';
    termMatchTone = sameSite ? 'ok' : dualStack ? 'warn' : 'bad';
    termMatchVal = sameSite
      ? `Site exit matches (${showIp(cliSiteIp)}) · api.anthropic.com unchecked`
      : dualStack
        ? `Same ASN dual-stack (${showIp(cliSiteIp)}) · api.anthropic.com unchecked`
        : `Site exit differs (${showIp(cliSiteIp)}) · api.anthropic.com unchecked`;
    termShortHeadline = sameSite
      ? 'Site exit matches (API unchecked)'
      : dualStack
        ? 'Same ASN dual-stack (v4/v6)'
        : 'Site exit differs';
    termDetailLine = `IPQC site exit ${showIp(cliSiteIp)} (minimal check skipped api.anthropic.com)`;
  }

  // Direct bypass check & proxy env variables (strictly factual, never assume TUN)
  const deepDone = Boolean(cliDeep);
  const directCn = cliDeep?.noproxyCountryCode === 'CN';
  const directMatchesBrowser = Boolean(
    cliDeep?.noproxyIp &&
      browserClaudeIp &&
      cliDeep.noproxyIp === browserClaudeIp,
  );
  const npMissing = cliDeep?.noProxyHasLocalhost === false;
  const baseNonOfficial = cliDeep?.baseUrlIsOfficial === false;
  const deepTone: AiTone = !deepDone
    ? 'neutral'
    : directCn || baseNonOfficial
      ? 'bad'
      : npMissing
        ? 'warn'
        : directMatchesBrowser
          ? 'ok'
          : 'neutral';
  const deepParts: string[] = [];
  if (cliDeep) {
    if (cliDeep.noproxyIp) {
      if (directCn) {
        deepParts.push(
          `Direct to IPQC fell back to China (${showIp(cliDeep.noproxyIp)})`,
        );
      } else if (directMatchesBrowser) {
        deepParts.push(
          `Direct to IPQC matches browser (${showIp(cliDeep.noproxyIp)})`,
        );
      } else {
        const place = cliDeep.noproxyCountryCode
          ? countryCodeToEnName(cliDeep.noproxyCountryCode)
          : safeAscii(cliDeep.noproxyCountryName) || null;
        deepParts.push(
          `Direct to IPQC observed ${showIp(cliDeep.noproxyIp)}${place ? ` (${place})` : ''}`,
        );
      }
    }
    if (
      cliDeep.noProxyHasLocalhost !== null &&
      cliDeep.noProxyHasLocalhost !== undefined
    ) {
      deepParts.push(
        cliDeep.noProxyHasLocalhost
          ? 'NO_PROXY includes localhost ✓'
          : 'NO_PROXY missing localhost',
      );
    }
    if (
      cliDeep.baseUrlIsOfficial !== null &&
      cliDeep.baseUrlIsOfficial !== undefined
    ) {
      deepParts.push(
        cliDeep.baseUrlIsOfficial
          ? 'API base URL official/default ✓'
          : 'Non-official API base URL ⚠',
      );
    }
  }

  // Mobile sync comparison (prefer ISO codes through countryCodeToEnName so zero CJK leaks)
  const hasMobileClaude = Boolean(mobileSync?.mobileClaudeIp);
  const mobileEffectiveIp =
    mobileSync?.mobileClaudeIp ?? mobileSync?.mobileIp ?? null;
  const mobileDone = Boolean(mobileEffectiveIp);
  const mobileTargetRefIp = hasMobileClaude ? browserClaudeIp : browserSiteIp;
  const mobileTargetRefCc = hasMobileClaude
    ? browserClaudeCc
    : (report?.geo.primary.countryCode ?? null);
  const rawMobileObsCc = hasMobileClaude
    ? (mobileSync?.mobileClaudeCountry ?? null)
    : (mobileSync?.mobileCountryCode ?? null);
  const mobileObsCc = rawMobileObsCc?.trim().toUpperCase() || null;
  const mobileObsPlace = mobileObsCc ? countryCodeToEnName(mobileObsCc) : null;

  let mobileTone: AiTone = 'neutral';
  let mobileShort = 'Not checked';
  let mobileDetailLine =
    'Scan QR code on your phone to run one check and sync back here';
  if (mobileDone && mobileEffectiveIp) {
    const exactSame = Boolean(
      mobileTargetRefIp && mobileEffectiveIp === mobileTargetRefIp,
    );
    const ccBothKnown = Boolean(mobileObsCc && mobileTargetRefCc);
    const sameCountry = ccBothKnown && mobileObsCc === mobileTargetRefCc;
    const diffCountry = ccBothKnown && mobileObsCc !== mobileTargetRefCc;

    if (exactSame) {
      mobileTone = 'ok';
      mobileShort = hasMobileClaude
        ? `${mobileObsPlace ? `${mobileObsPlace} · ` : ''}Matches desktop Claude`
        : `${mobileObsPlace ? `${mobileObsPlace} · ` : ''}Site exit matches`;
    } else if (sameCountry) {
      mobileTone = 'warn';
      mobileShort = `${mobileObsPlace ?? mobileObsCc} · Same region, different IP`;
    } else if (diffCountry) {
      mobileTone = 'bad';
      mobileShort = `${mobileObsPlace ?? mobileObsCc} · Cross-region vs. desktop`;
    } else {
      mobileTone = 'neutral';
      mobileShort = mobileObsPlace
        ? `${mobileObsPlace} · Mobile exit observed`
        : 'Synced · Region unknown';
    }
    mobileDetailLine = hasMobileClaude
      ? `Mobile claude.ai exit ${showIp(mobileEffectiveIp)} (assuming system-level tunnel)`
      : `Observed IPQC site exit ${showIp(mobileEffectiveIp)} (claude.ai trace unavailable)`;
  }

  const interactiveRows: EnInteractivePathCheckRow[] = [
    {
      id: 'term_match',
      name: 'Claude Code CLI Matches Browser Exit',
      done: termDone,
      tone: termMatchTone,
      value: termMatchVal,
      actionTarget: 'term',
      actionLabel: 'Run command',
    },
    {
      id: 'term_env',
      name: 'Terminal Proxy Vars & Direct Baseline',
      done: deepDone,
      tone: deepTone,
      value: deepParts.join(' · ') || 'Reported',
      actionTarget: 'term',
      actionLabel: 'Run command',
    },
    {
      id: 'mobile_match',
      name: 'Mobile App Exit',
      done: mobileDone,
      tone: mobileTone,
      value: mobileDone ? `${mobileShort} (${showIp(mobileEffectiveIp)})` : '',
      actionTarget: 'phone',
      actionLabel: 'Scan QR',
    },
  ];

  // ---- 3-Path Summary Cards ----
  const browserCc =
    verdict?.seenCountry ?? report?.geo.primary.countryCode ?? null;
  const browserCcLabel = browserCc
    ? `${countryCodeToEnName(browserCc)} (${browserCc})`
    : '';
  const browserHeadline = !report
    ? isScanning
      ? 'Checking...'
      : 'Unavailable'
    : verdict?.diagnostics?.routingConsistent === false
      ? `${browserCcLabel} · Split routing · ${sameExitEps.length}/${eps.length} shared`.replace(
          /^ · /,
          '',
        )
      : `${[browserCcLabel, shortNetLabelEn(report)].filter(Boolean).join(' · ')} · ${
          eps.length > 0
            ? `${reachableEps.length}/${eps.length} reachable`
            : 'Detected'
        }`;
  const browserDetail = !report
    ? 'Probing 4 core Claude domains in parallel'
    : verdict?.diagnostics?.routingConsistent === false
      ? 'Main IP and Claude domain exits differ; inspect the 4-domain probe table below'
      : eps.length > 0
        ? `${sameExitEps.length}/${eps.length} Claude domains share exit ${showIp(primaryClaudeIp)}`
        : `Current exit ${showIp(report.ip)}`;
  const browserTone: AiTone = !report
    ? 'neutral'
    : verdict?.status === 'unsupported' ||
        verdict?.diagnostics?.routingConsistent === false
      ? 'bad'
      : report.ipType === 'datacenter' || verdict?.status === 'risky'
        ? 'warn'
        : 'ok';

  const paths: ThreePathSummary = {
    browser: {
      tone: browserTone,
      headline: browserHeadline,
      detail: browserDetail,
    },
    terminal: {
      checked: termDone,
      tone: termMatchTone,
      headline: termShortHeadline,
      detail: termDetailLine,
    },
    mobile: {
      checked: mobileDone,
      tone: mobileTone,
      headline: mobileShort,
      detail: mobileDetailLine,
    },
    checkedCount: 1 + (termDone ? 1 : 0) + (mobileDone ? 1 : 0),
  };

  const autoMeasuredCount = autoRows.filter((r) => r.measured).length;
  const interactiveDoneCount = interactiveRows.filter((r) => r.done).length;
  const manualDoneCount = EN_CLAUDE_MANUAL_CHECKS.filter(
    (c) => manualChecks[c.id],
  ).length;
  const coverageTotal =
    autoRows.length + interactiveRows.length + EN_CLAUDE_MANUAL_CHECKS.length;
  const coverageDone =
    autoMeasuredCount + interactiveDoneCount + manualDoneCount;
  const issueCount =
    autoRows.filter((r) => r.tone === 'warn' || r.tone === 'bad').length +
    interactiveRows.filter(
      (r) => r.done && (r.tone === 'warn' || r.tone === 'bad'),
    ).length;

  return {
    autoRows,
    interactiveRows,
    manualDoneCount,
    autoMeasuredCount,
    interactiveDoneCount,
    coverageDone,
    coverageTotal,
    issueCount,
    paths,
  };
}

/* ============================================================================
 * 3. Transparent Read-Only Terminal Commands (Client-Only, Never in SSR HTML)
 * ========================================================================== */

export function buildEnTerminalDeepCommands(
  origin: string,
  token: string,
): EnTerminalCommands {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const isProdIpqc =
    cleanOrigin === 'https://ipqc.cc' || cleanOrigin.endsWith('.ipqc.cc');
  const v6Target = isProdIpqc
    ? 'https://v6.ipqc.cc/api/whoami?f=ip'
    : `${cleanOrigin}/api/whoami?f=ip`;
  const envBaseKey = ['ANTHROPIC', 'BASE', 'URL'].join('_');

  const ipqcCli = `npx -y github:bozhouDev/ipqc-cli --link ${token}`;

  const unix = [
    `# IPQC · Claude Code Read-Only Check (token ${token}, valid for 2 minutes)`,
    `# Strictly read-only: no config changes, no remote script download; stderr silenced to avoid printing proxy credentials; posts 5 sanitized fields only`,
    `T="${token}"`,
    `# 1. api.anthropic.com exit: extract only ip / loc / colo from trace`,
    `A=$(curl -s --max-time 6 https://api.anthropic.com/cdn-cgi/trace 2>/dev/null | grep -E '^(ip|loc|colo)=' | paste -sd'&' - || true)`,
    `# 2. Direct IPQC check: use --noproxy only against this site`,
    `B=$(curl -s --max-time 5 --noproxy '*' "${cleanOrigin}/api/whoami?f=ip" 2>/dev/null || true)`,
    `# 3. Terminal IPv6 exit (4s timeout, "none" if unavailable)`,
    `C=$(curl -s -6 --max-time 4 "${v6Target}" 2>/dev/null || echo none)`,
    `# 4. Proxy env var names only (never values)`,
    `D=$(printenv | cut -d= -f1 | grep -iE '^((https?|all|no)_proxy|${envBaseKey})$' | paste -sd, - || true)`,
    `# 5. Local boolean checks (strictly validates official hostname; never uploads raw values)`,
    `E1=$(printf '%s' "$NO_PROXY$no_proxy" | grep -qi localhost && echo 1 || echo 0)`,
    `E2=$(printf '%s' "$${envBaseKey}" | grep -qE '^$|^https://api\\.anthropic\\.com(:443)?(/.*)?$' && echo 1 || echo 0)`,
    `# Post the 5 sanitized fields back to this web session`,
    `curl -s -f -X POST "${cleanOrigin}/api/cli-session/$T" \\`,
    `  --data-urlencode "a=$A" --data-urlencode "b=$B" --data-urlencode "c=$C" \\`,
    `  --data-urlencode "d=$D" --data "e1=$E1&e2=$E2" 2>/dev/null || echo "Sync failed: check network connectivity or whether the token expired"`,
  ].join('\n');

  const powershell = [
    `# IPQC · Claude Code Read-Only Check (PowerShell 7+ · token ${token}, valid for 2 minutes)`,
    `# Strictly read-only: no config changes, no remote script download; fixed error message avoids leaking proxy credentials`,
    `$T = '${token}'`,
    `# 1. api.anthropic.com exit: extract only ip / loc / colo`,
    `try { $A = ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 6 https://api.anthropic.com/cdn-cgi/trace).Content -split "\`n" | Where-Object { $_ -match '^(ip|loc|colo)=' }) -join '&' } catch { $A = '' }`,
    `# 2. Direct IPQC check: use -NoProxy only against this site`,
    `try { $B = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -NoProxy "${cleanOrigin}/api/whoami?f=ip").Content.Trim() } catch { $B = '' }`,
    `# 3. Terminal IPv6 exit`,
    `try { $C = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 4 "${v6Target}").Content.Trim() } catch { $C = 'none' }`,
    `# 4. Proxy env var names only (never values)`,
    `$D = (Get-ChildItem Env: | Where-Object { $_.Name -match '^((https?|all|no)_proxy|${envBaseKey})$' }).Name -join ','`,
    `# 5. Local boolean checks (strictly validates official hostname)`,
    `$E1 = [int]("$env:NO_PROXY" -match 'localhost')`,
    `$E2 = [int]([string]::IsNullOrEmpty($env:${envBaseKey}) -or ($env:${envBaseKey} -match '^https://api\\.anthropic\\.com(:443)?(/.*)?$'))`,
    `# Post back to this web session`,
    `try { Invoke-RestMethod -Method Post "${cleanOrigin}/api/cli-session/$T" -Body @{a=$A;b=$B;c=$C;d=$D;e1=$E1;e2=$E2} | Out-Null; Write-Output 'IPQC terminal read-only check synced to web page.' } catch { Write-Output 'Sync failed: check network connectivity or whether the token expired' }`,
  ].join('\n');

  const simpleCurl = `curl -s "${cleanOrigin}/api/cli-text?lang=en&t=${token}"`;

  const claudeCodePrompt = buildEnClaudeCodePrompt(
    { ipqcCli, unix, powershell, simpleCurl },
    'deep',
    'unix',
  );

  return { ipqcCli, unix, powershell, simpleCurl, claudeCodePrompt };
}

/* ============================================================================
 * 4. 100% Local Error Matcher (Zero Upload, 6 Error Classes + Free-Form Paste)
 * ========================================================================== */

export const EN_ERROR_PRESETS: readonly EnErrorPresetChip[] = [
  {
    id: '403',
    label: 'HTTP 403 Error',
    domId: 'triage-403',
    triageSymptom: '403',
    sampleText:
      'HTTP 403 Forbidden\n{"error":{"type":"forbidden","message":"Request not allowed"}}',
  },
  {
    id: 'captcha',
    label: 'Repeated CAPTCHA',
    domId: 'triage-captcha',
    triageSymptom: 'captcha',
    sampleText:
      'Cloudflare Turnstile: Verify you are human (challenge loop / error 1020)',
  },
  {
    id: 'cli',
    label: 'Claude Code Error',
    domId: 'triage-cli',
    triageSymptom: 'cli',
    sampleText:
      'Claude Code CLI: Unable to connect to api.anthropic.com (ECONNRESET / fetch failed)',
  },
  {
    id: '429',
    label: '429 Rate Limit',
    sampleText:
      'Error 429: You have reached your message limit. Your limit will reset later.',
  },
  {
    id: 'oauth',
    label: 'OAuth Callback Stuck',
    sampleText:
      'OAuth error: callback did not complete — failed to connect to localhost:54545 (ECONNREFUSED 127.0.0.1)',
  },
  {
    id: 'disabled',
    label: 'Account Disabled Notice',
    sampleText:
      'Your account has been disabled after an automatic review of your recent activities.',
  },
];

type MatchableStatusView =
  | EnClaudeStatusView
  | EnOfficialStatusSummary
  | DerivedClaudeStatusView
  | null
  | undefined;

const OFFICIAL_COMPONENT_STATUS_EN: Record<
  string,
  { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' }
> = {
  operational: { label: 'Operational', tone: 'ok' },
  degraded_performance: { label: 'Degraded Performance', tone: 'warn' },
  partial_outage: { label: 'Partial Outage', tone: 'bad' },
  major_outage: { label: 'Major Outage', tone: 'bad' },
  under_maintenance: { label: 'Under Maintenance', tone: 'info' },
};

const SYMPTOM_COMPONENT_RE: Record<'403' | 'captcha' | 'cli', RegExp> = {
  '403': /claude\.ai|claude\s*api|\bapi\b/i,
  captcha: /claude\.ai/i,
  cli: /claude\.ai|claude\s*code|claude\s*api|\bapi\b/i,
};

function resolveOfficialSummaryEn(
  symptom: '403' | 'captcha' | 'cli' | null,
  statusView: MatchableStatusView,
  statusLoading: boolean,
): { officialTone: AiTone; officialText: string } {
  if (statusLoading || !statusView) {
    return {
      officialTone: 'neutral',
      officialText: statusLoading
        ? 'Checking official Claude status...'
        : 'Official status unavailable — check status.claude.com',
    };
  }
  if (statusView.isUnavailable) {
    return {
      officialTone: 'neutral',
      officialText: 'Official status unavailable — check status.claude.com',
    };
  }

  const baseTone: AiTone =
    statusView.tone === 'ok'
      ? 'ok'
      : statusView.tone === 'bad'
        ? 'bad'
        : 'warn';
  const safeBadge =
    safeAscii(statusView.badgeLabel) ||
    (baseTone === 'ok'
      ? 'Operational'
      : baseTone === 'bad'
        ? 'Outage'
        : 'Degraded');

  if (symptom) {
    const rawComponents =
      'components' in statusView
        ? statusView.components
        : 'displayComponents' in statusView
          ? statusView.displayComponents
          : [];
    const matched = rawComponents.filter((c) =>
      SYMPTOM_COMPONENT_RE[symptom].test(c.name),
    );
    if (matched.length > 0) {
      const normalized = matched.map((c) => {
        const meta = OFFICIAL_COMPONENT_STATUS_EN[c.status];
        return {
          name: c.name,
          label: meta?.label ?? (safeAscii(c.statusLabel) || c.status),
          tone: meta?.tone ?? 'neutral',
          known: Boolean(meta) && c.knownStatus,
        };
      });
      const abnormal = normalized.filter(
        (c) => c.tone === 'bad' || c.tone === 'warn',
      );
      const maint = normalized.filter((c) => c.tone === 'info');
      const unknown = normalized.filter((c) => !c.known || c.tone === 'neutral');
      if (abnormal.length > 0) {
        return {
          officialTone: abnormal.some((c) => c.tone === 'bad') ? 'bad' : 'warn',
          officialText: abnormal.map((c) => `${c.name}: ${c.label}`).join('; '),
        };
      }
      if (maint.length > 0) {
        return {
          officialTone: 'warn',
          officialText: maint.map((c) => `${c.name}: ${c.label}`).join('; '),
        };
      }
      if (unknown.length > 0) {
        return {
          officialTone: 'neutral',
          officialText: unknown.map((c) => `${c.name}: ${c.label}`).join('; '),
        };
      }
      return {
        officialTone: 'ok',
        officialText: `${normalized.map((c) => c.name).join(', ')} Operational`,
      };
    }
  }

  return {
    officialTone: baseTone,
    officialText: `Official Claude Status · ${safeBadge}`,
  };
}

function buildEnErrorSignals(
  symptom: '403' | 'captcha' | 'cli',
  ctx: {
    phase: 'loading' | 'ready' | 'error';
    isScanning: boolean;
    assessment: AiEnvironmentAssessment | null;
    verdict: PlatformVerdict | null;
    report: IpReport | null;
    cliDeep: CliDeepReport | null | undefined;
    maskIp: boolean;
  },
): MatchedErrorSignal[] {
  const scanComplete =
    ctx.phase !== 'error' &&
    !ctx.isScanning &&
    ctx.phase !== 'loading' &&
    Boolean(ctx.assessment);

  const checks = new Map((ctx.assessment?.checks ?? []).map((c) => [c.key, c]));
  const exitCc =
    ctx.verdict?.seenCountry ?? ctx.report?.geo.primary.countryCode ?? null;
  const exitCountry = exitCc
    ? `${countryCodeToEnName(exitCc)} (${exitCc})`
    : 'Unknown';

  const signals: MatchedErrorSignal[] = [];

  if (!scanComplete) {
    return signals;
  }

  const regionChk = checks.get('region');
  const ipChk = checks.get('ip_reputation');
  const routingChk = checks.get('routing_parity');
  const browserChk = checks.get('browser_integrity');
  const stabChk = checks.get('ip_stability');
  const dnsChk = checks.get('dns_leak');
  const webrtcChk = checks.get('webrtc_leak');
  const v6Chk = checks.get('ipv6_stack');

  if (symptom === '403') {
    if (regionChk) {
      signals.push({
        label: 'Region Support',
        value:
          regionChk.status === 'fail'
            ? `${exitCountry} · Unsupported`
            : regionChk.status === 'warn'
              ? `${exitCountry} · HTTP ${ctx.verdict?.apiHttpStatus ?? 403} Rejected`
              : regionChk.status === 'pass'
                ? `${exitCountry} · Supported`
                : `${exitCountry} · Pending`,
        tone: checkStatusToTone(regionChk.status),
        jumpId: 'qc-chk-region',
      });
    }
    const eps = ctx.verdict?.endpoints ?? [];
    const okEps = eps.filter((e) => e.reachable);
    const badEp = eps.find((e) => e.status === 'restricted' || e.status === 'blocked');
    signals.push({
      label: 'API & Web Reach',
      value: badEp
        ? `${badEp.host} HTTP ${badEp.httpStatus ?? 403}`
        : eps.length > 0
          ? `${okEps.length}/${eps.length} domains reachable`
          : ctx.verdict?.apiProbeStatus === 'pass'
            ? `HTTP ${ctx.verdict.apiHttpStatus ?? 401} (auth layer reached)`
            : 'Unmeasured',
      tone: badEp
        ? 'bad'
        : eps.length > 0 && okEps.length === eps.length
          ? 'ok'
          : ctx.verdict?.apiProbeStatus === 'pass'
            ? 'ok'
            : 'neutral',
      jumpId: 'qc-eps-claude',
    });
    if (ipChk) {
      const netLabel = ctx.report
        ? formatIpTypeEn(ctx.report.ipType, ctx.report.ipTypeLabel)
        : 'IP reputation';
      signals.push({
        label: 'IP Purity & Type',
        value:
          ipChk.status === 'pass'
            ? `${netLabel} · Clean`
            : ipChk.status === 'fail'
              ? `${netLabel} · High-risk signals`
              : `${netLabel} · Caution`,
        tone: checkStatusToTone(ipChk.status),
        jumpId: 'qc-chk-ip_reputation',
      });
    }
    if (routingChk) {
      signals.push({
        label: 'Routing Parity',
        value:
          routingChk.status === 'fail'
            ? 'Cross-country split detected'
            : routingChk.status === 'warn'
              ? 'Multi-IP split detected'
              : 'Routing aligned',
        tone: checkStatusToTone(routingChk.status),
        jumpId: 'qc-chk-routing_parity',
      });
    }
    return signals;
  }

  if (symptom === 'captcha') {
    if (ipChk) {
      const netLabel = ctx.report
        ? formatIpTypeEn(ctx.report.ipType, ctx.report.ipTypeLabel)
        : 'IP reputation';
      signals.push({
        label: 'IP Purity & Type',
        value:
          ipChk.status === 'pass'
            ? `${netLabel} · Clean`
            : `${netLabel} · ${ipChk.status === 'fail' ? 'High-risk' : 'Shared / Caution'}`,
        tone: checkStatusToTone(ipChk.status),
        jumpId: 'qc-chk-ip_reputation',
      });
    }
    if (browserChk) {
      signals.push({
        label: 'Browser Signals',
        value:
          browserChk.status === 'pass'
            ? 'Runtime consistent'
            : 'Runtime mismatch or automation flag',
        tone: checkStatusToTone(browserChk.status),
        jumpId: 'qc-chk-browser_integrity',
      });
    }
    if (stabChk) {
      signals.push({
        label: '7-Day Exit Stability',
        value:
          stabChk.status === 'fail'
            ? 'Frequent exit switching'
            : stabChk.status === 'warn'
              ? 'Moderate exit drift'
              : 'Steady exit history',
        tone: checkStatusToTone(stabChk.status),
        jumpId: 'qc-chk-ip_stability',
      });
    }
    if (webrtcChk || dnsChk) {
      const hasLeak =
        webrtcChk?.status === 'fail' ||
        dnsChk?.status === 'fail' ||
        dnsChk?.status === 'warn';
      signals.push({
        label: 'Transport Leaks',
        value:
          webrtcChk?.status === 'fail'
            ? 'Foreign WebRTC STUN leak detected'
            : dnsChk?.status === 'fail' || dnsChk?.status === 'warn'
              ? 'Cross-region DNS leak detected'
              : 'No cross-border DNS/WebRTC leak',
        tone: hasLeak ? 'bad' : 'ok',
        jumpId:
          dnsChk?.status === 'fail' || dnsChk?.status === 'warn'
            ? 'qc-chk-dns_leak'
            : 'qc-chk-webrtc_leak',
      });
    }
    return signals;
  }

  // symptom === 'cli' (Route Split + TUN/Direct + DNS/IPv6 + ANTHROPIC_BASE_URL)
  const browserClaudeIp =
    ctx.verdict?.seenIp ?? ctx.verdict?.targetIp ?? ctx.report?.ip ?? null;
  if (ctx.cliDeep?.anthropicIp) {
    const apiIp = ctx.cliDeep.anthropicIp;
    const same = Boolean(browserClaudeIp && apiIp === browserClaudeIp);
    signals.push({
      label: 'CLI api.anthropic.com Exit',
      value: same
        ? `Matches browser (${formatDisplayIp(apiIp, ctx.maskIp)})`
        : `Differs from browser (${formatDisplayIp(apiIp, ctx.maskIp)})`,
      tone: !browserClaudeIp ? 'neutral' : same ? 'ok' : 'bad',
      actionTab: 'paths',
    });
  } else {
    signals.push({
      label: 'Terminal Exit',
      value: 'Not verified — run read-only check under 3-Path Sync',
      tone: 'neutral',
      actionTab: 'paths',
    });
  }

  const apiEp = ctx.verdict?.endpoints?.find(
    (e) => e.host === 'api.anthropic.com',
  );
  signals.push({
    label: 'api.anthropic.com',
    value:
      ctx.verdict?.apiProbeStatus === 'pass'
        ? `HTTP ${ctx.verdict.apiHttpStatus ?? 401} · Auth layer reached`
        : apiEp?.httpStatus
          ? `HTTP ${apiEp.httpStatus}`
          : 'Unmeasured',
    tone:
      ctx.verdict?.apiProbeStatus === 'pass'
        ? 'ok'
        : ctx.verdict?.apiProbeStatus === 'restricted' ||
            ctx.verdict?.apiProbeStatus === 'blocked'
          ? 'bad'
          : 'neutral',
    jumpId: 'qc-eps-claude',
  });

  if (routingChk) {
    signals.push({
      label: '4-Domain Routing',
      value:
        routingChk.status === 'fail'
          ? 'Cross-country split routing'
          : routingChk.status === 'warn'
            ? 'Multi-IP split routing'
            : 'All checked domains aligned',
      tone: checkStatusToTone(routingChk.status),
      jumpId: 'qc-chk-routing_parity',
    });
  }

  if (ctx.cliDeep?.noproxyIp) {
    const directCn = ctx.cliDeep.noproxyCountryCode === 'CN';
    signals.push({
      label: 'Direct Bypass Check',
      value: directCn
        ? `Fell back to China (${formatDisplayIp(ctx.cliDeep.noproxyIp, ctx.maskIp)})`
        : `Observed ${formatDisplayIp(ctx.cliDeep.noproxyIp, ctx.maskIp)}`,
      tone: directCn ? 'bad' : 'neutral',
      actionTab: 'paths',
    });
  }

  if (ctx.cliDeep?.baseUrlIsOfficial === false) {
    signals.push({
      label: 'ANTHROPIC_BASE_URL',
      value: 'Non-official endpoint override detected',
      tone: 'bad',
      actionTab: 'paths',
    });
  }

  if (
    v6Chk &&
    (v6Chk.status === 'fail' || v6Chk.status === 'warn' || ctx.cliDeep?.cliIpv6)
  ) {
    signals.push({
      label: 'IPv6 Dual-Stack',
      value: ctx.cliDeep?.cliIpv6
        ? `CLI IPv6 observed (${formatDisplayIp(ctx.cliDeep.cliIpv6, ctx.maskIp)})`
        : v6Chk.status === 'fail'
          ? 'Cross-country IPv6 split'
          : 'Active international IPv6 dual-stack',
      tone: v6Chk.status === 'fail' ? 'bad' : 'warn',
      jumpId: 'qc-chk-ipv6_stack',
    });
  }

  if (dnsChk && (dnsChk.status === 'fail' || dnsChk.status === 'warn')) {
    signals.push({
      label: 'DNS Resolver',
      value:
        dnsChk.status === 'fail'
          ? 'Unsupported-region DNS leak'
          : 'Cross-region recursive DNS',
      tone: checkStatusToTone(dnsChk.status),
      jumpId: 'qc-chk-dns_leak',
    });
  }

  return signals;
}

export function matchClaudeErrorsLocallyEn(
  rawText: string,
  ctx: {
    phase: 'loading' | 'ready' | 'error';
    isScanning: boolean;
    view?: EnClaudeViewModel | AiPageView | null;
    assessment: AiEnvironmentAssessment | null;
    verdict: PlatformVerdict | null;
    report: IpReport | null;
    statusView: MatchableStatusView;
    statusLoading: boolean;
    cliDeep: CliDeepReport | null | undefined;
    maskIp: boolean;
  },
): MatchedErrorCard[] {
  const txt = rawText.trim();
  if (!txt) return [];

  const baseOfficial = resolveOfficialSummaryEn(
    null,
    ctx.statusView,
    ctx.statusLoading,
  );

  const scanEmptyNote =
    ctx.isScanning || ctx.phase === 'loading'
      ? 'Live scan is still running; measured signals will populate once complete...'
      : ctx.phase === 'error'
        ? 'Could not detect public exit IP on this browser; verify connectivity and re-test.'
        : undefined;

  const results: MatchedErrorCard[] = [];

  // 1. Account Disabled / Suspended
  if (
    /disabled|suspended|deactivated|account has been|banned/i.test(txt)
  ) {
    results.push({
      id: 'disabled',
      title: 'Account Restricted or Disabled',
      layer: 'Account Layer (outside network telemetry)',
      officialTone: baseOfficial.officialTone,
      officialText: baseOfficial.officialText,
      signals: [],
      emptySignalNote:
        'IPQC inspects network and browser transport signals only; it cannot diagnose account standing or reverse account suspension by switching exit IPs.',
      links: [
        {
          label: 'Anthropic Help Center · Account Appeals',
          href: 'https://support.claude.com/',
          external: true,
        },
        { label: 'Diagnostic Methodology & Layers', href: '/en/claude#guide' },
      ],
      boundaryNote:
        'Use official Anthropic support channels only; never share account credentials with third-party appeal or recovery services.',
    });
  }

  // 2. 401 / 403 Access Denied
  if (
    /\b40[13]\b|forbidden|not available in your (country|region)|unsupported.?(country|region)|request not allowed/i.test(
      txt,
    )
  ) {
    const off = resolveOfficialSummaryEn(
      '403',
      ctx.statusView,
      ctx.statusLoading,
    );
    const signals = buildEnErrorSignals('403', ctx);
    results.push({
      id: 'region403',
      title: 'HTTP 401 / 403 Access Denied',
      layer: 'Region / Egress Layer (inspect response body)',
      officialTone: off.officialTone,
      officialText: off.officialText,
      signals,
      emptySignalNote: signals.length === 0 ? scanEmptyNote : undefined,
      links: [
        {
          label: 'Anthropic Supported Regions',
          href: 'https://www.anthropic.com/legal/supported-regions',
          external: true,
        },
        {
          label: 'Official Claude Status',
          href: 'https://status.claude.com',
          external: true,
        },
        { label: 'Diagnostic Methodology & Layers', href: '/en/claude#guide' },
      ],
      boundaryNote:
        'HTTP 401/403 must be read alongside the response payload: unsupported region, organization permissions, and invalid tokens point to distinct layers—do not infer an entire ASN ban from status code alone.',
    });
  }

  // 3. 429 Usage / Rate Limit (Reverse Triage)
  if (
    /\b429\b|rate.?limit|message limit|usage limit|too many requests/i.test(
      txt,
    )
  ) {
    results.push({
      id: 'limit429',
      title: '429 Usage or Rate Limit',
      layer: 'Quota Layer (independent of network IP)',
      officialTone: baseOfficial.officialTone,
      officialText: baseOfficial.officialText,
      signals: [],
      emptySignalNote:
        'Reverse triage: 429 / message limit errors come from account plan quota or API rate limits; switching exit IPs will not increase quota.',
      links: [
        {
          label: 'Anthropic Usage & Plan Limits',
          href: 'https://support.claude.com/',
          external: true,
        },
        { label: 'Evidence & Layer Basis', href: '/en/claude#faq-basis' },
      ],
      boundaryNote:
        'Do not rotate exit IPs for 429 errors; unnecessary IP switching only introduces exit drift.',
    });
  }

  // 4. OAuth Local Callback Failure
  if (
    /oauth|localhost|callback|redirect_uri|127\.0\.0\.1|econnrefused/i.test(
      txt,
    )
  ) {
    const npStatus = ctx.cliDeep?.noProxyHasLocalhost;
    results.push({
      id: 'oauth',
      title: 'OAuth Local Callback Failure',
      layer: 'Local Loopback (localhost) Layer',
      officialTone: baseOfficial.officialTone,
      officialText: baseOfficial.officialText,
      signals: [
        npStatus === true
          ? {
              label: 'Terminal NO_PROXY',
              value: 'Includes localhost (reported from CLI)',
              tone: 'ok',
            }
          : npStatus === false
            ? {
                label: 'Terminal NO_PROXY',
                value:
                  'Missing localhost — may intercept local OAuth callback',
                tone: 'warn',
                actionTab: 'paths',
              }
            : {
                label: 'Terminal NO_PROXY',
                value:
                  'Not verified yet — run read-only check under 3-Path Sync',
                tone: 'neutral',
                actionTab: 'paths',
              },
      ],
      links: [
        {
          label: 'Claude Code Official Docs',
          href: 'https://docs.anthropic.com/',
          external: true,
        },
        {
          label: 'Anthropic Help Center',
          href: 'https://support.claude.com/',
          external: true,
        },
      ],
      boundaryNote:
        'OAuth login callbacks depend on local 127.0.0.1 / localhost loopback communication and are normally unrelated to public exit IP quality.',
    });
  }

  // 5. CAPTCHA / Cloudflare Turnstile / Error 1020
  if (
    /captcha|challenge|verify you are human|turnstile|\b1020\b|cloudflare/i.test(
      txt,
    )
  ) {
    const off = resolveOfficialSummaryEn(
      'captcha',
      ctx.statusView,
      ctx.statusLoading,
    );
    const extraSignals = buildEnErrorSignals('captcha', ctx);
    if (ctx.report?.neighbor && ctx.report.neighbor.level !== 'unknown') {
      extraSignals.push({
        label: '/24 Neighbor Flags',
        value: `${ctx.report.neighbor.flaggedCount} flagged`,
        tone:
          ctx.report.neighbor.flaggedCount === 0
            ? 'ok'
            : ctx.report.neighbor.flaggedCount <= 3
              ? 'warn'
              : 'bad',
      });
    }
    results.push({
      id: 'captcha',
      title: 'CAPTCHA / Edge Challenge Loop',
      layer: 'Edge Reputation & Browser Signal Layer',
      officialTone: off.officialTone,
      officialText: off.officialText,
      signals: extraSignals,
      emptySignalNote: extraSignals.length === 0 ? scanEmptyNote : undefined,
      links: [
        {
          label: 'Official Claude Status',
          href: 'https://status.claude.com',
          external: true,
        },
        {
          label: 'Anthropic Help Center',
          href: 'https://support.claude.com/',
          external: true,
        },
        { label: 'Evidence & Layer Basis', href: '/en/claude#faq-basis' },
      ],
      boundaryNote:
        'Shared hosting subnets, /24 neighbor flags, random-noise fingerprint extensions, or frequent exit switching can raise challenge frequency; exact thresholds are set by the edge provider.',
    });
  }

  // 6. Claude Code / Terminal Connection Error
  if (
    /claude.?code|econnreset|etimedout|fetch failed|unable to connect|proxy|\bcli\b/i.test(
      txt,
    )
  ) {
    const off = resolveOfficialSummaryEn(
      'cli',
      ctx.statusView,
      ctx.statusLoading,
    );
    const signals = buildEnErrorSignals('cli', ctx);
    results.push({
      id: 'cli',
      title: 'Claude Code CLI Connection Failure',
      layer: 'Terminal Routing, Proxy Env & API Reach Layer',
      officialTone: off.officialTone,
      officialText: off.officialText,
      signals,
      emptySignalNote: signals.length === 0 ? scanEmptyNote : undefined,
      links: [
        {
          label: 'Official Claude Status',
          href: 'https://status.claude.com',
          external: true,
        },
        {
          label: 'Claude Code Official Docs',
          href: 'https://docs.anthropic.com/',
          external: true,
        },
        { label: 'Evidence & Layer Basis', href: '/en/claude#faq-basis' },
      ],
      boundaryNote:
        'Browsers and terminal processes often take different exits; switch to 3-Path Sync to run a read-only check comparing api.anthropic.com egress, DNS/IPv6, direct fallback, and proxy variable names.',
    });
  }

  return results;
}
