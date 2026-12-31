/**
 * Meta Muse scenario assessment rules, 4-symptom triage table, and public types.
 * Pure constants and types only — no React, DOM, network, clock reads, or side effects.
 * All weights reflect IPQC's documented checklist rules (not platform-calibrated probabilities).
 */
import { createGaugeScale, type GaugeScale } from '@/lib/purity/gauge';
import type { classifyDualIsp } from '@/lib/ai-page/view-model';
import type { LocalFingerprintSnapshot } from '@/lib/probes/fingerprint-profile';
import type { SplitRoutingAssessment } from '@/lib/probes/split-routing';
import type { summarizeLists } from '@/lib/tools/address';
import type {
  DnsLeakReport,
  EgressReport,
  EnvironmentReport,
  IpReport,
  ResidentialEvaluationResult,
  WebRtcReport,
  BrowserAuthenticitySignals,
} from '@/types/ipqc';
import type { MuseFaviconProbeResult } from './probe';
import type {
  MuseCountryCheck,
  MuseLookupRegionSelection,
  MuseSelfRegionSelection,
  MuseZoneCheck,
} from './regions';

export type MuseTone = 'ok' | 'warn' | 'bad' | 'neutral';
export type MuseSeverity = 'hard' | 'review' | 'info';
export type MuseTier = 0 | 1 | 2 | 3 | 4;

export type MuseGroup =
  | 'access'
  | 'region'
  | 'origin'
  | 'reputation'
  | 'neighbors'
  | 'locale'
  | 'routing'
  | 'clock'
  | 'integrity'
  | 'reach';

export type MuseCode =
  | 'tor'
  | 'proxy'
  | 'pool'
  | 'vpnExit'
  | 'vpnLabel'
  | 'vpnHost'
  | 'tunnel'
  | 'relay'
  | 'sublet'
  | 'vps'
  | 'cloud'
  | 'gateFail'
  | 'institution'
  | 'mobile'
  | 'accessUnknown'
  | 'accessOk'
  | 'hint'
  | 'regionUnsupported'
  | 'targetDiff'
  | 'regionOpen'
  | 'regionUnknown'
  | 'geoSplit'
  | 'broadcast'
  | 'city'
  | 'native'
  | 'geoUnknown'
  | 'drop'
  | 'multiAbuse'
  | 'abuse'
  | 'weakList'
  | 'pbl'
  | 'policy'
  | 'noHits'
  | 'listsUnknown'
  | 'heavy'
  | 'elevated'
  | 'low'
  | 'none'
  | 'neighborsUnknown'
  | 'v6na'
  | 'asnContext'
  | 'tzExact'
  | 'tzNear'
  | 'tzDiff'
  | 'tzFar'
  | 'tzUnknown'
  | 'lang'
  | 'rtc'
  | 'v6'
  | 'dnsAll'
  | 'dnsMixed'
  | 'dnsOther'
  | 'splitOk'
  | 'unproven'
  | 'clockGap'
  | 'driver'
  | 'headless'
  | 'iframe'
  | 'platform'
  | 'museReachable'
  | 'museSlow'
  | 'museTimeout'
  | 'musePending'
  | 'clear';

export type MuseAction =
  | 'copy'
  | 'rdap'
  | 'access'
  | 'region'
  | 'selectRegion'
  | 'origin'
  | 'lists'
  | 'neighbors'
  | 'zone'
  | 'language'
  | 'rtc'
  | 'dns'
  | 'v6'
  | 'clock'
  | 'integrity'
  | 'reach'
  | 'retest'
  | 'other'
  | 'terms';

export type MuseScope = 'ip' | 'local';

export type MuseSource =
  | 'network'
  | 'gates'
  | 'dual'
  | 'anonymous'
  | 'registry'
  | 'geo'
  | 'live'
  | 'offline'
  | 'neighbor'
  | 'asn'
  | 'selection'
  | 'zone'
  | 'language'
  | 'webrtc'
  | 'dns'
  | 'ipv6'
  | 'clock'
  | 'browser'
  | 'favicon';

export interface MuseCommonInput {
  report: Readonly<IpReport>;
  residential: ResidentialEvaluationResult;
  dual: ReturnType<typeof classifyDualIsp>;
  lists: ReturnType<typeof summarizeLists>;
  pblCount: number;
  atMs: number;
  rdap: 'idle' | 'pending' | 'done' | 'failed';
}

