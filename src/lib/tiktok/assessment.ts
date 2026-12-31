/**
 * Pure isomorphic TikTok scenario assessment engine.
 * Evaluates IP-side residential/order-audit fit (Lookup) or local-environment fit (Self).
 * Zero React, DOM, network, clock reads, or side effects. Never mutates IpReport.
 */
import { SCORING_CONSTANTS } from '@/lib/scoring/rules-metadata';
import { classifyListedDnsblZone } from '@/lib/tools/address';
import type { IpReport } from '@/types/ipqc';
import {
  evaluateCountryCheck,
  evaluateZoneCheck,
  isReliableExitCountry,
  normalizeCountryCode,
} from './market';
import {
  ACTION_ANCHOR,
  LOOKUP_FACT_ORDER,
  LOOKUP_GROUP_PRIORITY,
  resolveRule,
  SELF_FACT_ORDER,
  SELF_GROUP_PRIORITY,
  STRONG_HOSTING_REASON_CODES,
  tierForScore,
  type Anchor,
  type Assessment,
  type Code,
  type CommonInput,
  type Fact,
  type FactKey,
  type Group,
  type Input,
  type Line,
  type LocalInput,
  type LookupInput,
  type LookupResult,
  type Rule,
  type SelfInput,
  type SelfResult,
  type Severity,
  type SixFacts,
  type Source,
  type Step,
  type Tone,
} from './rules';

interface RawCandidate {
  code: Code;
  sources: readonly Source[];
  observation?: Line['observation'];
  override?: Partial<Pick<Rule, 'delta' | 'cap' | 'severity' | 'tone' | 'action'>>;
  forceDisposition?: Line['disposition'];
  mergedInto?: Code | null;
  suspendReason?: Line['suspendReason'];
}

const SPECIALIZED_ACCESS_CODES = new Set<Code>([
  'tor',
  'proxy',
  'vpnExit',
  'sublet',
  'pool',
  'vpnHost',
  'tunnel',
  'vps',
  'cloud',
  'relay',
  'vpnLabel',
  'institution',
  'mobile',
]);

function makeLine(
  raw: RawCandidate,
  mode: 'self' | 'lookup',
  isSeller: boolean,
): Line {
  const resolved = resolveRule(raw.code, mode, isSeller);
  const { noteKind: _noteKind, ...baseRule } = resolved;
  const rule: Rule = raw.override ? { ...baseRule, ...raw.override } : baseRule;
  const defaultDisposition: Line['disposition'] =
    _noteKind === 'seller_exempt' ? 'exempt' : 'note';
  return {
    ...rule,
    sources: raw.sources,
    observation: raw.observation ?? {},
    disposition: raw.forceDisposition ?? defaultDisposition,
    mergedInto: raw.mergedInto ?? null,
    suspendReason: raw.suspendReason ?? null,
    effectiveDelta: 0,
    effectiveCap: null,
  };
}

function getIpFamily(ip: string | null | undefined): 4 | 6 | null {
  if (!ip) return null;
  const trimmed = ip.trim();
  if (!trimmed) return null;
  if (trimmed.includes(':')) return 6;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed)) return 4;
  return null;
}

function isNeighborAvailable(report: Readonly<IpReport>): boolean {
  return (
    report.version === 4 &&
    report.neighbor.level !== 'unknown' &&
    Boolean(report.neighbor.cidr24)
  );
}

function hasStrongHostingEvidence(input: CommonInput): boolean {
  if (
    input.report.ipType === 'datacenter' ||
    input.report.flags.isDatacenter ||
    input.report.score.breakdown.some((b) => b.id === 'datacenter_type')
  ) {
    return true;
  }
  return Object.values(input.residential.gates).some(
    (g) => g.status === 'fail' && STRONG_HOSTING_REASON_CODES.has(g.reasonCode),
  );
}

function hasIndependentProxyEvidence(report: Readonly<IpReport>): boolean {
  const f = report.flags;
  const proxyItems = report.score.breakdown.filter((b) => b.id === 'proxy_confirmed');
  const hasScoredProxyItem = proxyItems.some((b) => b.delta < 0);
  if (hasScoredProxyItem) return true;
  if (f.isBotProxy) return true;
  // Exclude XBL-only delta=0 proxy_confirmed mappings with no independent proxy flag.
  if (f.isProxy && proxyItems.length === 0) return true;
  return false;
}

