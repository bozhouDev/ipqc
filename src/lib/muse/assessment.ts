/**
 * Pure isomorphic Meta Muse scenario assessment engine.
 * Evaluates IP-side open-region & residential fit (Lookup) or full local-environment fit (Self).
 * Zero React, DOM, network, clock reads, or side effects. Never mutates IpReport.
 */
import { SCORING_CONSTANTS } from '@/lib/scoring/rules-metadata';
import { analyzeAnonymousCoverage } from '@/lib/tiktok/assessment';
import { classifyListedDnsblZone } from '@/lib/tools/address';
import { STRONG_HOSTING_REASON_CODES } from '@/lib/tiktok/rules';
import type { IpReport } from '@/types/ipqc';
import {
  evaluateMuseCountryCheck,
  evaluateMuseZoneCheck,
  normalizeCountryCode,
  type MuseCountryCheck,
  type MuseZoneCheck,
} from './regions';
import {
  MUSE_ACTION_ANCHOR,
  MUSE_LOOKUP_FACT_ORDER,
  MUSE_LOOKUP_GROUP_PRIORITY,
  MUSE_SELF_FACT_ORDER,
  MUSE_SELF_GROUP_PRIORITY,
  museTierForScore,
  resolveMuseRule,
  type MuseAnchor,
  type MuseAssessment,
  type MuseCode,
  type MuseCommonInput,
  type MuseFact,
  type MuseFactKey,
  type MuseGroup,
  type MuseInput,
  type MuseLine,
  type MuseLocalInput,
  type MuseLookupInput,
  type MuseLookupResult,
  type MuseRule,
  type MuseSelfInput,
  type MuseSelfResult,
  type MuseSeverity,
  type MuseSixFacts,
  type MuseSource,
  type MuseStep,
  type MuseTone,
} from './rules';

export { analyzeAnonymousCoverage };

interface RawCandidate {
  code: MuseCode;
  sources: readonly MuseSource[];
  observation?: MuseLine['observation'];
  override?: Partial<Pick<MuseRule, 'delta' | 'cap' | 'severity' | 'tone' | 'action'>>;
  forceDisposition?: MuseLine['disposition'];
  mergedInto?: MuseCode | null;
  suspendReason?: MuseLine['suspendReason'];
}