export interface MuseLocalInput {
  egress: EgressReport | null;
  webrtc: WebRtcReport | null;
  dns: DnsLeakReport | null;
  environment: EnvironmentReport | null;
  split: SplitRoutingAssessment | null;
  fp: {
    locale: Pick<
      LocalFingerprintSnapshot['locale'],
      'timezone' | 'languages' | 'dateOffsetMinutes' | 'intlOffsetMinutes'
    >;
    browserSignals: Pick<
      BrowserAuthenticitySignals,
      'webdriver' | 'headlessHints' | 'platformConsistency'
    >;
    integrity: Pick<LocalFingerprintSnapshot['integrity'], 'iframeTamperDetected'>;
  } | null;
  fpState: 'pending' | 'done' | 'failed';
  scanDone: boolean;
  museProbe: MuseFaviconProbeResult | null;
}

export type MuseSelfInput = MuseCommonInput & {
  mode: 'self';
  selection: MuseSelfRegionSelection;
  local: MuseLocalInput;
};

export type MuseLookupInput = MuseCommonInput & {
  mode: 'lookup';
  selection: MuseLookupRegionSelection;
  local?: never;
};

export type MuseInput = MuseSelfInput | MuseLookupInput;

export interface MuseRule {
  code: MuseCode;
  group: MuseGroup;
  scope: MuseScope;
  severity: MuseSeverity;
  tone: MuseTone;
  delta: number;
  cap: number | null;
  action: MuseAction | null;
  order: number;
}

export interface MuseLine extends MuseRule {
  sources: readonly MuseSource[];
  observation: Partial<
    Record<
      | 'n'
      | 'hi'
      | 'answered'
      | 'failed'
      | 'ms'
      | 'warmMs'
      | 'minutes'
      | 'pass'
      | 'fail'
      | 'unknown'
      | 'live'
      | 'offline'
      | 'familyMismatch',
      number
    >
  >;
  disposition: 'counted' | 'note' | 'merged' | 'exempt' | 'unavailable';
  mergedInto: MuseCode | null;
  suspendReason?: 'clock' | 'geo_split' | 'location_uncertain' | null;
  effectiveDelta: number;
  effectiveCap: number | null;
}

export type MuseFactKey =
  | 'residence'
  | 'dual'
  | 'region'
  | 'origin'
  | 'lists'
  | 'neighbors'
  | 'route'
  | 'integrity'
  | 'reach';

export type MuseAnchor =
  | 'ms-access'
  | 'ms-origin'
  | 'ms-lists'
  | 'ms-neighbors'
  | 'ms-region'
  | 'ms-route'
  | 'ms-locale-panel'
  | 'ms-reach'
  | 'ms-bill';

export interface MuseFact {
  key: MuseFactKey;
  tone: MuseTone;
  anchor: MuseAnchor;
  codes: readonly MuseCode[];
}

export type MuseSixFacts = readonly [
  MuseFact,
  MuseFact,
  MuseFact,
  MuseFact,
  MuseFact,
  MuseFact,
];

export interface MuseStep {
  action: MuseAction;
  cause: MuseCode | null;
  severity: MuseSeverity;
  scope: MuseScope;
  anchor: MuseAnchor | null;
}

export interface MuseResult {
  status: 'pending' | 'insufficient' | 'partial' | 'complete';
  cause:
    | 'scanning'
    | 'rdap'
    | 'private'
    | 'sources'
    | 'network'
    | 'reputation'
    | 'local'
    | 'infrastructure'
    | null;
  base: 100;
  subtotal: number | null;
  ruleCap: number | null;
  appliedCap: number | null;
  limiting: readonly MuseCode[];
  score: number | null;
  tier: MuseTier | null;
  purity: number | null;
  hard: readonly MuseCode[];
  reviews: readonly MuseCode[];
  missing: readonly MuseSource[];
  lines: readonly MuseLine[];
  facts: MuseSixFacts;
  steps: readonly MuseStep[];
  canStop: boolean;
}

export type MuseLookupResult = MuseResult & {
  mode: 'lookup';
  selection: MuseLookupRegionSelection;
  country: MuseCountryCheck;
  zone?: never;
};

