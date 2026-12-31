/**
 * TikTok scenario assessment rules and public types.
 * Pure constants and types only — no React, DOM, network, clock reads, or side effects.
 * All weights reflect IPQC's documented checklist rules (not platform-calibrated probabilities).
 */
import { createGaugeScale, type GaugeScale } from '@/lib/purity/gauge';
import type { classifyDualIsp } from '@/lib/ai-page/view-model';
import type { LocalFingerprintSnapshot } from '@/lib/probes/fingerprint-profile';
import type { SplitRoutingAssessment } from '@/lib/probes/split-routing';
import type { summarizeLists } from '@/lib/tools/address';
import type {
  BrowserAuthenticitySignals,
  DnsLeakReport,
  EgressReport,
  EnvironmentReport,
  IpReport,
  ResidentialEvaluationResult,
  WebRtcReport,
} from '@/types/ipqc';

export type Locale = 'zh' | 'en';
export type Tone = 'ok' | 'warn' | 'bad' | 'neutral';
export type Severity = 'hard' | 'review' | 'info';
export type Tier = 0 | 1 | 2 | 3 | 4;

export type Group =
  | 'access'
  | 'origin'
  | 'reputation'
  | 'neighbors'
  | 'market'
  | 'locale'
  | 'routing'
  | 'clock'
  | 'integrity'
  | 'reach';

export type Code =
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
  | 'broadcast'
  | 'geoSplit'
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
  | 'targetDiff'
  | 'targetSame'
  | 'targetUnknown'
  | 'auto'
  | 'off'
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
  | 'reachable'
  | 'slow'
  | 'timeout'
  | 'missing'
  | 'clear';

export type Action =
  | 'copy'
  | 'rdap'
  | 'access'
  | 'origin'
  | 'lists'
  | 'neighbors'
  | 'selectMarket'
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

export type Scope = 'ip' | 'local';

export type Source =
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
  | 'robots';

export interface CommonInput {
  report: Readonly<IpReport>;
  residential: ResidentialEvaluationResult;
  dual: ReturnType<typeof classifyDualIsp>;
  lists: ReturnType<typeof summarizeLists>;
  pblCount: number;
  atMs: number;
  rdap: 'idle' | 'pending' | 'done' | 'failed';
}

export interface LocalInput {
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
}

export type ExplicitMarket = { kind: 'manual'; country: string };

export type SelfInput = CommonInput & {
  mode: 'self';
  market: ExplicitMarket | { kind: 'auto' } | { kind: 'seller' };
  local: LocalInput;
};

export type LookupInput = CommonInput & {
  mode: 'lookup';
  market: ExplicitMarket | { kind: 'none' };
  local?: never;
};

export type Input = SelfInput | LookupInput;

export interface CountryCheck {
  exit: string | null;
  target: string | null;
  comparison: 'baseline' | 'same' | 'different' | 'uncertain' | 'off';
}

export interface ZoneCheck {
  basis: 'exitZone' | 'countrySet' | 'unknown' | 'off';
  referenceZone: string | null;
  deltaMinutes: number | null;
  browserOffset: number | null;
  referenceOffset: number | null;
  language: 'typical' | 'other' | 'unknown' | 'off';
}

export interface Rule {
  code: Code;
  group: Group;
  scope: Scope;
  severity: Severity;
  tone: Tone;
  delta: number;
  cap: number | null;
  action: Action | null;
  order: number;
}

export interface Line extends Rule {
  sources: readonly Source[];
  observation: Partial<
    Record<
      | 'n'
      | 'hi'
      | 'answered'
      | 'failed'
      | 'ms'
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
  mergedInto: Code | null;
  suspendReason?: 'clock' | 'geo_split' | 'location_uncertain' | null;
  effectiveDelta: number;
  effectiveCap: number | null;
}

export type FactKey =
  | 'residence'
  | 'dual'
  | 'origin'
  | 'lists'
  | 'neighbors'
  | 'market'
  | 'route'
  | 'integrity'
  | 'reach';