function collectAccessCandidates(
  input: CommonInput,
  mode: 'self' | 'lookup',
  isSeller: boolean,
): RawCandidate[] {
  const out: RawCandidate[] = [];
  const { report, residential, dual } = input;
  const f = report.flags;
  const bd = report.score.breakdown;
  const hosting = hasStrongHostingEvidence(input);
  const hasVpnBackbone = bd.some((b) => b.id === 'vpn_backbone_asn');
  const hasDirtyVps =
    bd.some((b) => b.id === 'high_turnover_vps') && !f.infrastructureKind;
  const isSublet =
    dual === 'pseudo' || report.subleaseInfo?.status === 'subleased_hosting';
  const isRelay = Boolean(f.isRelay || report.ipTypeReasonCode === 'apple_private_relay');
  const isInstitution =
    report.ipType === 'business' ||
    report.ipType === 'education' ||
    report.ipType === 'government' ||
    report.ipTypeReasonCode === 'backbone_transit';
  const isMobile = Boolean(report.ipType === 'mobile' || f.isMobile);

  if (f.isTor) {
    out.push({ code: 'tor', sources: ['anonymous', 'network'] });
  }
  if (hasIndependentProxyEvidence(report) && !f.isResidentialProxy) {
    out.push({ code: 'proxy', sources: ['anonymous', 'network'] });
  }
  if (f.isVpn && f.vpnLabelKind === 'verified_exit') {
    out.push({ code: 'vpnExit', sources: ['anonymous', 'network'] });
  }
  if (isSublet) {
    out.push({
      code: 'sublet',
      sources: ['dual', 'registry', 'gates'],
      forceDisposition: isSeller ? 'exempt' : undefined,
    });
  }
  if (f.isResidentialProxy) {
    out.push({ code: 'pool', sources: ['anonymous'] });
  }
  if (hasVpnBackbone && hosting) {
    out.push({
      code: 'vpnHost',
      sources: ['asn', 'network'],
      forceDisposition: isSeller ? 'exempt' : undefined,
    });
  }
  if (f.isWarp) {
    out.push({ code: 'tunnel', sources: ['anonymous', 'network'] });
  }
  if (hasDirtyVps && !f.isWarp) {
    out.push({
      code: 'vps',
      sources: ['asn', 'network'],
      forceDisposition: isSeller ? 'exempt' : undefined,
    });
  }
  if (hosting && !f.infrastructureKind) {
    out.push({
      code: 'cloud',
      sources: ['network', 'gates'],
      forceDisposition: isSeller ? 'exempt' : undefined,
    });
  }
  if (isRelay) {
    out.push({ code: 'relay', sources: ['anonymous', 'network'] });
  }
  if (
    !hasVpnBackbone &&
    (f.vpnLabelKind === 'server_entry' ||
      f.vpnLabelKind === 'external_labeled' ||
      (f.isVpn && f.vpnLabelKind !== 'verified_exit'))
  ) {
    out.push({ code: 'vpnLabel', sources: ['anonymous'] });
  } else if (hasVpnBackbone && !hosting) {
    out.push({ code: 'vpnLabel', sources: ['asn'] });
  }

  if (isInstitution && !hosting) {
    out.push({
      code: 'institution',
      sources: ['network'],
    });
  }
  if (isMobile) {
    out.push({
      code: 'mobile',
      sources: ['network'],
    });
  }

  // Gate 1 fallback only fires when Gates 2–4 fail independently OR Gate 1 failed without a specialized rule.
  const gatesArr = Object.values(residential.gates);
  const gate1 = gatesArr.find((g) => g.gateNumber === 1) ?? gatesArr[0];
  const passCount = gatesArr.filter((g) => g.status === 'pass').length;
  const failCount = gatesArr.filter((g) => g.status === 'fail').length;
  const unknownCount = gatesArr.filter((g) => g.status === 'unknown').length;
  const g234Fail = gatesArr.some((g) => g.gateNumber >= 2 && g.status === 'fail');
  const gate1Fail = gate1?.status === 'fail';
  const specializedCodes = out
    .filter((c) => SPECIALIZED_ACCESS_CODES.has(c.code))
    .map((c) => c.code);
  const hasSpecializedAccess = specializedCodes.length > 0;
  const isXblOnlyProxyFail =
    gate1Fail &&
    gate1.reasonCode === 'proxy_exit' &&
    !hasIndependentProxyEvidence(report) &&
    !f.isResidentialProxy &&
    !f.isBotProxy;

  if (g234Fail) {
    out.push({
      code: 'gateFail',
      sources: ['gates'],
      observation: { pass: passCount, fail: failCount, unknown: unknownCount },
      forceDisposition: isSeller ? 'exempt' : undefined,
    });
  } else if (gate1Fail && !isXblOnlyProxyFail) {
    if (hasSpecializedAccess) {
      // Preserve Gate 1 provenance explicitly as merged into the specialized rule instead of overriding it.
      const primarySpecialized = [...specializedCodes].sort(
        (a, b) => resolveRule(a, mode, isSeller).order - resolveRule(b, mode, isSeller).order,
      )[0];
      out.push({
        code: 'gateFail',
        sources: ['gates'],
        observation: { pass: passCount, fail: failCount, unknown: unknownCount },
        forceDisposition: 'merged',
        mergedInto: primarySpecialized,
      });
    } else {
      out.push({
        code: 'gateFail',
        sources: ['gates'],
        observation: { pass: passCount, fail: failCount, unknown: unknownCount },
        forceDisposition: isSeller ? 'exempt' : undefined,
      });
    }
  }

  if (out.length === 0) {
    if (
      residential.verdict === '真住宅' &&
      (report.ipType === 'residential' || dual === 'verified')
    ) {
      out.push({
        code: 'accessOk',
        sources: dual === 'verified' ? ['gates', 'dual'] : ['gates'],
        observation: { pass: passCount, fail: failCount, unknown: unknownCount },
      });
    } else if (report.anonymousNetwork?.overallState === 'hint_only') {
      out.push({
        code: 'hint',
        sources: ['anonymous'],
        observation: { pass: passCount, fail: failCount, unknown: unknownCount },
      });
    } else {
      out.push({
        code: 'accessUnknown',
        sources: ['gates', 'registry'],
        observation: { pass: passCount, fail: failCount, unknown: unknownCount },
        forceDisposition: 'unavailable',
      });
    }
  } else if (unknownCount > 0 && failCount === 0) {
    out.push({
      code: 'accessUnknown',
      sources: ['gates', 'registry'],
      observation: { pass: passCount, fail: failCount, unknown: unknownCount },
      forceDisposition: 'unavailable',
    });
  }

  return out;
}

function collectOriginCandidates(input: CommonInput): RawCandidate[] {
  const out: RawCandidate[] = [];
  const { report } = input;
  const reg = normalizeCountryCode(report.nativeCheck.registeredCountry);
  const loc = normalizeCountryCode(report.nativeCheck.locatedCountry);
  const geoSplit =
    ((report.geo.sourceCount ?? 0) >= 2 && report.geo.discrepancyLevel === 'country') ||
    (report.geo.hasDiscrepancy &&
      Boolean(reg && loc && reg !== loc && report.geo.discrepancyLevel !== 'city'));

  if (geoSplit) {
    out.push({
      code: 'geoSplit',
      sources: ['geo'],
      observation: { n: report.geo.sourceCount },
    });
  }
  if (report.nativeCheck.status === 'broadcast' && reg && loc && reg !== loc) {
    out.push({ code: 'broadcast', sources: ['geo', 'registry'] });
  }
  if (report.geo.discrepancyLevel === 'city') {
    out.push({
      code: 'city',
      sources: ['geo'],
      observation: { n: report.geo.sourceCount },
    });
  }
  if (out.length === 0) {
    if (report.nativeCheck.status === 'native' && reg && loc && reg === loc) {
      out.push({
        code: 'native',
        sources: ['geo', 'registry'],
        observation: { n: report.geo.sourceCount },
        override:
          (report.geo.sourceCount ?? 0) < 2
            ? { tone: 'neutral' }
            : undefined,
      });
    } else {
      out.push({
        code: 'geoUnknown',
        sources: ['geo'],
        observation: { n: report.geo.sourceCount },
        forceDisposition: 'unavailable',
      });
    }
  }
  return out;
}