export type MuseSelfResult = MuseResult & {
  mode: 'self';
  selection: MuseSelfRegionSelection;
  country: MuseCountryCheck;
  zone: MuseZoneCheck;
};

export type MuseAssessment = MuseLookupResult | MuseSelfResult;

export interface MuseTierMeta {
  tier: MuseTier;
  min: number;
  max: number;
  hi: number;
  range: string;
  zh: string;
  zhShort: string;
  slot: 1 | 2 | 3 | 4 | 6;
}

export const MUSE_GAUGE_TIERS: readonly MuseTierMeta[] = [
  { tier: 0, min: 0, max: 24, hi: 25, range: '0–24', zh: '优先排查', zhShort: '排查', slot: 1 },
  { tier: 1, min: 25, max: 49, hi: 50, range: '25–49', zh: '与用途冲突', zhShort: '有冲突', slot: 2 },
  { tier: 2, min: 50, max: 69, hi: 70, range: '50–69', zh: '需要复核', zhShort: '待复核', slot: 3 },
  { tier: 3, min: 70, max: 89, hi: 90, range: '70–89', zh: '有差异', zhShort: '有差异', slot: 4 },
  { tier: 4, min: 90, max: 100, hi: 100, range: '90–100', zh: '已测项较一致', zhShort: '较一致', slot: 6 },
] as const;

export const MUSE_SCALE: GaugeScale = createGaugeScale(
  MUSE_GAUGE_TIERS.map((t) => ({ min: t.min, hi: t.hi })),
);

export const MUSE_SEGMENT_COLORS: readonly string[] = MUSE_GAUGE_TIERS.map(
  (t) => `var(--vivid-tier${t.slot})`,
);

export const MUSE_INK_COLORS: readonly string[] = MUSE_GAUGE_TIERS.map(
  (t) => `var(--tone-tier${t.slot})`,
);

export function museTierForScore(score: number): MuseTier {
  if (score <= 24) return 0;
  if (score <= 49) return 1;
  if (score <= 69) return 2;
  if (score <= 89) return 3;
  return 4;
}

export const MUSE_SELF_FACT_ORDER = [
  'residence',
  'region',
  'lists',
  'route',
  'integrity',
  'reach',
] as const;

export const MUSE_LOOKUP_FACT_ORDER = [
  'residence',
  'dual',
  'region',
  'origin',
  'lists',
  'neighbors',
] as const;