export type Anchor =
  | 'tk-access'
  | 'tk-origin'
  | 'tk-lists'
  | 'tk-neighbors'
  | 'tk-market'
  | 'tk-route'
  | 'tk-locale-panel'
  | 'tk-reach'
  | 'tk-bill';

export interface Fact {
  key: FactKey;
  tone: Tone;
  anchor: Anchor;
  codes: readonly Code[];
}

export type SixFacts = readonly [Fact, Fact, Fact, Fact, Fact, Fact];

export interface Step {
  action: Action;
  cause: Code | null;
  severity: Severity;
  scope: Scope;
  anchor: Anchor | null;
}

export interface Result {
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
  limiting: readonly Code[];
  score: number | null;
  tier: Tier | null;
  purity: number | null;
  hard: readonly Code[];
  reviews: readonly Code[];
  missing: readonly Source[];
  lines: readonly Line[];
  facts: SixFacts;
  steps: readonly Step[];
  canStop: boolean;
}

export type LookupResult = Result & {
  mode: 'lookup';
  market: LookupInput['market'];
  country: CountryCheck;
  zone?: never;
};

export type SelfResult = Result & {
  mode: 'self';
  market: SelfInput['market'];
  country: CountryCheck;
  zone: ZoneCheck;
};

export type Assessment = LookupResult | SelfResult;

export interface TikTokTierMeta {
  tier: Tier;
  min: number;
  max: number;
  hi: number;
  range: string;
  zh: string;
  zhShort: string;
  en: string;
  enShort: string;
  slot: 1 | 2 | 3 | 4 | 6;
}

export const TK_GAUGE_TIERS: readonly TikTokTierMeta[] = [
  { tier: 0, min: 0, max: 24, hi: 25, range: '0–24', zh: '优先排查', zhShort: '排查', en: 'Check first', enShort: 'Urgent', slot: 1 },
  { tier: 1, min: 25, max: 49, hi: 50, range: '25–49', zh: '与用途冲突', zhShort: '有冲突', en: 'Conflicting evidence', enShort: 'Conflict', slot: 2 },
  { tier: 2, min: 50, max: 69, hi: 70, range: '50–69', zh: '需要复核', zhShort: '待复核', en: 'Review needed', enShort: 'Review', slot: 3 },
  { tier: 3, min: 70, max: 89, hi: 90, range: '70–89', zh: '有差异', zhShort: '有差异', en: 'Some differences', enShort: 'Check', slot: 4 },
  { tier: 4, min: 90, max: 100, hi: 100, range: '90–100', zh: '已测项较一致', zhShort: '较一致', en: 'Checks align', enShort: 'Aligned', slot: 6 },
] as const;

export const TK_SCALE: GaugeScale = createGaugeScale(
  TK_GAUGE_TIERS.map((t) => ({ min: t.min, hi: t.hi })),
);

export const TK_SEGMENT_COLORS: readonly string[] = TK_GAUGE_TIERS.map(
  (t) => `var(--vivid-tier${t.slot})`,
);

export const TK_INK_COLORS: readonly string[] = TK_GAUGE_TIERS.map(
  (t) => `var(--tone-tier${t.slot})`,
);

export function tierForScore(score: number): Tier {
  if (score <= 24) return 0;
  if (score <= 49) return 1;
  if (score <= 69) return 2;
  if (score <= 89) return 3;
  return 4;
}

export const SELF_FACT_ORDER = [
  'residence',
  'origin',
  'market',
  'route',
  'integrity',
  'lists',
] as const;

export const LOOKUP_FACT_ORDER = [
  'residence',
  'dual',
  'origin',
  'market',
  'lists',
  'neighbors',
] as const;