function collectReputationCandidates(input: CommonInput): RawCandidate[] {
  const out: RawCandidate[] = [];
  const { report, lists, pblCount } = input;
  const f = report.flags;
  const cleanDnsbl = lists.zones.filter((z) => z.status === 'clean').length;

  // Deduplicate live abuse zones by normalized zoneId (ignoring Tor zone already counted in access).
  const seenAbuseZones = new Set<string>();
  for (const z of lists.zones) {
    if (z.status !== 'listed') continue;
    if (classifyListedDnsblZone(z, report) !== 'abuse') continue;
    if (f.isTor && z.category === 'tor_exit') continue;
    const key = (z.zoneId || z.name).trim().toLowerCase();
    seenAbuseZones.add(key);
  }

  const dropActive = Boolean(
    f.inSpamhausDrop || f.inSpamhausDropOffline || f.inAsnDrop,
  );
  const ipsumHits = typeof f.ipsumHits === 'number' ? f.ipsumHits : 0;
  const bitwireListed = lists.offline.some(
    (entry) => entry.name === 'Bitwire' && entry.status === 'listed',
  );
  const externalAbuseHint = Boolean(
    report.score.breakdown.some(
      (b) =>
        b.id === 'external_abuser' ||
        b.id === 'external_abuse' ||
        b.id === 'abuse_hint',
    ) ||
      (f.isAbuser && !f.infrastructureKind),
  );

  // Exclude ZEN DROP from general live abuse count when DROP itself already fires.
  let liveAbuseCount = seenAbuseZones.size;
  if (dropActive && seenAbuseZones.has('spamhaus_zen')) {
    liveAbuseCount = Math.max(0, liveAbuseCount - 1);
  }

  const offlineAbuseSources =
    (bitwireListed ? 1 : 0) + (ipsumHits >= 2 ? 1 : 0);
  const totalIndependentAbuse = liveAbuseCount + offlineAbuseSources;

  if (dropActive) {
    out.push({
      code: 'drop',
      sources: f.inSpamhausDropOffline || f.inAsnDrop ? ['offline', 'live'] : ['live'],
      observation: { live: liveAbuseCount, offline: lists.offlineHits },
    });
  }
  if (totalIndependentAbuse >= 2 || ipsumHits >= 3) {
    out.push({
      code: 'multiAbuse',
      sources:
        liveAbuseCount > 0 && offlineAbuseSources > 0
          ? ['live', 'offline']
          : liveAbuseCount > 0
            ? ['live']
            : ['offline'],
      observation: {
        n: Math.max(totalIndependentAbuse, ipsumHits),
        live: liveAbuseCount,
        offline: lists.offlineHits,
        answered: lists.answered,
        failed: lists.failed,
      },
    });
  } else if (liveAbuseCount === 1 || bitwireListed || ipsumHits === 2) {
    out.push({
      code: 'abuse',
      sources: liveAbuseCount > 0 ? ['live'] : ['offline'],
      observation: {
        n: 1,
        live: liveAbuseCount,
        offline: lists.offlineHits,
        answered: lists.answered,
        failed: lists.failed,
      },
    });
  } else if (ipsumHits === 1 || externalAbuseHint) {
    out.push({
      code: 'weakList',
      sources: ipsumHits === 1 ? ['offline'] : ['anonymous'],
      observation: {
        n: Math.max(ipsumHits, 1),
        answered: lists.answered,
        failed: lists.failed,
      },
    });
  }

  if (pblCount > 0) {
    out.push({
      code: 'pbl',
      sources: ['live'],
      observation: { n: pblCount, answered: lists.answered },
      forceDisposition: 'exempt',
    });
  }
  const nonPblPolicy = Math.max(0, lists.policyNoticeCount - pblCount);
  if (nonPblPolicy > 0) {
    out.push({
      code: 'policy',
      sources: ['live'],
      observation: { n: nonPblPolicy, answered: lists.answered },
      forceDisposition: 'exempt',
    });
  }

  const effectiveReputationData =
    lists.answered > 0 || lists.offlineClean > 0 || lists.offlineHits > 0;
  if (out.filter((c) => c.code !== 'pbl' && c.code !== 'policy').length === 0) {
    if (effectiveReputationData) {
      out.push({
        code: 'noHits',
        sources:
          lists.answered > 0 && lists.offlineClean > 0
            ? ['live', 'offline']
            : lists.answered > 0
              ? ['live']
              : ['offline'],
        observation: {
          answered: lists.answered,
          failed: lists.failed,
          n: cleanDnsbl,
          offline: lists.offlineHits,
        },
        override:
          lists.answered < 2 || !lists.offlineAvailable || lists.offlineUnavailable > 0
            ? { tone: 'neutral' }
            : undefined,
      });
    } else {
      out.push({
        code: 'listsUnknown',
        sources: ['live', 'offline'],
        observation: { answered: lists.answered, failed: lists.failed },
        forceDisposition: 'unavailable',
      });
    }
  }
  return out;
}

function collectNeighborCandidates(input: CommonInput): RawCandidate[] {
  const out: RawCandidate[] = [];
  const { report } = input;
  if (report.version === 6) {
    out.push({ code: 'v6na', sources: ['neighbor'], forceDisposition: 'exempt' });
  } else if (!isNeighborAvailable(report)) {
    out.push({
      code: 'neighborsUnknown',
      sources: ['neighbor'],
      forceDisposition: 'unavailable',
    });
  } else {
    const nb = report.neighbor;
    if (nb.level === 'heavy') {
      out.push({
        code: 'heavy',
        sources: ['neighbor'],
        observation: { n: nb.flaggedCount, hi: nb.highConfidenceCount },
      });
    } else if (nb.level === 'elevated') {
      out.push({
        code: 'elevated',
        sources: ['neighbor'],
        observation: { n: nb.flaggedCount, hi: nb.highConfidenceCount },
      });
    } else if (nb.level === 'low' && nb.flaggedCount > 0) {
      out.push({
        code: 'low',
        sources: ['neighbor'],
        observation: { n: nb.flaggedCount, hi: nb.highConfidenceCount },
      });
    } else {
      out.push({
        code: 'none',
        sources: ['neighbor'],
        observation: { n: 0, hi: 0 },
      });
    }
  }

  if (
    report.asnTraffic &&
    report.asnTraffic.humanRatio !== null &&
    report.asnTraffic.botRatio !== null
  ) {
    out.push({
      code: 'asnContext',
      sources: ['asn'],
      observation: { n: Math.round(report.asnTraffic.botRatio * 100) },
      forceDisposition: 'note',
    });
  }
  return out;
}

function resolveGroupWinners(
  rawCandidates: RawCandidate[],
  mode: 'self' | 'lookup',
  isSeller: boolean,
): {
  lines: Line[];
  winnersByGroup: Map<Group, Line>;
} {
  const lines = rawCandidates.map((c) => makeLine(c, mode, isSeller));
  const byGroup = new Map<Group, Line[]>();
  for (const line of lines) {
    const list = byGroup.get(line.group);
    if (list) list.push(line);
    else byGroup.set(line.group, [line]);
  }

  const winnersByGroup = new Map<Group, Line>();
  for (const [group, items] of byGroup.entries()) {
    // Only consider active/non-exempt/non-unavailable/non-pre-merged items for penalties.
    const scored = items.filter(
      (l) =>
        l.disposition !== 'exempt' &&
        l.disposition !== 'unavailable' &&
        l.disposition !== 'merged' &&
        (l.delta < 0 || l.cap !== null),
    );
    if (scored.length === 0) {
      const nonMerged = items.filter((l) => l.disposition !== 'merged');
      const pool = nonMerged.length > 0 ? nonMerged : items;
      const preferred = pool.filter((l) => l.severity === 'review');
      const first = [...(preferred.length > 0 ? preferred : pool)].sort((a, b) => a.order - b.order)[0];
      if (first) winnersByGroup.set(group, first);
      continue;
    }

    scored.sort((a, b) => {
      const capA = a.cap ?? 101;
      const capB = b.cap ?? 101;
      if (capA !== capB) return capA - capB;
      const absA = Math.abs(a.delta);
      const absB = Math.abs(b.delta);
      if (absA !== absB) return absB - absA;
      return a.order - b.order;
    });

    const winner = scored[0];
    winner.disposition = 'counted';
    winner.effectiveDelta = winner.delta;
    winner.effectiveCap = winner.cap;
    winnersByGroup.set(group, winner);

    for (const loser of scored.slice(1)) {
      loser.disposition = 'merged';
      loser.mergedInto = winner.code;
      loser.effectiveDelta = 0;
      loser.effectiveCap = null;
    }
    for (const preMerged of items) {
      if (preMerged.disposition === 'merged' && preMerged.mergedInto !== winner.code) {
        preMerged.mergedInto = winner.code;
      }
    }
  }

  return { lines, winnersByGroup };
}

function sortLinesByModePriority(
  mode: 'self' | 'lookup',
  items: readonly Line[],
): Line[] {
  const priority = mode === 'self' ? SELF_GROUP_PRIORITY : LOOKUP_GROUP_PRIORITY;
  return [...items].sort((a, b) => {
    const gr = priority[a.group] - priority[b.group];
    if (gr !== 0) return gr;
    return a.order - b.order;
  });
}

function worstTone(tones: readonly Tone[]): Tone {
  if (tones.includes('bad')) return 'bad';
  if (tones.includes('warn')) return 'warn';
  if (tones.includes('neutral')) return 'neutral';
  return 'ok';
}