export const MUSE_BASE_RULES: Record<MuseCode, MuseRule> = {
  // Group A: access
  tor: { code: 'tor', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -60, cap: 19, action: 'access', order: 1 },
  proxy: { code: 'proxy', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -50, cap: 24, action: 'access', order: 2 },
  vpnExit: { code: 'vpnExit', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -48, cap: 29, action: 'access', order: 3 },
  sublet: { code: 'sublet', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -45, cap: 34, action: 'access', order: 4 },
  pool: { code: 'pool', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -42, cap: 36, action: 'access', order: 5 },
  vpnHost: { code: 'vpnHost', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -38, cap: 39, action: 'access', order: 6 },
  tunnel: { code: 'tunnel', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -38, cap: 39, action: 'access', order: 7 },
  vps: { code: 'vps', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -36, cap: 44, action: 'access', order: 8 },
  cloud: { code: 'cloud', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -30, cap: 49, action: 'access', order: 9 },
  gateFail: { code: 'gateFail', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -28, cap: 49, action: 'access', order: 10 },
  institution: { code: 'institution', group: 'access', scope: 'ip', severity: 'hard', tone: 'bad', delta: -24, cap: 49, action: 'access', order: 11 },
  mobile: { code: 'mobile', group: 'access', scope: 'ip', severity: 'review', tone: 'warn', delta: -18, cap: 59, action: 'access', order: 12 },
  relay: { code: 'relay', group: 'access', scope: 'ip', severity: 'review', tone: 'warn', delta: -20, cap: 59, action: 'access', order: 13 },
  vpnLabel: { code: 'vpnLabel', group: 'access', scope: 'ip', severity: 'review', tone: 'warn', delta: -18, cap: 64, action: 'access', order: 14 },
  accessUnknown: { code: 'accessUnknown', group: 'access', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'rdap', order: 15 },
  accessOk: { code: 'accessOk', group: 'access', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: 'terms', order: 16 },
  hint: { code: 'hint', group: 'access', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'access', order: 17 },

  // Group B: region (Meta Muse open-region snapshot)
  regionUnsupported: { code: 'regionUnsupported', group: 'region', scope: 'ip', severity: 'hard', tone: 'bad', delta: -34, cap: 44, action: 'region', order: 18 },
  targetDiff: { code: 'targetDiff', group: 'region', scope: 'ip', severity: 'hard', tone: 'bad', delta: -24, cap: 49, action: 'selectRegion', order: 19 },
  regionOpen: { code: 'regionOpen', group: 'region', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 20 },
  regionUnknown: { code: 'regionUnknown', group: 'region', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'origin', order: 21 },

  // Group C: origin
  geoSplit: { code: 'geoSplit', group: 'origin', scope: 'ip', severity: 'review', tone: 'warn', delta: -12, cap: 69, action: 'origin', order: 22 },
  broadcast: { code: 'broadcast', group: 'origin', scope: 'ip', severity: 'review', tone: 'warn', delta: -8, cap: 89, action: 'origin', order: 23 },
  native: { code: 'native', group: 'origin', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 24 },
  city: { code: 'city', group: 'origin', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 25 },
  geoUnknown: { code: 'geoUnknown', group: 'origin', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'origin', order: 26 },

  // Group D: reputation
  drop: { code: 'drop', group: 'reputation', scope: 'ip', severity: 'hard', tone: 'bad', delta: -60, cap: 19, action: 'lists', order: 30 },
  multiAbuse: { code: 'multiAbuse', group: 'reputation', scope: 'ip', severity: 'hard', tone: 'bad', delta: -42, cap: 29, action: 'lists', order: 31 },
  abuse: { code: 'abuse', group: 'reputation', scope: 'ip', severity: 'hard', tone: 'bad', delta: -25, cap: 49, action: 'lists', order: 32 },
  weakList: { code: 'weakList', group: 'reputation', scope: 'ip', severity: 'review', tone: 'warn', delta: -6, cap: 89, action: 'lists', order: 33 },
  pbl: { code: 'pbl', group: 'reputation', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 34 },
  policy: { code: 'policy', group: 'reputation', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 35 },
  noHits: { code: 'noHits', group: 'reputation', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 36 },
  listsUnknown: { code: 'listsUnknown', group: 'reputation', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'retest', order: 37 },

  // Group E: neighbors
  heavy: { code: 'heavy', group: 'neighbors', scope: 'ip', severity: 'review', tone: 'warn', delta: -16, cap: 69, action: 'neighbors', order: 40 },
  elevated: { code: 'elevated', group: 'neighbors', scope: 'ip', severity: 'review', tone: 'warn', delta: -8, cap: 84, action: 'neighbors', order: 41 },
  low: { code: 'low', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'neutral', delta: -2, cap: null, action: 'neighbors', order: 42 },
  none: { code: 'none', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 43 },
  neighborsUnknown: { code: 'neighborsUnknown', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 44 },
  v6na: { code: 'v6na', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 45 },
  asnContext: { code: 'asnContext', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 46 },

  // Group F: locale (Self only)
  tzExact: { code: 'tzExact', group: 'locale', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 60 },
  tzNear: { code: 'tzNear', group: 'locale', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 61 },
  tzDiff: { code: 'tzDiff', group: 'locale', scope: 'local', severity: 'review', tone: 'warn', delta: -6, cap: 89, action: 'zone', order: 62 },
  tzFar: { code: 'tzFar', group: 'locale', scope: 'local', severity: 'review', tone: 'warn', delta: -16, cap: 79, action: 'zone', order: 63 },
  tzUnknown: { code: 'tzUnknown', group: 'locale', scope: 'local', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 64 },
  lang: { code: 'lang', group: 'locale', scope: 'local', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'language', order: 65 },

  // Group G: routing (Self only)
  rtc: { code: 'rtc', group: 'routing', scope: 'local', severity: 'hard', tone: 'bad', delta: -32, cap: 39, action: 'rtc', order: 70 },
  v6: { code: 'v6', group: 'routing', scope: 'local', severity: 'hard', tone: 'bad', delta: -26, cap: 49, action: 'v6', order: 71 },
  dnsAll: { code: 'dnsAll', group: 'routing', scope: 'local', severity: 'review', tone: 'warn', delta: -12, cap: 69, action: 'dns', order: 72 },
  dnsOther: { code: 'dnsOther', group: 'routing', scope: 'local', severity: 'review', tone: 'warn', delta: -6, cap: 89, action: 'dns', order: 73 },
  dnsMixed: { code: 'dnsMixed', group: 'routing', scope: 'local', severity: 'review', tone: 'warn', delta: -3, cap: null, action: 'dns', order: 74 },
  splitOk: { code: 'splitOk', group: 'routing', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 75 },
  unproven: { code: 'unproven', group: 'routing', scope: 'local', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 76 },

  // Group H: clock (Self only)
  clockGap: { code: 'clockGap', group: 'clock', scope: 'local', severity: 'review', tone: 'warn', delta: -18, cap: 64, action: 'clock', order: 80 },

  // Group I: integrity (Self only)
  driver: { code: 'driver', group: 'integrity', scope: 'local', severity: 'review', tone: 'warn', delta: -18, cap: 64, action: 'integrity', order: 90 },
  iframe: { code: 'iframe', group: 'integrity', scope: 'local', severity: 'review', tone: 'warn', delta: -14, cap: 69, action: 'integrity', order: 91 },
  headless: { code: 'headless', group: 'integrity', scope: 'local', severity: 'review', tone: 'warn', delta: -8, cap: 84, action: 'integrity', order: 92 },
  platform: { code: 'platform', group: 'integrity', scope: 'local', severity: 'review', tone: 'warn', delta: -6, cap: 89, action: 'integrity', order: 93 },

  // Group J: reach (Self only — muse.ai/favicon.ico static probe, always +0)
  museReachable: { code: 'museReachable', group: 'reach', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 100 },
  museSlow: { code: 'museSlow', group: 'reach', scope: 'local', severity: 'review', tone: 'warn', delta: 0, cap: null, action: 'reach', order: 101 },
  museTimeout: { code: 'museTimeout', group: 'reach', scope: 'local', severity: 'review', tone: 'warn', delta: 0, cap: null, action: 'reach', order: 102 },
  musePending: { code: 'musePending', group: 'reach', scope: 'local', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'reach', order: 103 },

  // Shared status leaf
  clear: { code: 'clear', group: 'integrity', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 111 },
};