export const BASE_RULES: Record<Code, Rule> = {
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

  // Group B: origin
  geoSplit: { code: 'geoSplit', group: 'origin', scope: 'ip', severity: 'review', tone: 'warn', delta: -12, cap: 69, action: 'origin', order: 20 },
  broadcast: { code: 'broadcast', group: 'origin', scope: 'ip', severity: 'review', tone: 'warn', delta: -8, cap: 89, action: 'origin', order: 21 },
  native: { code: 'native', group: 'origin', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 22 },
  city: { code: 'city', group: 'origin', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 23 },
  geoUnknown: { code: 'geoUnknown', group: 'origin', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'origin', order: 24 },

  // Group B: reputation
  drop: { code: 'drop', group: 'reputation', scope: 'ip', severity: 'hard', tone: 'bad', delta: -60, cap: 19, action: 'lists', order: 30 },
  multiAbuse: { code: 'multiAbuse', group: 'reputation', scope: 'ip', severity: 'hard', tone: 'bad', delta: -42, cap: 29, action: 'lists', order: 31 },
  abuse: { code: 'abuse', group: 'reputation', scope: 'ip', severity: 'hard', tone: 'bad', delta: -25, cap: 49, action: 'lists', order: 32 },
  weakList: { code: 'weakList', group: 'reputation', scope: 'ip', severity: 'review', tone: 'warn', delta: -6, cap: 89, action: 'lists', order: 33 },
  pbl: { code: 'pbl', group: 'reputation', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 34 },
  policy: { code: 'policy', group: 'reputation', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 35 },
  noHits: { code: 'noHits', group: 'reputation', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 36 },
  listsUnknown: { code: 'listsUnknown', group: 'reputation', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'retest', order: 37 },

  // Group B: neighbors
  heavy: { code: 'heavy', group: 'neighbors', scope: 'ip', severity: 'review', tone: 'warn', delta: -16, cap: 69, action: 'neighbors', order: 40 },
  elevated: { code: 'elevated', group: 'neighbors', scope: 'ip', severity: 'review', tone: 'warn', delta: -8, cap: 84, action: 'neighbors', order: 41 },
  low: { code: 'low', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'neutral', delta: -2, cap: null, action: 'neighbors', order: 42 },
  none: { code: 'none', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 43 },
  neighborsUnknown: { code: 'neighborsUnknown', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 44 },
  v6na: { code: 'v6na', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 45 },
  asnContext: { code: 'asnContext', group: 'neighbors', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 46 },

  // Group B: market
  targetDiff: { code: 'targetDiff', group: 'market', scope: 'ip', severity: 'hard', tone: 'bad', delta: -24, cap: 49, action: 'selectMarket', order: 50 },
  targetSame: { code: 'targetSame', group: 'market', scope: 'ip', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 51 },
  targetUnknown: { code: 'targetUnknown', group: 'market', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'selectMarket', order: 52 },
  auto: { code: 'auto', group: 'market', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 53 },
  off: { code: 'off', group: 'market', scope: 'ip', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 54 },

  // Group C: locale (Self only)
  tzExact: { code: 'tzExact', group: 'locale', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 60 },
  tzNear: { code: 'tzNear', group: 'locale', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 61 },
  tzDiff: { code: 'tzDiff', group: 'locale', scope: 'local', severity: 'review', tone: 'warn', delta: -6, cap: 89, action: 'zone', order: 62 },
  tzFar: { code: 'tzFar', group: 'locale', scope: 'local', severity: 'review', tone: 'warn', delta: -16, cap: 79, action: 'zone', order: 63 },
  tzUnknown: { code: 'tzUnknown', group: 'locale', scope: 'local', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 64 },
  lang: { code: 'lang', group: 'locale', scope: 'local', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'language', order: 65 },

  // Group C: routing (Self only)
  rtc: { code: 'rtc', group: 'routing', scope: 'local', severity: 'hard', tone: 'bad', delta: -32, cap: 39, action: 'rtc', order: 70 },
  v6: { code: 'v6', group: 'routing', scope: 'local', severity: 'hard', tone: 'bad', delta: -26, cap: 49, action: 'v6', order: 71 },
  dnsAll: { code: 'dnsAll', group: 'routing', scope: 'local', severity: 'review', tone: 'warn', delta: -12, cap: 69, action: 'dns', order: 72 },
  dnsOther: { code: 'dnsOther', group: 'routing', scope: 'local', severity: 'review', tone: 'warn', delta: -6, cap: 89, action: 'dns', order: 73 },
  dnsMixed: { code: 'dnsMixed', group: 'routing', scope: 'local', severity: 'review', tone: 'warn', delta: -3, cap: null, action: 'dns', order: 74 },
  splitOk: { code: 'splitOk', group: 'routing', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 75 },
  unproven: { code: 'unproven', group: 'routing', scope: 'local', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: null, order: 76 },

  // Group C: clock (Self only)
  clockGap: { code: 'clockGap', group: 'clock', scope: 'local', severity: 'review', tone: 'warn', delta: -18, cap: 64, action: 'clock', order: 80 },

  // Group C: integrity (Self only)
  driver: { code: 'driver', group: 'integrity', scope: 'local', severity: 'review', tone: 'warn', delta: -18, cap: 64, action: 'integrity', order: 90 },
  iframe: { code: 'iframe', group: 'integrity', scope: 'local', severity: 'review', tone: 'warn', delta: -14, cap: 69, action: 'integrity', order: 91 },
  headless: { code: 'headless', group: 'integrity', scope: 'local', severity: 'review', tone: 'warn', delta: -8, cap: 84, action: 'integrity', order: 92 },
  platform: { code: 'platform', group: 'integrity', scope: 'local', severity: 'review', tone: 'warn', delta: -6, cap: 89, action: 'integrity', order: 93 },

  // Group C: reach (Self only)
  reachable: { code: 'reachable', group: 'reach', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 100 },
  slow: { code: 'slow', group: 'reach', scope: 'local', severity: 'review', tone: 'warn', delta: 0, cap: null, action: 'reach', order: 101 },
  timeout: { code: 'timeout', group: 'reach', scope: 'local', severity: 'review', tone: 'warn', delta: 0, cap: null, action: 'reach', order: 102 },

  // Shared status leaves
  missing: { code: 'missing', group: 'reach', scope: 'local', severity: 'info', tone: 'neutral', delta: 0, cap: null, action: 'retest', order: 110 },
  clear: { code: 'clear', group: 'integrity', scope: 'local', severity: 'info', tone: 'ok', delta: 0, cap: null, action: null, order: 111 },
};