const SPECIALIZED_ACCESS_CODES = new Set<MuseCode>([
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

function makeLine(raw: RawCandidate, mode: 'self' | 'lookup'): MuseLine {
  const resolved = resolveMuseRule(raw.code, mode);
  const { noteKind: _noteKind, ...baseRule } = resolved;
  const rule: MuseRule = raw.override ? { ...baseRule, ...raw.override } : baseRule;
  return {
    ...rule,
    sources: raw.sources,
    observation: raw.observation ?? {},
    disposition: raw.forceDisposition ?? 'note',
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

function hasStrongHostingEvidence(input: MuseCommonInput): boolean {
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
  if (proxyItems.some((b) => b.delta < 0)) return true;
  if (f.isBotProxy) return true;
  if (f.isProxy && proxyItems.length === 0) return true;
  return false;
}

function collectAccessCandidates(
  input: MuseCommonInput,
  mode: 'self' | 'lookup',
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

  if (f.isTor) out.push({ code: 'tor', sources: ['anonymous', 'network'] });
  if (hasIndependentProxyEvidence(report) && !f.isResidentialProxy) {
    out.push({ code: 'proxy', sources: ['anonymous', 'network'] });
  }
  if (f.isVpn && f.vpnLabelKind === 'verified_exit') {
    out.push({ code: 'vpnExit', sources: ['anonymous', 'network'] });
  }
  if (isSublet) out.push({ code: 'sublet', sources: ['dual', 'registry', 'gates'] });
  if (f.isResidentialProxy) out.push({ code: 'pool', sources: ['anonymous'] });
  if (hasVpnBackbone && hosting) out.push({ code: 'vpnHost', sources: ['asn', 'network'] });
  if (f.isWarp) out.push({ code: 'tunnel', sources: ['anonymous', 'network'] });
  if (hasDirtyVps && !f.isWarp) out.push({ code: 'vps', sources: ['asn', 'network'] });
  if (hosting && !f.infrastructureKind) out.push({ code: 'cloud', sources: ['network', 'gates'] });
  if (isRelay) out.push({ code: 'relay', sources: ['anonymous', 'network'] });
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

  if (isInstitution && !hosting) out.push({ code: 'institution', sources: ['network'] });
  if (isMobile) out.push({ code: 'mobile', sources: ['network'] });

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
    });
  } else if (gate1Fail && !isXblOnlyProxyFail) {
    if (hasSpecializedAccess) {
      const primarySpecialized = [...specializedCodes].sort(
        (a, b) => resolveMuseRule(a, mode).order - resolveMuseRule(b, mode).order,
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

function collectRegionCandidates(country: MuseCountryCheck): {
  candidates: RawCandidate[];
  regionConflictFired: boolean;
} {
  const out: RawCandidate[] = [];
  let regionConflictFired = false;

  if (country.comparison === 'uncertain' || country.exitInOpenSnapshot === null) {
    out.push({
      code: 'regionUnknown',
      sources: ['selection', 'geo'],
      forceDisposition: 'unavailable',
    });
    return { candidates: out, regionConflictFired };
  }

  if (country.exitInOpenSnapshot === false) {
    regionConflictFired = true;
    out.push({
      code: 'regionUnsupported',
      sources: ['selection', 'geo'],
    });
    // Also record target mismatch as merged into regionUnsupported so it never double-penalizes.
    if (country.comparison === 'target_diff') {
      out.push({
        code: 'targetDiff',
        sources: ['selection', 'geo'],
        forceDisposition: 'merged',
        mergedInto: 'regionUnsupported',
      });
    }
    return { candidates: out, regionConflictFired };
  }

  if (country.comparison === 'target_diff') {
    regionConflictFired = true;
    out.push({
      code: 'targetDiff',
      sources: ['selection', 'geo'],
    });
    return { candidates: out, regionConflictFired };
  }

  out.push({
    code: 'regionOpen',
    sources: ['selection', 'geo'],
  });
  return { candidates: out, regionConflictFired };
}

function collectOriginCandidates(input: MuseCommonInput): RawCandidate[] {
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
        override: (report.geo.sourceCount ?? 0) < 2 ? { tone: 'neutral' } : undefined,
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

function collectReputationCandidates(input: MuseCommonInput): RawCandidate[] {
  const out: RawCandidate[] = [];
  const { report, lists, pblCount } = input;
  const f = report.flags;
  const cleanDnsbl = lists.zones.filter((z) => z.status === 'clean').length;

  const seenAbuseZones = new Set<string>();
  for (const z of lists.zones) {
    if (z.status !== 'listed') continue;
    if (classifyListedDnsblZone(z, report) !== 'abuse') continue;
    if (f.isTor && z.category === 'tor_exit') continue;
    seenAbuseZones.add((z.zoneId || z.name).trim().toLowerCase());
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

  let liveAbuseCount = seenAbuseZones.size;
  if (dropActive && seenAbuseZones.has('spamhaus_zen')) {
    liveAbuseCount = Math.max(0, liveAbuseCount - 1);
  }

  const offlineAbuseSources = (bitwireListed ? 1 : 0) + (ipsumHits >= 2 ? 1 : 0);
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

function collectNeighborCandidates(input: MuseCommonInput): RawCandidate[] {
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
): {
  lines: MuseLine[];
  winnersByGroup: Map<MuseGroup, MuseLine>;
} {
  const lines = rawCandidates.map((c) => makeLine(c, mode));
  const byGroup = new Map<MuseGroup, MuseLine[]>();
  for (const line of lines) {
    const list = byGroup.get(line.group);
    if (list) list.push(line);
    else byGroup.set(line.group, [line]);
  }

  const winnersByGroup = new Map<MuseGroup, MuseLine>();
  for (const [group, items] of byGroup.entries()) {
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
      const first = [...(preferred.length > 0 ? preferred : pool)].sort(
        (a, b) => a.order - b.order,
      )[0];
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
  items: readonly MuseLine[],
): MuseLine[] {
  const priority = mode === 'self' ? MUSE_SELF_GROUP_PRIORITY : MUSE_LOOKUP_GROUP_PRIORITY;
  return [...items].sort((a, b) => {
    const gr = priority[a.group] - priority[b.group];
    if (gr !== 0) return gr;
    return a.order - b.order;
  });
}

function worstTone(tones: readonly MuseTone[]): MuseTone {
  if (tones.includes('bad')) return 'bad';
  if (tones.includes('warn')) return 'warn';
  if (tones.includes('neutral')) return 'neutral';
  return 'ok';
}

function buildSteps(
  mode: 'self' | 'lookup',
  lines: readonly MuseLine[],
  missing: readonly MuseSource[],
  status: MuseAssessment['status'],
  rdap: MuseCommonInput['rdap'],
): MuseStep[] {
  const priority = mode === 'self' ? MUSE_SELF_GROUP_PRIORITY : MUSE_LOOKUP_GROUP_PRIORITY;
  const seen = new Set<string>();
  const steps: MuseStep[] = [];

  const sevRank: Record<MuseSeverity, number> = { hard: 0, review: 1, info: 2 };
  const dispRank: Record<MuseLine['disposition'], number> = {
    counted: 0,
    note: 1,
    exempt: 2,
    merged: 3,
    unavailable: 4,
  };
  const candidates = lines
    .filter((l) => l.action !== null)
    .filter(
      (l) =>
        l.severity !== 'info' ||
        l.code === 'accessUnknown' ||
        l.code === 'listsUnknown' ||
        l.code === 'geoUnknown' ||
        l.code === 'regionUnknown',
    )
    .filter((l) => {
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
    const anchor: MuseAnchor | null = MUSE_ACTION_ANCHOR[action];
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

function finalizeMuseScores(
  lines: MuseLine[],
  statusBeforeTierGate: 'pending' | 'insufficient' | 'partial' | 'complete',
): {
  status: 'pending' | 'insufficient' | 'partial' | 'complete';
  subtotal: number | null;
  ruleCap: number | null;
  appliedCap: number | null;
  limiting: MuseCode[];
  score: number | null;
  tier: MuseAssessment['tier'];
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
    tier: museTierForScore(rawScore),
  };
}

function collectIpMissing(input: MuseCommonInput): MuseSource[] {
  const missing: MuseSource[] = [];
  const { report, residential, lists } = input;
  if (residential.verdict === '无法确认') missing.push('gates');
  if (
    !normalizeCountryCode(report.geo.primary.countryCode) ||
    report.geo.discrepancyLevel === 'country'
  ) {
    missing.push('geo');
  }
  if (report.nativeCheck.status === 'unknown') missing.push('registry');
  if (lists.answered < 2) missing.push('live');
  if (!lists.offlineAvailable || lists.offlineUnavailable > 0) missing.push('offline');
  if (analyzeAnonymousCoverage(report).incomplete) missing.push('anonymous');
  if (report.version === 4 && !isNeighborAvailable(report)) missing.push('neighbor');
  if (report.dataFreshness.degraded && !missing.includes('live')) missing.push('live');
  return missing;
}

function buildLookupAssessment(input: MuseLookupInput): MuseLookupResult {
  const { report, residential, dual, lists } = input;
  const country = evaluateMuseCountryCheck('lookup', input.selection, report);
  const regionRes = collectRegionCandidates(country);

  const candidates: RawCandidate[] = [
    ...collectAccessCandidates(input, 'lookup'),
    ...regionRes.candidates,
    ...collectOriginCandidates(input),
    ...collectReputationCandidates(input),
    ...collectNeighborCandidates(input),
  ];

  const { lines, winnersByGroup } = resolveGroupWinners(candidates, 'lookup');
  const missing = collectIpMissing(input);
  if (country.comparison === 'uncertain' && !missing.includes('selection')) {
    missing.push('selection');
  }

  const hasReputationEvidence =
    lists.answered > 0 || lists.offlineClean > 0 || lists.offlineHits > 0;
  const validPurity =
    !report.score.insufficientEvidence &&
    typeof report.score.value === 'number' &&
    Number.isFinite(report.score.value);

  let cause: MuseLookupResult['cause'] = null;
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

  const scored = finalizeMuseScores(lines, statusBeforeGate);
  const hard = sortLinesByModePriority(
    'lookup',
    [...winnersByGroup.values()].filter(
      (l) => l.severity === 'hard' && l.disposition === 'counted',
    ),
  ).map((l) => l.code);
  const reviews = sortLinesByModePriority(
    'lookup',
    [...winnersByGroup.values()].filter(
      (l) => l.severity === 'review' && l.disposition === 'counted',
    ),
  ).map((l) => l.code);

  const factMap: Record<MuseFactKey, MuseFact> = {
    residence: {
      key: 'residence',
      tone: winnersByGroup.get('access')?.tone ?? 'neutral',
      anchor: 'ms-access',
      codes: lines.filter((l) => l.group === 'access').map((l) => l.code),
    },
    dual: {
      key: 'dual',
      tone: dual === 'pseudo' ? 'bad' : dual === 'verified' ? 'ok' : 'neutral',
      anchor: 'ms-access',
      codes: lines.filter((l) => l.code === 'sublet' || l.code === 'accessOk').map((l) => l.code),
    },
    region: {
      key: 'region',
      tone: winnersByGroup.get('region')?.tone ?? 'neutral',
      anchor: 'ms-region',
      codes: lines.filter((l) => l.group === 'region').map((l) => l.code),
    },
    origin: {
      key: 'origin',
      tone: winnersByGroup.get('origin')?.tone ?? 'neutral',
      anchor: 'ms-origin',
      codes: lines.filter((l) => l.group === 'origin').map((l) => l.code),
    },
    lists: {
      key: 'lists',
      tone: worstTone([
        winnersByGroup.get('reputation')?.tone ?? 'neutral',
        ...(lines.some((l) =>
          ['tor', 'proxy', 'vpnExit', 'pool', 'vpnHost', 'tunnel', 'vpnLabel'].includes(l.code),
        )
          ? [winnersByGroup.get('access')?.tone ?? 'neutral']
          : []),
      ]),
      anchor: 'ms-lists',
      codes: lines.filter((l) => l.group === 'reputation').map((l) => l.code),
    },
    neighbors: {
      key: 'neighbors',
      tone: winnersByGroup.get('neighbors')?.tone ?? 'neutral',
      anchor: 'ms-neighbors',
      codes: lines.filter((l) => l.group === 'neighbors').map((l) => l.code),
    },
    route: { key: 'route', tone: 'neutral', anchor: 'ms-route', codes: [] },
    integrity: { key: 'integrity', tone: 'neutral', anchor: 'ms-locale-panel', codes: [] },
    reach: { key: 'reach', tone: 'neutral', anchor: 'ms-reach', codes: [] },
  };

  const facts = MUSE_LOOKUP_FACT_ORDER.map((k) => factMap[k]) as unknown as MuseSixFacts;
  const steps = buildSteps('lookup', lines, missing, scored.status, input.rdap);

  return {
    mode: 'lookup',
    selection: input.selection,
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
  local: MuseLocalInput,
  country: MuseCountryCheck,
  zone: MuseZoneCheck,
  regionConflictFired: boolean,
  regionConflictCode: 'regionUnsupported' | 'targetDiff' | null,
  geoSplitFired: boolean,
  autoMode: boolean,
): {
  candidates: RawCandidate[];
  localMissing: MuseSource[];
  hasValidLocalObs: boolean;
  routingVerifiedClean: boolean;
} {
  const candidates: RawCandidate[] = [];
  const localMissing: MuseSource[] = [];
  let validObs = 0;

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

  if (local.fpState === 'done' && local.fp) {
    validObs += 1;
    const bs = local.fp.browserSignals;
    if (bs.webdriver) candidates.push({ code: 'driver', sources: ['browser'] });
    if (local.fp.integrity.iframeTamperDetected) {
      candidates.push({ code: 'iframe', sources: ['browser'] });
    }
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
      regionConflictFired ||
      clockBad ||
      (autoMode && geoSplitFired) ||
      country.comparison === 'uncertain';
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
    } else {
      const tzCode: MuseCode = zone.deltaMinutes <= 180 ? 'tzDiff' : 'tzFar';
      const tzPauseReason: MuseLine['suspendReason'] =
        !regionConflictFired && suspendTzPenalty
          ? clockBad
            ? 'clock'
            : autoMode && geoSplitFired
              ? 'geo_split'
              : 'location_uncertain'
          : null;
      candidates.push({
        code: tzCode,
        sources: ['zone'],
        observation: { minutes: zone.deltaMinutes },
        override: suspendTzPenalty
          ? { delta: 0, cap: null, severity: 'info', tone: 'neutral' }
          : undefined,
        forceDisposition: regionConflictFired
          ? 'merged'
          : tzPauseReason
            ? 'exempt'
            : undefined,
        mergedInto: regionConflictFired ? regionConflictCode : null,
        suspendReason: tzPauseReason,
      });
    }
  }

  if (zone.language === 'other') {
    candidates.push({ code: 'lang', sources: ['language'] });
  }

  // Routing: WebRTC (same-family comparable), IPv6 dual-stack, DNS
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

  // Asynchronous muse.ai/favicon.ico static reachability probe — NEVER deducts score and NEVER blocks status.
  const probe = local.museProbe;
  if (!probe || probe.status === 'idle' || probe.status === 'probing') {
    candidates.push({
      code: 'musePending',
      sources: ['favicon'],
      forceDisposition: 'unavailable',
    });
  } else if (probe.status === 'reachable') {
    const firstMs = probe.firstMs ?? 0;
    candidates.push({
      code: firstMs > 2000 ? 'museSlow' : 'museReachable',
      sources: ['favicon'],
      observation: {
        ms: firstMs,
        ...(probe.warmMs !== null ? { warmMs: probe.warmMs } : {}),
      },
    });
  } else {
    candidates.push({
      code: 'museTimeout',
      sources: ['favicon'],
    });
  }

  return {
    candidates,
    localMissing,
    hasValidLocalObs: validObs > 0,
    routingVerifiedClean,
  };
}

function buildSelfAssessment(input: MuseSelfInput): MuseSelfResult {
  const { report, residential, lists, local } = input;
  const country = evaluateMuseCountryCheck('self', input.selection, report);
  const browserTz =
    local.fp?.locale.timezone ??
    local.environment?.timezoneAlignment?.browserTimezone ??
    null;
  const browserLang =
    local.fp?.locale.languages[0] ??
    local.environment?.languageAlignment?.primaryLanguage ??
    null;
  const zone = evaluateMuseZoneCheck({
    selection: input.selection,
    countryCheck: country,
    report,
    browserTz,
    browserLang,
    atMs: input.atMs,
  });

  const ipMissing = collectIpMissing(input);
  const originCandidates = collectOriginCandidates(input);
  const geoSplitFired = originCandidates.some((c) => c.code === 'geoSplit');
  const regionRes = collectRegionCandidates(country);
  const regionConflictCode: 'regionUnsupported' | 'targetDiff' | null =
    country.exitInOpenSnapshot === false
      ? 'regionUnsupported'
      : country.comparison === 'target_diff'
        ? 'targetDiff'
        : null;

  const localRes = collectLocalCandidates(
    local,
    country,
    zone,
    regionRes.regionConflictFired,
    regionConflictCode,
    geoSplitFired,
    input.selection.kind === 'auto',
  );

  const candidates: RawCandidate[] = [
    ...collectAccessCandidates(input, 'self'),
    ...regionRes.candidates,
    ...originCandidates,
    ...collectReputationCandidates(input),
    ...collectNeighborCandidates(input),
    ...localRes.candidates,
  ];

  const { lines, winnersByGroup } = resolveGroupWinners(candidates, 'self');
  const missing = [...new Set([...ipMissing, ...localRes.localMissing])];
  if (country.comparison === 'uncertain' && !missing.includes('selection')) {
    missing.push('selection');
  }

  const hasReputationEvidence =
    lists.answered > 0 || lists.offlineClean > 0 || lists.offlineHits > 0;
  const validPurity =
    !report.score.insufficientEvidence &&
    typeof report.score.value === 'number' &&
    Number.isFinite(report.score.value);

  let cause: MuseSelfResult['cause'] = null;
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

  const scored = finalizeMuseScores(lines, statusBeforeGate);
  const hard = sortLinesByModePriority(
    'self',
    [...winnersByGroup.values()].filter(
      (l) => l.severity === 'hard' && l.disposition === 'counted',
    ),
  ).map((l) => l.code);
  const reviews = sortLinesByModePriority(
    'self',
    [...winnersByGroup.values()].filter(
      (l) =>
        l.severity === 'review' &&
        (l.disposition === 'counted' ||
          l.code === 'museSlow' ||
          l.code === 'museTimeout'),
    ),
  ).map((l) => l.code);

  const canStop =
    scored.status === 'complete' &&
    hard.length === 0 &&
    reviews.length === 0 &&
    missing.length === 0 &&
    country.exitInOpenSnapshot === true &&
    scored.score !== null;

  const regionTone = worstTone([
    winnersByGroup.get('region')?.tone ?? 'neutral',
    winnersByGroup.get('locale')?.tone ?? 'neutral',
    ...(geoSplitFired ? (['warn'] as const) : []),
  ]);

  const integrityTone = worstTone([
    winnersByGroup.get('clock')?.tone ?? 'neutral',
    winnersByGroup.get('integrity')?.tone ?? 'neutral',
    ...(local.fpState === 'done' &&
    !lines.some((l) => l.group === 'clock' || l.group === 'integrity')
      ? (['ok'] as const)
      : []),
  ]);

  const listsTone = worstTone([
    winnersByGroup.get('reputation')?.tone ?? 'neutral',
    winnersByGroup.get('neighbors')?.tone ?? 'neutral',
    ...(lines.some((l) =>
      ['tor', 'proxy', 'vpnExit', 'pool', 'vpnHost', 'tunnel', 'vpnLabel'].includes(l.code),
    )
      ? [winnersByGroup.get('access')?.tone ?? 'neutral']
      : []),
  ]);

  const factMap: Record<MuseFactKey, MuseFact> = {
    residence: {
      key: 'residence',
      tone: winnersByGroup.get('access')?.tone ?? 'neutral',
      anchor: 'ms-access',
      codes: lines.filter((l) => l.group === 'access').map((l) => l.code),
    },
    dual: { key: 'dual', tone: 'neutral', anchor: 'ms-access', codes: [] },
    region: {
      key: 'region',
      tone: regionTone,
      anchor: 'ms-region',
      codes: lines
        .filter((l) => l.group === 'region' || l.group === 'locale')
        .map((l) => l.code),
    },
    origin: {
      key: 'origin',
      tone: winnersByGroup.get('origin')?.tone ?? 'neutral',
      anchor: 'ms-origin',
      codes: lines.filter((l) => l.group === 'origin').map((l) => l.code),
    },
    lists: {
      key: 'lists',
      tone: listsTone,
      anchor: lines.some((l) => l.group === 'reputation' && l.severity !== 'info')
        ? 'ms-lists'
        : lines.some((l) => l.group === 'neighbors' && l.severity !== 'info')
          ? 'ms-neighbors'
          : 'ms-lists',
      codes: lines
        .filter((l) => l.group === 'reputation' || l.group === 'neighbors')
        .map((l) => l.code),
    },
    neighbors: { key: 'neighbors', tone: 'neutral', anchor: 'ms-neighbors', codes: [] },
    route: {
      key: 'route',
      tone:
        winnersByGroup.get('routing')?.tone ??
        (localRes.routingVerifiedClean ? 'ok' : 'neutral'),
      anchor: 'ms-route',
      codes: lines.filter((l) => l.group === 'routing').map((l) => l.code),
    },
    integrity: {
      key: 'integrity',
      tone: integrityTone,
      anchor: 'ms-locale-panel',
      codes: lines
        .filter((l) => l.group === 'clock' || l.group === 'integrity')
        .map((l) => l.code),
    },
    reach: {
      key: 'reach',
      tone: winnersByGroup.get('reach')?.tone ?? 'neutral',
      anchor: 'ms-reach',
      codes: lines.filter((l) => l.group === 'reach').map((l) => l.code),
    },
  };

  const facts = MUSE_SELF_FACT_ORDER.map((k) => factMap[k]) as unknown as MuseSixFacts;
  const steps = buildSteps('self', lines, missing, scored.status, input.rdap);

  return {
    mode: 'self',
    selection: input.selection,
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

export function assessMuse(input: MuseLookupInput): MuseLookupResult;
export function assessMuse(input: MuseSelfInput): MuseSelfResult;
export function assessMuse(input: MuseInput): MuseAssessment;
export function assessMuse(input: MuseInput): MuseAssessment {
  if (input.mode === 'lookup') {
    return buildLookupAssessment(input);
  }
  return buildSelfAssessment(input);
}