export const MUSE_LOOKUP_GROUP_PRIORITY: Record<MuseGroup, number> = {
  region: 1,
  access: 2,
  reputation: 3,
  origin: 4,
  neighbors: 5,
  locale: 99,
  routing: 99,
  clock: 99,
  integrity: 99,
  reach: 99,
};

export const MUSE_SELF_GROUP_PRIORITY: Record<MuseGroup, number> = {
  region: 1,
  routing: 2,
  reputation: 3,
  access: 4,
  clock: 5,
  locale: 6,
  integrity: 7,
  origin: 8,
  neighbors: 9,
  reach: 10,
};

export const MUSE_ACTION_ANCHOR: Record<MuseAction, MuseAnchor | null> = {
  copy: null,
  rdap: 'ms-access',
  access: 'ms-access',
  region: 'ms-region',
  selectRegion: 'ms-region',
  origin: 'ms-origin',
  lists: 'ms-lists',
  neighbors: 'ms-neighbors',
  zone: 'ms-region',
  language: 'ms-region',
  rtc: 'ms-route',
  dns: 'ms-route',
  v6: 'ms-route',
  clock: 'ms-locale-panel',
  integrity: 'ms-locale-panel',
  reach: 'ms-reach',
  retest: null,
  other: null,
  terms: 'ms-access',
};