export const LOOKUP_GROUP_PRIORITY: Record<Group, number> = {
  access: 1,
  reputation: 2,
  market: 3,
  origin: 4,
  neighbors: 5,
  locale: 99,
  routing: 99,
  clock: 99,
  integrity: 99,
  reach: 99,
};

export const SELF_GROUP_PRIORITY: Record<Group, number> = {
  routing: 1,
  reputation: 2,
  access: 3,
  market: 4,
  clock: 5,
  locale: 6,
  integrity: 7,
  origin: 8,
  neighbors: 9,
  reach: 10,
};

export const ACTION_ANCHOR: Record<Action, Anchor | null> = {
  copy: null,
  rdap: 'tk-access',
  access: 'tk-access',
  origin: 'tk-origin',
  lists: 'tk-lists',
  neighbors: 'tk-neighbors',
  selectMarket: 'tk-market',
  zone: 'tk-market',
  language: 'tk-market',
  rtc: 'tk-route',
  dns: 'tk-route',
  v6: 'tk-route',
  clock: 'tk-locale-panel',
  integrity: 'tk-locale-panel',
  reach: 'tk-reach',
  retest: null,
  other: null,
  terms: 'tk-access',
};

export const STRONG_HOSTING_REASON_CODES = new Set([
  'datacenter_network',
  'subleased_hosting_network',
  'curated_cloud_hosting_registrant',
  'registry_hosting_keywords',
  'ptr_hosting_suffix',
]);