function buildSteps(
  mode: 'self' | 'lookup',
  lines: readonly Line[],
  missing: readonly Source[],
  status: Assessment['status'],
  rdap: CommonInput['rdap'],
): Step[] {
  const priority = mode === 'self' ? SELF_GROUP_PRIORITY : LOOKUP_GROUP_PRIORITY;
  const seen = new Set<string>();
  const steps: Step[] = [];

  const sevRank: Record<Severity, number> = { hard: 0, review: 1, info: 2 };
  const dispRank: Record<Line['disposition'], number> = {
    counted: 0,
    note: 1,
    exempt: 2,
    merged: 3,
    unavailable: 4,
  };
  const candidates = lines
    .filter((l) => l.action !== null)
    .filter((l) => l.severity !== 'info' || l.code === 'accessUnknown' || l.code === 'listsUnknown' || l.code === 'geoUnknown')
    .filter((l) => {
      // Skip losers merged into a winner with the exact same action.
      if (l.disposition === 'merged' && l.mergedInto) {
        const winner = lines.find((w) => w.code === l.mergedInto);
        if (winner && winner.action === l.action) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const sr = sevRank[a.severity] - sevRank[b.severity];
      if (sr !== 0) return sr;
      const dr = dispRank[a.disposition] - dispRank[b.disposition];
      if (dr !== 0) return dr;
      const gr = priority[a.group] - priority[b.group];
      if (gr !== 0) return gr;
      return a.order - b.order;
    });

  for (const line of candidates) {
    let action = line.action!;
    if (action === 'rdap' && (rdap === 'done' || rdap === 'failed')) {
      action = 'access';
    }
    const anchor: Anchor | null = ACTION_ANCHOR[action];
    const dedupKey = `${action}|${anchor ?? ''}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    steps.push({
      action,
      cause: line.code,
      severity: line.severity,
      scope: line.scope,
      anchor,
    });
  }

  if (status === 'insufficient' || (missing.length > 0 && steps.length === 0)) {
    const k = 'retest|';
    if (!seen.has(k)) {
      steps.push({
        action: 'retest',
        cause: null,
        severity: 'info',
        scope: mode === 'self' ? 'local' : 'ip',
        anchor: null,
      });
    }
  }

  return steps;
}

export function finalizeScores(
  lines: Line[],
  statusBeforeTierGate: 'pending' | 'insufficient' | 'partial' | 'complete',
): {
  status: 'pending' | 'insufficient' | 'partial' | 'complete';
  subtotal: number | null;
  ruleCap: number | null;
  appliedCap: number | null;
  limiting: Code[];
  score: number | null;
  tier: Assessment['tier'];
} {
  if (statusBeforeTierGate === 'pending' || statusBeforeTierGate === 'insufficient') {
    return {
      status: statusBeforeTierGate,
      subtotal: null,
      ruleCap: null,
      appliedCap: null,
      limiting: [],
      score: null,
      tier: null,
    };
  }

  const deltaSum = lines.reduce((sum, l) => sum + l.effectiveDelta, 0);
  const subtotal = Math.max(0, 100 + deltaSum);
  const capCandidates = lines.filter((l) => l.effectiveCap !== null);
  const ruleCap =
    capCandidates.length > 0
      ? Math.min(...capCandidates.map((l) => l.effectiveCap as number))
      : null;
  const limiting =
    ruleCap !== null
      ? capCandidates.filter((l) => l.effectiveCap === ruleCap).map((l) => l.code)
      : [];
  const rawScore = ruleCap !== null ? Math.min(subtotal, ruleCap) : subtotal;

  // Withhold Tier 4 green score when coverage is partial so unknown gaps never look clean.
  if (statusBeforeTierGate === 'partial' && rawScore >= 90) {
    return {
      status: 'partial',
      subtotal,
      ruleCap,
      appliedCap: null,
      limiting,
      score: null,
      tier: null,
    };
  }

  const appliedCap = ruleCap !== null && subtotal > ruleCap ? ruleCap : null;
  return {
    status: statusBeforeTierGate,
    subtotal,
    ruleCap,
    appliedCap,
    limiting: appliedCap !== null ? limiting : [],
    score: rawScore,
    tier: tierForScore(rawScore),
  };
}

export interface AnonymousCoverageAnalysis {
  incomplete: boolean;
  quotaExempted: boolean;
  answeredExt: number;
  quotaExt: number;
  anyCached: boolean;
}

function isAnonRowReturned(state: string): boolean {
  return state === 'clean' || state === 'cached' || state === 'hit';
}

function isExtVoteReturned(status: string): boolean {
  return status === 'clean' || status === 'hit';
}

const SHARED_UPSTREAM_MAX_AGE_MS = 72 * 60 * 60 * 1000;

function parseIsoMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function analyzeAnonymousCoverage(report: Readonly<IpReport>): AnonymousCoverageAnalysis {
  const anon = report.anonymousNetwork;
  const ext = report.externalConsensus;
  const emptyIncomplete: AnonymousCoverageAnalysis = {
    incomplete: true,
    quotaExempted: false,
    answeredExt: 0,
    quotaExt: 0,
    anyCached: false,
  };

  if (!anon && !ext) {
    return {
      incomplete: Boolean(report.dataFreshness.degraded),
      quotaExempted: false,
      answeredExt: 0,
      quotaExt: 0,
      anyCached: false,
    };
  }

  if (!anon || !ext || report.dataFreshness.degraded) {
    return emptyIncomplete;
  }

  const anonRows = anon.rows ?? [];
  const extSources = ext.sources ?? [];

  const ownRows = anonRows.filter((r) => r.group === 'own_list');
  if (ownRows.length === 0 || ownRows.some((r) => !isAnonRowReturned(r.state))) {
    return emptyIncomplete;
  }

  const unavailRows = anonRows.filter((r) => r.state === 'unavailable');
  const unavailSources = extSources.filter((s) => s.status === 'unavailable');
  if (
    unavailRows.some((r) => r.unavailableReason !== 'quota_exhausted') ||
    unavailSources.some((s) => s.unavailableReason !== 'quota_exhausted')
  ) {
    return emptyIncomplete;
  }

  if (
    unavailRows.length === 0 &&
    unavailSources.length === 0 &&
    anon.overallState === 'partial_unavailable'
  ) {
    return emptyIncomplete;
  }

  // Group votes by source id (order-independent, deduplicated); reject contradictory statuses.
  const votesById = new Map<string, typeof extSources>();
  for (const s of extSources) {
    if (!s.id) return emptyIncomplete;
    const list = votesById.get(s.id) ?? [];
    if (list.length > 0 && list[0].status !== s.status) {
      return emptyIncomplete;
    }
    list.push(s);
    votesById.set(s.id, list);
  }

  // Group external display rows by sourceId; skip pure offline hint row 'avastel_1d'.
  const rowsById = new Map<string, typeof anonRows>();
  for (const r of anonRows) {
    if (r.group !== 'external') continue;
    if (r.sourceId === 'avastel_1d') continue;
    if (!r.sourceId || !votesById.has(r.sourceId)) {
      return emptyIncomplete;
    }
    const list = rowsById.get(r.sourceId) ?? [];
    list.push(r);
    rowsById.set(r.sourceId, list);
  }

  const refMs = parseIsoMs(report.queriedAt) ?? Date.now();
  const explicitExpMs = parseIsoMs(report.dataFreshness.cacheExpiresAt);
  const upstreamObsMs = parseIsoMs(report.dataFreshness.upstreamObservedAt);
  const upstreamExpMs = upstreamObsMs !== null ? upstreamObsMs + SHARED_UPSTREAM_MAX_AGE_MS : null;
  const reportExpiresMs =
    explicitExpMs !== null && upstreamExpMs !== null
      ? Math.min(explicitExpMs, upstreamExpMs)
      : explicitExpMs ?? upstreamExpMs;

  if (reportExpiresMs !== null && reportExpiresMs <= refMs) {
    return emptyIncomplete;
  }

  const validOnlineIds = new Set<string>();
  const quotaExhaustedIds = new Set<string>();
  let anyValidCached = false;

  for (const [id, votesForId] of votesById) {
    const rowsForId = rowsById.get(id);
    if (!rowsForId || rowsForId.length === 0) {
      return emptyIncomplete;
    }
    const status = votesForId[0].status;
    if (status === 'unavailable') {
      if (
        !votesForId.every((v) => v.unavailableReason === 'quota_exhausted') ||
        !rowsForId.every(
          (r) => r.state === 'unavailable' && r.unavailableReason === 'quota_exhausted',
        )
      ) {
        return emptyIncomplete;
      }
      quotaExhaustedIds.add(id);
    } else if (status === 'skipped') {
      if (!rowsForId.every((r) => r.state === 'skipped')) {
        return emptyIncomplete;
      }
    } else if (isExtVoteReturned(status)) {
      if (!rowsForId.every((r) => isAnonRowReturned(r.state))) {
        return emptyIncomplete;
      }
      const isCached =
        votesForId.some((v) => Boolean(v.cached)) ||
        rowsForId.some((r) => r.state === 'cached');
      if (isCached) {
        const rawTimes = [
          ...votesForId.flatMap((v) => [v.observedAt, v.cachedAt]),
          ...rowsForId.flatMap((r) => [r.observedAt, r.cachedAt]),
        ];
        if (
          rawTimes.some(
            (raw) => typeof raw === 'string' && raw.trim().length > 0 && parseIsoMs(raw) === null,
          )
        ) {
          return emptyIncomplete;
        }
        const obsCandidates = rawTimes
          .map(parseIsoMs)
          .filter((ms): ms is number => ms !== null);
        if (obsCandidates.length === 0 && reportExpiresMs === null) {
          return emptyIncomplete;
        }
        const earliestObsMs = obsCandidates.length > 0 ? Math.min(...obsCandidates) : null;
        if (earliestObsMs !== null && earliestObsMs + SHARED_UPSTREAM_MAX_AGE_MS <= refMs) {
          return emptyIncomplete;
        }
        anyValidCached = true;
      }
      validOnlineIds.add(id);
    } else {
      return emptyIncomplete;
    }
  }

  if (validOnlineIds.size === 0) {
    return emptyIncomplete;
  }

  return {
    incomplete: false,
    quotaExempted: quotaExhaustedIds.size > 0,
    answeredExt: validOnlineIds.size,
    quotaExt: quotaExhaustedIds.size,
    anyCached: anyValidCached,
  };
}

function isAnonymousCoverageIncomplete(report: Readonly<IpReport>): boolean {
  return analyzeAnonymousCoverage(report).incomplete;
}

function collectIpMissing(input: CommonInput): Source[] {
  const missing: Source[] = [];
  const { report, residential, lists } = input;
  if (residential.verdict === '无法确认') missing.push('gates');
  if (!normalizeCountryCode(report.geo.primary.countryCode) || report.geo.discrepancyLevel === 'country') {
    missing.push('geo');
  }
  if (report.nativeCheck.status === 'unknown') missing.push('registry');
  if (lists.answered < 2) missing.push('live');
  if (!lists.offlineAvailable || lists.offlineUnavailable > 0) missing.push('offline');
  if (isAnonymousCoverageIncomplete(report)) {
    missing.push('anonymous');
  }
  if (report.version === 4 && !isNeighborAvailable(report)) missing.push('neighbor');
  if (report.dataFreshness.degraded && !missing.includes('live')) missing.push('live');
  return missing;
}

function buildLookupAssessment(input: LookupInput): LookupResult {
  const { report, residential, dual, lists } = input;
  const country = evaluateCountryCheck('lookup', input.market, report);
  const candidates: RawCandidate[] = [
    ...collectAccessCandidates(input, 'lookup', false),
    ...collectOriginCandidates(input),
    ...collectReputationCandidates(input),
    ...collectNeighborCandidates(input),
  ];

  if (input.market.kind === 'none') {
    candidates.push({ code: 'off', sources: ['selection'] });
  } else if (country.comparison === 'different') {
    candidates.push({
      code: 'targetDiff',
      sources: ['selection', 'geo'],
    });
  } else if (country.comparison === 'same') {
    candidates.push({ code: 'targetSame', sources: ['selection', 'geo'] });
  } else {
    candidates.push({
      code: 'targetUnknown',
      sources: ['selection', 'geo'],
      forceDisposition: 'unavailable',
    });
  }

  const { lines, winnersByGroup } = resolveGroupWinners(candidates, 'lookup', false);
  const missing = collectIpMissing(input);
  if (input.market.kind === 'manual' && country.comparison === 'uncertain' && !missing.includes('selection')) {
    missing.push('selection');
  }
  const hasReputationEvidence =
    lists.answered > 0 || lists.offlineClean > 0 || lists.offlineHits > 0;
  const validPurity =
    !report.score.insufficientEvidence &&
    typeof report.score.value === 'number' &&
    Number.isFinite(report.score.value);

  let cause: LookupResult['cause'] = null;
  let statusBeforeGate: 'insufficient' | 'partial' | 'complete' = 'complete';
  if (report.isPrivate) {
    statusBeforeGate = 'insufficient';
    cause = 'private';
  } else if (report.flags.infrastructureKind) {
    statusBeforeGate = 'insufficient';
    cause = 'infrastructure';
  } else if (!validPurity || report.score.evidenceCount < SCORING_CONSTANTS.minEvidenceCount) {
    statusBeforeGate = 'insufficient';
    cause = 'sources';
  } else if (report.ipType === 'unknown' && residential.verdict === '无法确认') {
    statusBeforeGate = 'insufficient';
    cause = 'network';
  } else if (!hasReputationEvidence) {
    statusBeforeGate = 'insufficient';
    cause = 'reputation';
  } else if (missing.length > 0) {
    statusBeforeGate = 'partial';
    cause = missing.includes('gates') ? 'rdap' : 'sources';
  }

  const scored = finalizeScores(lines, statusBeforeGate);
  const hard = sortLinesByModePriority(
    'lookup',
    [...winnersByGroup.values()].filter((l) => l.severity === 'hard' && l.disposition === 'counted'),
  ).map((l) => l.code);
  const reviews = sortLinesByModePriority(
    'lookup',
    [...winnersByGroup.values()].filter((l) => l.severity === 'review' && l.disposition === 'counted'),
  ).map((l) => l.code);

  const factMap: Record<FactKey, Fact> = {
    residence: {
      key: 'residence',
      tone: winnersByGroup.get('access')?.tone ?? 'neutral',
      anchor: 'tk-access',
      codes: lines.filter((l) => l.group === 'access').map((l) => l.code),
    },
    dual: {
      key: 'dual',
      tone: dual === 'pseudo' ? 'bad' : dual === 'verified' ? 'ok' : 'neutral',
      anchor: 'tk-access',
      codes: lines.filter((l) => l.code === 'sublet' || l.code === 'accessOk').map((l) => l.code),
    },
    origin: {
      key: 'origin',
      tone: winnersByGroup.get('origin')?.tone ?? 'neutral',
      anchor: 'tk-origin',
      codes: lines.filter((l) => l.group === 'origin').map((l) => l.code),
    },
    market: {
      key: 'market',
      tone: winnersByGroup.get('market')?.tone ?? 'neutral',
      anchor: 'tk-market',
      codes: lines.filter((l) => l.group === 'market').map((l) => l.code),
    },
    lists: {
      key: 'lists',
      tone: worstTone([
        winnersByGroup.get('reputation')?.tone ?? 'neutral',
        ...(lines.some((l) => ['tor', 'proxy', 'vpnExit', 'pool', 'vpnHost', 'tunnel', 'vpnLabel'].includes(l.code))
          ? [winnersByGroup.get('access')?.tone ?? 'neutral']
          : []),
      ]),
      anchor: 'tk-lists',
      codes: lines.filter((l) => l.group === 'reputation').map((l) => l.code),
    },
    neighbors: {
      key: 'neighbors',
      tone: winnersByGroup.get('neighbors')?.tone ?? 'neutral',
      anchor: 'tk-neighbors',
      codes: lines.filter((l) => l.group === 'neighbors').map((l) => l.code),
    },
    route: { key: 'route', tone: 'neutral', anchor: 'tk-route', codes: [] },
    integrity: { key: 'integrity', tone: 'neutral', anchor: 'tk-locale-panel', codes: [] },
    reach: { key: 'reach', tone: 'neutral', anchor: 'tk-reach', codes: [] },
  };

  const facts = LOOKUP_FACT_ORDER.map((k) => factMap[k]) as unknown as SixFacts;
  const steps = buildSteps('lookup', lines, missing, scored.status, input.rdap);

  return {
    mode: 'lookup',
    market: input.market,
    country,
    status: scored.status,
    cause,
    base: 100,
    subtotal: scored.subtotal,
    ruleCap: scored.ruleCap,
    appliedCap: scored.appliedCap,
    limiting: scored.limiting,
    score: scored.score,
    tier: scored.tier,
    purity: validPurity ? report.score.value : null,
    hard,
    reviews,
    missing,
    lines,
    facts,
    steps,
    canStop: false,
  };
}

function collectLocalCandidates(
  local: LocalInput,
  country: ReturnType<typeof evaluateCountryCheck>,
  zone: ReturnType<typeof evaluateZoneCheck>,
  isSeller: boolean,
  marketDiffFired: boolean,
  geoSplitFired: boolean,
  autoMode: boolean,
): {
  candidates: RawCandidate[];
  localMissing: Source[];
  hasValidLocalObs: boolean;
  robotsReachable: boolean;
  routingVerifiedClean: boolean;
} {
  const candidates: RawCandidate[] = [];
  const localMissing: Source[] = [];
  let validObs = 0;

  // Clock consistency (Date vs Intl or environment utc_offset severe)
  const dateOff = local.fp?.locale.dateOffsetMinutes ?? null;
  const intlOff = local.fp?.locale.intlOffsetMinutes ?? null;
  const clockDelta =
    dateOff !== null && intlOff !== null ? Math.abs(dateOff - intlOff) : null;
  const utcEnvItem = local.environment?.items.find((i) => i.id === 'utc_offset');
  const clockBad =
    utcEnvItem?.status === 'severe' || (clockDelta !== null && clockDelta > 15);
  if (clockBad) {
    validObs += 1;
    candidates.push({
      code: 'clockGap',
      sources: ['clock'],
      observation: clockDelta !== null ? { minutes: clockDelta } : {},
    });
  } else if (clockDelta !== null || (utcEnvItem && utcEnvItem.status !== 'unknown')) {
    validObs += 1;
  } else {
    localMissing.push('clock');
  }

  // Browser integrity signals
  if (local.fpState === 'done' && local.fp) {
    validObs += 1;
    const bs = local.fp.browserSignals;
    if (bs.webdriver) candidates.push({ code: 'driver', sources: ['browser'] });
    if (local.fp.integrity.iframeTamperDetected) candidates.push({ code: 'iframe', sources: ['browser'] });
    if (bs.headlessHints.length > 0) {
      candidates.push({
        code: 'headless',
        sources: ['browser'],
        observation: { n: bs.headlessHints.length },
      });
    }
    if (bs.platformConsistency === 'mismatch') {
      candidates.push({ code: 'platform', sources: ['browser'] });
    }
  } else {
    localMissing.push('browser');
  }

  // Locale / timezone comparison (Seller Center emits a single `off` in marketCandidates)
  if (!isSeller) {
    if (zone.basis === 'unknown' || zone.deltaMinutes === null) {
      if (zone.deltaMinutes === null) localMissing.push('zone');
      candidates.push({
        code: 'tzUnknown',
        sources: ['zone'],
        forceDisposition: 'unavailable',
      });
    } else {
      validObs += 1;
      const suspendTzPenalty =
        marketDiffFired || clockBad || (autoMode && geoSplitFired) || country.comparison === 'uncertain';
      if (zone.deltaMinutes === 0) {
        candidates.push({
          code: 'tzExact',
          sources: ['zone'],
          observation: { minutes: 0 },
        });
      } else if (zone.deltaMinutes <= 60) {
        candidates.push({
          code: 'tzNear',
          sources: ['zone'],
          observation: { minutes: zone.deltaMinutes },
        });
      } else if (zone.deltaMinutes <= 180) {
        const tzPauseReason: Line['suspendReason'] = !marketDiffFired && suspendTzPenalty
          ? clockBad
            ? 'clock'
            : autoMode && geoSplitFired
              ? 'geo_split'
              : 'location_uncertain'
          : null;
        candidates.push({
          code: 'tzDiff',
          sources: ['zone'],
          observation: { minutes: zone.deltaMinutes },
          override: suspendTzPenalty
            ? { delta: 0, cap: null, severity: 'info', tone: 'neutral' }
            : undefined,
          forceDisposition: marketDiffFired
            ? 'merged'
            : tzPauseReason
              ? 'exempt'
              : undefined,
          mergedInto: marketDiffFired ? 'targetDiff' : null,
          suspendReason: tzPauseReason,
        });
      } else {
        const tzPauseReason: Line['suspendReason'] = !marketDiffFired && suspendTzPenalty
          ? clockBad
            ? 'clock'
            : autoMode && geoSplitFired
              ? 'geo_split'
              : 'location_uncertain'
          : null;
        candidates.push({
          code: 'tzFar',
          sources: ['zone'],
          observation: { minutes: zone.deltaMinutes },
          override: suspendTzPenalty
            ? { delta: 0, cap: null, severity: 'info', tone: 'neutral' }
            : undefined,
          forceDisposition: marketDiffFired
            ? 'merged'
            : tzPauseReason
              ? 'exempt'
              : undefined,
          mergedInto: marketDiffFired ? 'targetDiff' : null,
          suspendReason: tzPauseReason,
        });
      }
    }
  }

  if (!isSeller && zone.language === 'other') {
    candidates.push({ code: 'lang', sources: ['language'] });
  }

  // Routing: WebRTC (same-family comparable), IPv6 (dual-stack echo), DNS (valid resolvers + hasLeak !== null)
  let routingAdded = false;
  const mainExitsByFam: Record<4 | 6, Set<string>> = { 4: new Set(), 6: new Set() };
  for (const ip of local.split?.mainExits ?? []) {
    const fam = getIpFamily(ip);
    if (fam) mainExitsByFam[fam].add(ip.trim().toLowerCase());
  }
  const hasMainExits = mainExitsByFam[4].size + mainExitsByFam[6].size > 0;
  const globalStunIps = (local.webrtc?.globalStunIps ?? [])
    .map((ip) => ip.trim().toLowerCase())
    .filter(Boolean);
  const sameFamilyGlobalMismatch = globalStunIps.some((ip) => {
    const fam = getIpFamily(ip);
    return fam !== null && mainExitsByFam[fam].size > 0 && !mainExitsByFam[fam].has(ip);
  });
  const hasCrossFamilyGlobal =
    hasMainExits &&
    globalStunIps.some((ip) => {
      const fam = getIpFamily(ip);
      return fam !== null && mainExitsByFam[fam].size === 0;
    });
  const onlyCrossFamilyGlobal =
    Boolean(local.webrtc) &&
    !sameFamilyGlobalMismatch &&
    (local.webrtc?.noticeReason === 'protocol_family_mismatch' ||
      (hasCrossFamilyGlobal && globalStunIps.length > 0));
  const webrtcHasObs = Boolean(
    local.webrtc &&
      local.webrtc.status !== 'unknown' &&
      (globalStunIps.length > 0 ||
        (local.webrtc.chinaStunIps?.length ?? 0) > 0 ||
        (local.webrtc.candidates?.length ?? 0) > 0 ||
        local.webrtc.hasMdnsOnly),
  );
  const webrtcComparable = Boolean(
    hasMainExits &&
      webrtcHasObs &&
      !onlyCrossFamilyGlobal &&
      (globalStunIps.length > 0 || local.webrtc?.hasMdnsOnly),
  );

  if (
    sameFamilyGlobalMismatch ||
    (local.split?.webrtc === 'cross_border' && !onlyCrossFamilyGlobal)
  ) {
    validObs += 1;
    routingAdded = true;
    candidates.push({
      code: 'rtc',
      sources: ['webrtc'],
      observation: hasCrossFamilyGlobal ? { familyMismatch: 1 } : undefined,
    });
  } else if (onlyCrossFamilyGlobal) {
    localMissing.push('webrtc');
    routingAdded = true;
    candidates.push({
      code: 'unproven',
      sources: ['webrtc'],
      observation: { familyMismatch: 1 },
      forceDisposition: 'unavailable',
    });
  } else if (local.split?.webrtc === 'unproven' || !webrtcComparable) {
    localMissing.push('webrtc');
    routingAdded = true;
    candidates.push({ code: 'unproven', sources: ['webrtc'], forceDisposition: 'unavailable' });
  } else {
    validObs += 1;
  }

  const hasIntlDualStack =
    (local.split?.intlDualStackUsesMain !== null &&
      local.split?.intlDualStackUsesMain !== undefined) ||
    Boolean(local.egress?.endpoints.some((e) => e.id === 'ipify_dual' && Boolean(e.ip)));

  if (local.split?.ipv6 === 'cross_border') {
    validObs += 1;
    routingAdded = true;
    candidates.push({ code: 'v6', sources: ['ipv6'] });
  } else if (local.split?.ipv6 === 'unproven' || !local.egress || !hasIntlDualStack) {
    localMissing.push('ipv6');
    routingAdded = true;
    if (local.split?.ipv6 === 'unproven') {
      candidates.push({ code: 'unproven', sources: ['ipv6'], forceDisposition: 'unavailable' });
    }
  } else {
    validObs += 1;
  }

  const dnsValid = Boolean(
    local.dns &&
      local.dns.status !== 'unknown' &&
      local.dns.resolvers.length > 0 &&
      local.dns.hasLeak !== null,
  );
  if (dnsValid && local.dns) {
    validObs += 1;
    if (local.dns.hasLeak) {
      routingAdded = true;
      if (local.dns.cnLeakScope === 'all_cn') {
        candidates.push({ code: 'dnsAll', sources: ['dns'] });
      } else if (local.dns.cnLeakScope === 'mixed_split') {
        candidates.push({ code: 'dnsMixed', sources: ['dns'] });
      } else if (local.dns.status === 'risk' || local.dns.status === 'critical') {
        candidates.push({ code: 'dnsOther', sources: ['dns'] });
      }
    }
  } else {
    localMissing.push('dns');
  }

  const hasExpectedSplit =
    local.split?.webrtc === 'expected_split' || local.split?.ipv6 === 'expected_split';
  const routingVerifiedClean = Boolean(
    !routingAdded && webrtcComparable && dnsValid && hasIntlDualStack,
  );
  if (routingVerifiedClean && hasExpectedSplit) {
    candidates.push({ code: 'splitOk', sources: ['webrtc', 'dns', 'ipv6'] });
  }

  // TikTok static reachability (robots.txt no-cors — never deducts score)
  const ep = local.egress?.endpoints.find((e) => e.id === 'tiktok');
  let robotsReachable = false;
  if (!ep) {
    localMissing.push('robots');
    candidates.push({
      code: 'missing',
      sources: ['robots'],
      forceDisposition: 'unavailable',
    });
  } else if (ep.reachable) {
    robotsReachable = true;
    const ms = Math.round(ep.latencyMs);
    candidates.push({
      code: ms > 1500 ? 'slow' : 'reachable',
      sources: ['robots'],
      observation: { ms },
    });
  } else {
    candidates.push({
      code: 'timeout',
      sources: ['robots'],
    });
  }

  return {
    candidates,
    localMissing,
    hasValidLocalObs: validObs > 0,
    robotsReachable,
    routingVerifiedClean,
  };
}

function buildSelfAssessment(input: SelfInput): SelfResult {
  const { report, residential, lists, local } = input;
  const isSeller = input.market.kind === 'seller';
  const country = evaluateCountryCheck('self', input.market, report);
  const browserTz =
    local.fp?.locale.timezone ??
    local.environment?.timezoneAlignment?.browserTimezone ??
    null;
  const browserLang =
    local.fp?.locale.languages[0] ??
    local.environment?.languageAlignment?.primaryLanguage ??
    null;
  const zone = evaluateZoneCheck({
    market: input.market,
    countryCheck: country,
    report,
    browserTz,
    browserLang,
    atMs: input.atMs,
  });

  const ipMissing = collectIpMissing(input);
  const originCandidates = collectOriginCandidates(input);
  const geoSplitFired = originCandidates.some((c) => c.code === 'geoSplit');

  const marketCandidates: RawCandidate[] = [];
  let marketDiffFired = false;
  if (isSeller) {
    marketCandidates.push({ code: 'off', sources: ['selection', 'zone'], forceDisposition: 'exempt' });
  } else if (input.market.kind === 'auto') {
    marketCandidates.push({ code: 'auto', sources: ['selection', 'geo'] });
  } else if (country.comparison === 'different') {
    marketDiffFired = true;
    marketCandidates.push({
      code: 'targetDiff',
      sources: ['selection', 'geo'],
    });
  } else if (country.comparison === 'same') {
    marketCandidates.push({ code: 'targetSame', sources: ['selection', 'geo'] });
  } else {
    marketCandidates.push({
      code: 'targetUnknown',
      sources: ['selection', 'geo'],
      forceDisposition: 'unavailable',
    });
  }

  const localRes = collectLocalCandidates(
    local,
    country,
    zone,
    isSeller,
    marketDiffFired,
    geoSplitFired,
    input.market.kind === 'auto',
  );

  const candidates: RawCandidate[] = [
    ...collectAccessCandidates(input, 'self', isSeller),
    ...originCandidates,
    ...collectReputationCandidates(input),
    ...collectNeighborCandidates(input),
    ...marketCandidates,
    ...localRes.candidates,
  ];

  const { lines, winnersByGroup } = resolveGroupWinners(candidates, 'self', isSeller);
  const missing = [...new Set([...ipMissing, ...localRes.localMissing])];
  if (input.market.kind === 'manual' && country.comparison === 'uncertain' && !missing.includes('selection')) {
    missing.push('selection');
  }
  const hasReputationEvidence =
    lists.answered > 0 || lists.offlineClean > 0 || lists.offlineHits > 0;
  const validPurity =
    !report.score.insufficientEvidence &&
    typeof report.score.value === 'number' &&
    Number.isFinite(report.score.value);

  let cause: SelfResult['cause'] = null;
  let statusBeforeGate: 'pending' | 'insufficient' | 'partial' | 'complete' = 'complete';
  if (!local.scanDone || local.fpState === 'pending') {
    statusBeforeGate = 'pending';
    cause = 'scanning';
  } else if (report.isPrivate) {
    statusBeforeGate = 'insufficient';
    cause = 'private';
  } else if (report.flags.infrastructureKind) {
    statusBeforeGate = 'insufficient';
    cause = 'infrastructure';
  } else if (!validPurity || report.score.evidenceCount < SCORING_CONSTANTS.minEvidenceCount) {
    statusBeforeGate = 'insufficient';
    cause = 'sources';
  } else if (report.ipType === 'unknown' && residential.verdict === '无法确认') {
    statusBeforeGate = 'insufficient';
    cause = 'network';
  } else if (!hasReputationEvidence) {
    statusBeforeGate = 'insufficient';
    cause = 'reputation';
  } else if (!localRes.hasValidLocalObs) {
    statusBeforeGate = 'insufficient';
    cause = 'local';
  } else if (missing.length > 0) {
    statusBeforeGate = 'partial';
    cause = missing.includes('gates') ? 'rdap' : 'sources';
  }

  const scored = finalizeScores(lines, statusBeforeGate);
  const hard = sortLinesByModePriority(
    'self',
    [...winnersByGroup.values()].filter((l) => l.severity === 'hard' && l.disposition === 'counted'),
  ).map((l) => l.code);
  const activeReviews = sortLinesByModePriority(
    'self',
    [...winnersByGroup.values()].filter(
      (l) =>
        l.severity === 'review' &&
        (l.disposition === 'counted' || l.code === 'slow' || l.code === 'timeout'),
    ),
  );
  // Also surface all Seller Center exempt hosting/access lines after active counted reviews.
  const sellerExtraExempt = isSeller
    ? sortLinesByModePriority(
        'self',
        lines.filter(
          (l) =>
            l.severity === 'review' &&
            l.disposition === 'exempt' &&
            !activeReviews.some((r) => r.code === l.code),
        ),
      )
    : [];
  const reviews = [...activeReviews, ...sellerExtraExempt].map((l) => l.code);
  const sellerHasReview = isSeller && reviews.length > 0;

  const canStop =
    scored.status === 'complete' &&
    hard.length === 0 &&
    reviews.length === 0 &&
    !sellerHasReview &&
    missing.length === 0 &&
    localRes.robotsReachable &&
    scored.score !== null;

  const marketFactTone = isSeller
    ? 'neutral'
    : input.market.kind === 'auto'
      ? worstTone([
          winnersByGroup.get('locale')?.tone ?? 'neutral',
          ...(zone.basis === 'unknown' ? (['neutral'] as const) : []),
        ])
      : worstTone([
          winnersByGroup.get('market')?.tone ?? 'neutral',
          winnersByGroup.get('locale')?.tone ?? 'neutral',
        ]);

  const integrityTone = worstTone([
    winnersByGroup.get('clock')?.tone ?? 'neutral',
    winnersByGroup.get('integrity')?.tone ?? 'neutral',
    ...(local.fpState === 'done' &&
    !lines.some((l) => l.group === 'clock' || l.group === 'integrity')
      ? (['ok'] as const)
      : []),
  ]);

  const listsAndSubTone = worstTone([
    winnersByGroup.get('reputation')?.tone ?? 'neutral',
    winnersByGroup.get('neighbors')?.tone ?? 'neutral',
    ...(lines.some((l) => ['tor', 'proxy', 'vpnExit', 'pool', 'vpnHost', 'tunnel', 'vpnLabel'].includes(l.code))
      ? [winnersByGroup.get('access')?.tone ?? 'neutral']
      : []),
  ]);

  const factMap: Record<FactKey, Fact> = {
    residence: {
      key: 'residence',
      tone: winnersByGroup.get('access')?.tone ?? 'neutral',
      anchor: 'tk-access',
      codes: lines.filter((l) => l.group === 'access').map((l) => l.code),
    },
    dual: { key: 'dual', tone: 'neutral', anchor: 'tk-access', codes: [] },
    origin: {
      key: 'origin',
      tone: winnersByGroup.get('origin')?.tone ?? 'neutral',
      anchor: 'tk-origin',
      codes: lines.filter((l) => l.group === 'origin').map((l) => l.code),
    },
    market: {
      key: 'market',
      tone: marketFactTone,
      anchor: 'tk-market',
      codes: lines.filter((l) => l.group === 'market' || l.group === 'locale').map((l) => l.code),
    },
    route: {
      key: 'route',
      tone:
        winnersByGroup.get('routing')?.tone ??
        (localRes.routingVerifiedClean ? 'ok' : 'neutral'),
      anchor: 'tk-route',
      codes: lines.filter((l) => l.group === 'routing').map((l) => l.code),
    },
    integrity: {
      key: 'integrity',
      tone: integrityTone,
      anchor: 'tk-locale-panel',
      codes: lines.filter((l) => l.group === 'clock' || l.group === 'integrity').map((l) => l.code),
    },
    lists: {
      key: 'lists',
      tone: listsAndSubTone,
      anchor: lines.some((l) => l.group === 'reputation' && l.severity !== 'info')
        ? 'tk-lists'
        : lines.some((l) => l.group === 'neighbors' && l.severity !== 'info')
          ? 'tk-neighbors'
          : 'tk-lists',
      codes: lines.filter((l) => l.group === 'reputation' || l.group === 'neighbors').map((l) => l.code),
    },
    neighbors: { key: 'neighbors', tone: 'neutral', anchor: 'tk-neighbors', codes: [] },
    reach: {
      key: 'reach',
      tone: winnersByGroup.get('reach')?.tone ?? 'neutral',
      anchor: 'tk-reach',
      codes: lines.filter((l) => l.group === 'reach').map((l) => l.code),
    },
  };

  const facts = SELF_FACT_ORDER.map((k) => factMap[k]) as unknown as SixFacts;
  const steps = buildSteps('self', lines, missing, scored.status, input.rdap);

  return {
    mode: 'self',
    market: input.market,
    country,
    zone,
    status: scored.status,
    cause,
    base: 100,
    subtotal: scored.subtotal,
    ruleCap: scored.ruleCap,
    appliedCap: scored.appliedCap,
    limiting: scored.limiting,
    score: scored.score,
    tier: scored.tier,
    purity: validPurity ? report.score.value : null,
    hard,
    reviews,
    missing,
    lines,
    facts,
    steps,
    canStop,
  };
}

export function assessTikTok(input: LookupInput): LookupResult;
export function assessTikTok(input: SelfInput): SelfResult;
export function assessTikTok(input: Input): Assessment;
export function assessTikTok(input: Input): Assessment {
  if (input.mode === 'lookup') {
    return buildLookupAssessment(input);
  }
  return buildSelfAssessment(input);
}