export const MUSE_RULE_TITLES: Record<MuseCode, string> = {
  tor: 'Tor 匿名出口',
  proxy: '确认代理 / 开放代理',
  vpnExit: '已核实 VPN 出口',
  sublet: '运营商子段外租托管',
  pool: '住宅代理池信号',
  vpnHost: '高频 VPN 承载机房',
  tunnel: 'Cloudflare WARP 隧道',
  vps: '高频公共 VPS 机房段',
  cloud: '数据中心 / 云机房段',
  gateFail: '四关住宅反证',
  institution: '商业 / 教育 / 政府 / 骨干网',
  mobile: '移动蜂窝网络',
  relay: '隐私中继出口',
  vpnLabel: 'VPN 标签或入口（未核实出口）',
  accessUnknown: '网络或四关证据待补',
  accessOk: '四关支持住宅宽带',
  hint: '单源弱提示',
  regionUnsupported: '出口不在 Muse 开放地区快照内',
  targetDiff: '出口国与目标地区不符',
  regionOpen: '出口位于 Muse 开放地区快照内',
  regionUnknown: '开放地区暂无法判定',
  geoSplit: '多库国别分歧',
  broadcast: 'RIR 与定位跨国广播',
  city: '同国城市级差异',
  native: '登记与定位同国（疑似原生）',
  geoUnknown: '归属资料不足',
  drop: 'Spamhaus DROP / ASN-DROP',
  multiAbuse: '多源独立滥用命中',
  abuse: '单一滥用来源命中',
  weakList: '弱滥用提示（1 源）',
  pbl: 'Spamhaus PBL 策略提示',
  policy: '其他政策豁免提示',
  noHits: '已查名单未见滥用命中',
  listsUnknown: '实时与离线名单均未返回',
  heavy: '同 /24 重度污染',
  elevated: '同 /24 偏高标记',
  low: '同 /24 少量标记',
  none: '同 /24 未见标记',
  neighborsUnknown: '同 /24 邻居暂无数据',
  v6na: 'IPv6 不适用 /24 邻居',
  asnContext: 'ASN 机器人流量参考',
  tzExact: '时区偏移一致（0 分钟）',
  tzNear: '时区相差 ≤60 分钟（容差内）',
  tzDiff: '时区相差 61–180 分钟',
  tzFar: '时区相差 >180 分钟',
  tzUnknown: '时区基准不足',
  lang: '首选语言非常见语种（不扣分）',
  rtc: 'WebRTC 国际通道跨界',
  v6: 'IPv6 国际通道跨区',
  dnsAll: 'DNS 全部回国内解析',
  dnsOther: 'DNS 非公共跨区解析',
  dnsMixed: 'DNS 混合解析',
  splitOk: '通道分流符合预期',
  unproven: '分流缺少国际佐证',
  clockGap: 'Date 与 Intl 时钟矛盾',
  driver: '检测到 webdriver 标记',
  iframe: '干净 iframe 原型差异',
  headless: '检测到无头浏览器痕迹',
  platform: '系统平台标识不一致',
  museReachable: 'muse.ai/favicon.ico 静态可达（不扣分）',
  museSlow: 'muse.ai/favicon.ico 响应偏慢（不扣分）',
  museTimeout: 'muse.ai/favicon.ico 超时或受阻（不扣分）',
  musePending: 'muse.ai/favicon.ico 探测中或未测',
  clear: '本机未见明显异常',
};

export function formatMuseRuleTitle(code: MuseCode): string {
  return MUSE_RULE_TITLES[code];
}

export type MuseResolvedRuleNote = 'active' | 'self_info' | 'exempt' | 'context';

export interface MuseResolvedRule extends MuseRule {
  noteKind: MuseResolvedRuleNote;
}

export function resolveMuseRule(
  code: MuseCode,
  mode: 'self' | 'lookup',
): MuseResolvedRule {
  const base = MUSE_BASE_RULES[code];
  if (mode === 'self') {
    if (code === 'gateFail') {
      return {
        ...base,
        delta: -16,
        cap: 69,
        severity: 'review',
        tone: 'warn',
        noteKind: 'active',
      };
    }
    if (code === 'institution' || code === 'mobile') {
      return {
        ...base,
        delta: 0,
        cap: null,
        severity: 'info',
        tone: 'neutral',
        noteKind: 'self_info',
      };
    }
    if (code === 'targetDiff') {
      return {
        ...base,
        delta: -15,
        cap: 69,
        severity: 'review',
        tone: 'warn',
        noteKind: 'active',
      };
    }
  }
  if (code === 'pbl' || code === 'policy' || code === 'v6na') {
    return { ...base, noteKind: 'exempt' };
  }
  if (base.delta === 0 && base.cap === null) {
    return { ...base, noteKind: 'context' };
  }
  return { ...base, noteKind: 'active' };
}