export const RULE_TITLES: Record<Code, readonly [string, string]> = {
  tor: ['Tor 匿名出口', 'Tor exit node'],
  proxy: ['确认代理 / 开放代理', 'Confirmed / open proxy'],
  vpnExit: ['已核实 VPN 出口', 'Verified VPN exit'],
  sublet: ['运营商子段外租托管', 'Subleased hosting range'],
  pool: ['住宅代理池信号', 'Residential proxy pool signal'],
  vpnHost: ['高频 VPN 承载机房', 'VPN-hosting datacenter network'],
  tunnel: ['Cloudflare WARP 隧道', 'Cloudflare WARP tunnel'],
  vps: ['高频公共 VPS 机房段', 'Public VPS hosting range'],
  cloud: ['数据中心 / 云机房段', 'Datacenter / cloud hosting'],
  gateFail: ['四关住宅反证', 'Residential gate counter-evidence'],
  institution: ['商业 / 教育 / 政府 / 骨干网', 'Business / institution / backbone'],
  mobile: ['移动蜂窝网络', 'Mobile carrier network'],
  relay: ['隐私中继出口', 'Privacy relay exit'],
  vpnLabel: ['VPN 标签或入口（未核实出口）', 'VPN label or entry (exit unverified)'],
  accessUnknown: ['网络或四关证据待补', 'Residential evidence pending'],
  accessOk: ['四关支持住宅宽带', 'Four gates support residential'],
  hint: ['单源弱提示', 'Weak single-source hint'],
  geoSplit: ['多库国别分歧', 'Multi-DB country split'],
  broadcast: ['RIR 与定位跨国广播', 'Broadcast IP (RIR ≠ Geo)'],
  city: ['同国城市级差异', 'Same-country city variance'],
  native: ['登记与定位同国（疑似原生）', 'Registered = located country'],
  geoUnknown: ['归属资料不足', 'Location evidence unavailable'],
  drop: ['Spamhaus DROP / ASN-DROP', 'Spamhaus DROP / ASN-DROP'],
  multiAbuse: ['多源独立滥用命中', 'Multi-source abuse hits'],
  abuse: ['单一滥用来源命中', 'Single abuse source hit'],
  weakList: ['弱滥用提示（1 源）', 'Weak abuse hint (1 source)'],
  pbl: ['Spamhaus PBL 策略提示', 'Spamhaus PBL policy notice'],
  policy: ['其他政策豁免提示', 'Other policy notices'],
  noHits: ['已查名单未见滥用命中', 'No abuse hits across replies'],
  listsUnknown: ['实时与离线名单均未返回', 'No live or offline list replies'],
  heavy: ['同 /24 重度污染', 'Heavy /24 neighbor flags'],
  elevated: ['同 /24 偏高标记', 'Elevated /24 neighbor flags'],
  low: ['同 /24 少量标记', 'Low /24 neighbor flags'],
  none: ['同 /24 未见标记', 'No /24 neighbor flags'],
  neighborsUnknown: ['同 /24 邻居暂无数据', '/24 neighbors unavailable'],
  v6na: ['IPv6 不适用 /24 邻居', '/24 neighbors N/A for IPv6'],
  asnContext: ['ASN 机器人流量参考', 'ASN bot traffic context'],
  targetDiff: ['出口国与目标市场不符', 'Exit country ≠ target market'],
  targetSame: ['出口国与目标市场一致', 'Exit country matches target'],
  targetUnknown: ['定位未确认，暂不判市场', 'Target comparison pending'],
  auto: ['自动按出口国对照', 'Auto baseline (exit country)'],
  off: ['未启用市场核对', 'Market check off'],
  tzExact: ['时区偏移一致（0 分钟）', 'Same UTC offset (0m)'],
  tzNear: ['时区相差 ≤60 分钟（容差内）', 'Time zone gap ≤60m (within tolerance)'],
  tzDiff: ['时区相差 61–180 分钟', 'Time zone gap 61–180m'],
  tzFar: ['时区相差 >180 分钟', 'Time zone gap >180m'],
  tzUnknown: ['时区基准不足', 'Time zone reference unavailable'],
  lang: ['首选语言非常见语种（不扣分）', 'Uncommon primary language (+0)'],
  rtc: ['WebRTC 国际通道跨界', 'WebRTC cross-border split'],
  v6: ['IPv6 国际通道跨区', 'IPv6 cross-region split'],
  dnsAll: ['DNS 全部回国内解析', 'DNS resolves entirely domestically'],
  dnsOther: ['DNS 非公共跨区解析', 'DNS cross-region resolver'],
  dnsMixed: ['DNS 混合解析', 'Mixed DNS resolution'],
  splitOk: ['通道分流符合预期', 'Expected routing split'],
  unproven: ['分流缺少国际佐证', 'Routing unproven'],
  clockGap: ['Date 与 Intl 时钟矛盾', 'Date vs Intl clock mismatch'],
  driver: ['检测到 webdriver 标记', 'webdriver automation flag'],
  iframe: ['干净 iframe 原型差异', 'Clean-iframe prototype discrepancy'],
  headless: ['检测到无头浏览器痕迹', 'Headless browser hint'],
  platform: ['系统平台标识不一致', 'Platform mismatch'],
  reachable: ['robots.txt 静态可达（不扣分）', 'robots.txt reachable (+0)'],
  slow: ['robots.txt 响应偏慢（不扣分）', 'robots.txt slow (+0)'],
  timeout: ['robots.txt 超时或受阻（不扣分）', 'robots.txt timed out (+0)'],
  missing: ['静态请求未执行', 'Static check not run'],
  clear: ['本机未见明显异常', 'No browser conflict seen'],
};