export function getMuseResolvedRuleTable(mode: 'self' | 'lookup'): MuseResolvedRule[] {
  const priority = mode === 'self' ? MUSE_SELF_GROUP_PRIORITY : MUSE_LOOKUP_GROUP_PRIORITY;
  return (Object.keys(MUSE_BASE_RULES) as MuseCode[])
    .filter((code) => mode === 'self' || MUSE_BASE_RULES[code].scope === 'ip')
    .filter((code) => code !== 'clear')
    .map((code) => resolveMuseRule(code, mode))
    .sort((a, b) => {
      const gr = priority[a.group] - priority[b.group];
      if (gr !== 0) return gr;
      return a.order - b.order;
    });
}

export type MuseSymptomKey = 'waitlist' | 'verify' | 'cli403' | 'unlinked';

export interface MuseSymptomItem {
  title: string;
  body: string;
}

export interface MuseSymptomDef {
  key: MuseSymptomKey;
  label: string;
  items: readonly [MuseSymptomItem, MuseSymptomItem, MuseSymptomItem];
  link?: { href: string; label: string };
}

export const MUSE_SYMPTOMS: readonly MuseSymptomDef[] = [
  {
    key: 'waitlist',
    label: '卡 Waitlist / 地区未开放',
    items: [
      {
        title: '对照开放地区快照与多库分歧',
        body: '若当前出口不在开放地区快照内，或登记国与定位库出现国家分歧，换用同地区其他地址也难以改变地区资格；请以 Meta 官方开放名单为准。',
      },
      {
        title: '排查机房与共享出口特征',
        body: '即使未命中黑名单，数据中心 ASN、运营商子段外租或高机器流量比网段在注册阶段仍易被收紧审核。',
      },
      {
        title: '账号与放行批次独立决定',
        body: 'Meta 仍按批次与容量放行；账号地区、邮箱历史与浏览器旧缓存会独立决定 Waitlist 状态，网络检测只能排除显性出口异常。',
      },
    ],
  },
  {
    key: 'verify',
    label: '年龄或银行卡验证',
    items: [
      {
        title: '属 Meta 官方合规身份门槛',
        body: '年龄确认（18+）、绑定已有社交账号或小额信用卡预授权属于账号体系的合规身份核验要求。',
      },
      {
        title: '更换任何 IP 均无法跳过',
        body: '住宅宽带、原生归属或满分环境均不能绕开或免除年龄及支付方式验证。',
      },
      {
        title: '避免核验期间频繁切线路',
        body: '验证流程中反复切换地区或节点反而容易叠加异地登录与异常环境标记。',
      },
    ],
  },
  {
    key: 'cli403',
    label: 'Muse Code CLI 403',
    items: [
      {
        title: '浏览器与终端常走不同出口',
        body: '网页遵循系统网络设置，终端 CLI 进程则只识别当前 Shell 环境变量与双栈路由，两者容易出现地区或机房属性分裂。',
      },
      {
        title: '先核对本机网页出口基线',
        body: '确认本页出口位于开放地区快照内、未命中黑名单且无明显 IPv6 跨区或 WebRTC 额外出口。',
      },
      {
        title: '运行 2 分钟只读双端对比',
        body: '前往终端对比页生成一次性只读命令，直接核对浏览器与 Shell 看到的公网 IP 是否一致。',
      },
    ],
    link: { href: '/cli', label: '前往 /cli 对比双端出口' },
  },
  {
    key: 'unlinked',
    label: '解除关联 / 视频受限',
    items: [
      {
        title: '停用共享出口与频繁跳区',
        body: '「Muse 已解除关联」多与高频调用、多端异地频繁跳 IP 或非官方逆向转接工具相关，建议优先停用并核查官方通知与申诉入口。',
      },
      {
        title: '核查机房或外租段导致的受限',
        body: '数据中心段、公共 VPS 或运营商子段外租在日常使用中较易触发视频等功能受限，可结合 4 关住宅核验与扣分账单确认。',
      },
      {
        title: '勿在云浏览器登录主力邮箱',
        body: 'Muse 内置云浏览器运行在公共海外机房环境中，与本机浏览器是两套独立网络；直接输入主力邮箱密码易触发第三方异地风控。',
      },
    ],
  },
] as const;