export function formatRuleTitle(code: Code, en: boolean): string {
  const pair = RULE_TITLES[code];
  return en ? pair[1] : pair[0];
}

export const SELLER_EXEMPT_HOSTING_CODES = new Set<Code>([
  'sublet',
  'vpnHost',
  'vps',
  'cloud',
  'gateFail',
]);

export type ResolvedRuleNote =
  | 'active'
  | 'seller_exempt'
  | 'self_info'
  | 'exempt'
  | 'context';

export interface ResolvedRule extends Rule {
  noteKind: ResolvedRuleNote;
}

/**
 * Single source of truth resolving rule delta, cap, severity, and tone for a given mode & Seller Center toggle.
 * Consumed by both assessTikTok() and getResolvedRuleTable().
 */
export function resolveRule(
  code: Code,
  mode: 'self' | 'lookup',
  isSeller: boolean,
): ResolvedRule {
  const base = BASE_RULES[code];
  if (isSeller && mode === 'self') {
    if (SELLER_EXEMPT_HOSTING_CODES.has(code)) {
      return {
        ...base,
        delta: 0,
        cap: null,
        severity: 'review',
        tone: 'warn',
        noteKind: 'seller_exempt',
      };
    }
    if (code === 'targetDiff' || code === 'tzDiff' || code === 'tzFar' || code === 'lang') {
      return {
        ...base,
        delta: 0,
        cap: null,
        severity: 'info',
        tone: 'neutral',
        noteKind: 'seller_exempt',
      };
    }
  }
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

/** Returns every rule applicable to the selected mode & purpose in evaluation priority order. */
export function getResolvedRuleTable(
  mode: 'self' | 'lookup',
  isSeller: boolean,
): ResolvedRule[] {
  const priority = mode === 'self' ? SELF_GROUP_PRIORITY : LOOKUP_GROUP_PRIORITY;
  return (Object.keys(BASE_RULES) as Code[])
    .filter((code) => mode === 'self' || BASE_RULES[code].scope === 'ip')
    .filter((code) => code !== 'clear')
    .map((code) => resolveRule(code, mode, isSeller))
    .sort((a, b) => {
      const gr = priority[a.group] - priority[b.group];
      if (gr !== 0) return gr;
      return a.order - b.order;
    });
}
