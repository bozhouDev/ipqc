import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decodeRiskIndexV4,
  RISK_FLAG_IPSUM_MASK,
  RISK_FLAG_TOR_EXIT,
} from '@/lib/datasets/binary-format';
import { intToIpv4, isPrivateIpv4, parseIp } from '@/lib/datasets/ip-utils';
import { DatasetStore, type OfflineLookupResult } from '@/lib/datasets/store';
import { evaluateIpReport } from '@/lib/scoring';
import type { IpReport, IpType } from '@/types/ipqc';

const KNOWN_CATEGORIES = new Set([
  'residential',
  'restricted_residential',
  'mobile',
  'datacenter_clean',
  'datacenter_dirty',
  'proxy_airport',
  'vpn',
  'tor',
  'blacklist_high',
  'dns_cdn',
  'private_relay',
  'backbone_transit',
  'infrastructure',
  'small_isp',
]);

const KNOWN_ENTRY_FIELDS = new Set([
  'ip',
  'category',
  'label',
  'country_code',
  'asn',
  'org',
  'allowed_types',
  'required_flags',
  'expected_reason_code',
  'expected_score_range',
  'expected_ai_claude_verdict',
  'competitor_scores',
  'notes',
]);

const VALID_IP_TYPES = new Set<IpType>([
  'residential',
  'isp_unverified',
  'mobile',
  'datacenter',
  'business',
  'education',
  'government',
  'unknown',
]);

const VALID_FLAG_KEYS = new Set([
  'isVpn',
  'isTor',
  'isRelay',
  'isDatacenter',
  'isMobile',
  'isWarp',
  'isProxy',
  'isSubleased',
  'isResidentialProxy',
]);

const VALID_REASON_CODES = new Set([
  'apple_private_relay',
  'backbone_transit',
  'known_mobile',
  'known_datacenter',
  'known_residential_whitelist',
  'isp_access_provider',
  'ptr_verified_residential',
  'isp_unverified',
  'asn_drop_unverified',
  'curated_leasing_entity',
  'curated_isp_proxy_asn',
  'ipverse_category',
  'asn_keyword',
  'unknown',
]);

interface RecordedLiveSignals {
  ipsum_hits?: number;
  ipsum_slash24_neighbors?: number;
  tor_exit?: boolean;
}

interface BenchmarkEntry {
  ip: string;
  category: string;
  label: string;
  allowed_types: IpType[];
  required_flags?: Partial<
    Record<
      | 'isVpn'
      | 'isTor'
      | 'isRelay'
      | 'isDatacenter'
      | 'isMobile'
      | 'isWarp'
      | 'isProxy'
      | 'isSubleased'
      | 'isResidentialProxy',
      boolean
    >
  >;
  expected_reason_code?: string;
  expected_score_range: [number, number];
  competitor_scores?: {
    live_signals_20261208?: RecordedLiveSignals;
  };
}

/**
 * 依赖每日滚动威胁源（ipsum / bitwire / Tor 出口名单）的历史固定样本：
 * 真实 IP 可能随租户更换或停止发包而自然退出黑名单，因此允许在静态属性仍严格校验的前提下，
 * 对衰减样本回放基线威胁信号验证评分引擎，并由下方动态实时抽样用例对当日真实 risk-v4.bin 强制执行防欢乐表红线。
 */
function isDynamicThreatFixture(item: BenchmarkEntry): boolean {
  if (
    item.category === 'datacenter_dirty' ||
    item.category === 'blacklist_high' ||
    item.category === 'tor'
  ) {
    return true;
  }
  const recorded = item.competitor_scores?.live_signals_20261208;
  return item.category === 'proxy_airport' && (recorded?.ipsum_hits ?? 0) >= 3;
}

function hasDecayedDynamicThreat(item: BenchmarkEntry, offline: OfflineLookupResult): boolean {
  if (!isDynamicThreatFixture(item)) return false;
  const recorded = item.competitor_scores?.live_signals_20261208;
  if (!recorded) return false;

  const recordedIpsum = recorded.ipsum_hits ?? 0;
  const recordedNeighbors = recorded.ipsum_slash24_neighbors ?? 0;
  const recordedTor = recorded.tor_exit === true;

  return (
    (recordedTor && !offline.risk.isTorExit) ||
    (recordedIpsum >= 3 && offline.risk.ipsumHits < recordedIpsum) ||
    (recordedNeighbors >= 10 && offline.neighbor24.flaggedCount < recordedNeighbors)
  );
}

function replayRecordedThreatSignals(
  item: BenchmarkEntry,
  offline: OfflineLookupResult,
): OfflineLookupResult {
  const recorded = item.competitor_scores?.live_signals_20261208;
  const recordedIpsum = recorded?.ipsum_hits ?? 0;
  const recordedNeighbors = recorded?.ipsum_slash24_neighbors ?? 0;
  const recordedTor = recorded?.tor_exit === true;

  return {
    ...offline,
    risk: {
      ...offline.risk,
      ipsumHits: Math.max(offline.risk.ipsumHits, recordedIpsum),
      isTorExit: offline.risk.isTorExit || recordedTor,
    },
    neighbor24: {
      ...offline.neighbor24,
      flaggedCount: Math.max(offline.neighbor24.flaggedCount, recordedNeighbors),
      highConfidenceCount: Math.max(
        offline.neighbor24.highConfidenceCount,
        recordedNeighbors >= 20 ? Math.floor(recordedNeighbors / 2) : 0,
      ),
    },
  };
}

function checkDynamicAssertions(
  item: BenchmarkEntry,
  report: IpReport,
  suffix = '',
): string[] {
  const errs: string[] = [];
  const score = report.score.value;
  const [minS, maxS] = item.expected_score_range;

  if (score === null) {
    errs.push(`${item.ip} (${item.label})${suffix}: got null score`);
    return errs;
  }

  if (item.required_flags?.isTor !== undefined && report.flags.isTor !== item.required_flags.isTor) {
    errs.push(
      `${item.ip} (${item.label})${suffix}: flags.isTor expected ${String(item.required_flags.isTor)}, got ${String(report.flags.isTor)}`,
    );
  }
  if (item.category === 'tor' && score > 35) {
    errs.push(`${item.ip} (${item.label})${suffix}: Tor redline >35, got ${score}`);
  }
  if (item.category === 'blacklist_high' && score > 35) {
    errs.push(`${item.ip} (${item.label})${suffix}: blacklist_high redline >35, got ${score}`);
  }
  if (item.category === 'datacenter_dirty' && score > 60) {
    errs.push(`${item.ip} (${item.label})${suffix}: datacenter_dirty redline >60, got ${score}`);
  }
  if (score < minS || score > maxS) {
    errs.push(`${item.ip} (${item.label})${suffix}: score ${score} outside [${minS}, ${maxS}]`);
  }
  return errs;
}

function validateBenchmarkFixture(raw: unknown): BenchmarkEntry[] {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { ips?: unknown }).ips)) {
    throw new Error('Invalid benchmark-ips.json: missing ips array');
  }
  const entries = (raw as { ips: Array<Record<string, unknown>> }).ips;
  if (entries.length === 0) {
    throw new Error('Invalid benchmark-ips.json: ips array is empty');
  }

  return entries.map((entry, idx) => {
    for (const key of Object.keys(entry)) {
      if (!KNOWN_ENTRY_FIELDS.has(key)) {
        throw new Error(`Unknown fixture field "${key}" at entry #${idx} (${String(entry.ip)})`);
      }
    }
    if (typeof entry.ip !== 'string' || !parseIp(entry.ip)) {
      throw new Error(`Invalid IP "${String(entry.ip)}" at entry #${idx}`);
    }
    if (typeof entry.category !== 'string' || !KNOWN_CATEGORIES.has(entry.category)) {
      throw new Error(`Unknown benchmark category "${String(entry.category)}" for ${entry.ip}`);
    }
    if (
      !Array.isArray(entry.allowed_types) ||
      entry.allowed_types.length === 0 ||
      !entry.allowed_types.every((t) => typeof t === 'string' && VALID_IP_TYPES.has(t as IpType))
    ) {
      throw new Error(`Invalid allowed_types for ${entry.ip}`);
    }
    if (entry.required_flags !== undefined) {
      if (!entry.required_flags || typeof entry.required_flags !== 'object' || Array.isArray(entry.required_flags)) {
        throw new Error(`Invalid required_flags object for ${entry.ip}`);
      }
      for (const [fk, fv] of Object.entries(entry.required_flags as Record<string, unknown>)) {
        if (!VALID_FLAG_KEYS.has(fk) || typeof fv !== 'boolean') {
          throw new Error(`Unknown or non-boolean required_flags.${fk} for ${entry.ip}`);
        }
      }
    }
    if (
      entry.expected_reason_code !== undefined &&
      (typeof entry.expected_reason_code !== 'string' || !VALID_REASON_CODES.has(entry.expected_reason_code))
    ) {
      throw new Error(`Unknown expected_reason_code "${String(entry.expected_reason_code)}" for ${entry.ip}`);
    }
    if (
      !Array.isArray(entry.expected_score_range) ||
      entry.expected_score_range.length !== 2 ||
      typeof entry.expected_score_range[0] !== 'number' ||
      typeof entry.expected_score_range[1] !== 'number'
    ) {
      throw new Error(`Invalid expected_score_range for ${entry.ip}`);
    }
    return entry as unknown as BenchmarkEntry;
  });
}

describe('benchmark-ips.json real-data redlines (integration)', () => {
  const dataDir = process.env.IPQC_DATA_DIR?.trim() || path.join(process.cwd(), 'data');
  let sharedStore: DatasetStore | null = null;

  function getStore(): DatasetStore {
    if (!sharedStore) {
      const dataManifest = path.join(dataDir, 'manifest.json');
      if (!fs.existsSync(dataManifest)) {
        throw new Error(`Missing real offline dataset manifest at ${dataManifest}. Set IPQC_DATA_DIR or build data/.`);
      }
      sharedStore = new DatasetStore(dataDir);
      sharedStore.forceReload();
    }
    return sharedStore;
  }

  it('passes all type, flag, reasonCode, score range, and anti-happy-table redlines against real offline datasets', () => {
    const benchPath = path.join(
      process.cwd(),
      'src/lib/scoring/__tests__/fixtures/benchmark-ips.json',
    );
    if (!fs.existsSync(benchPath)) {
      throw new Error(`Missing benchmark fixture at ${benchPath}`);
    }

    const entries = validateBenchmarkFixture(JSON.parse(fs.readFileSync(benchPath, 'utf8')));
    const store = getStore();

    const failures: string[] = [];
    const decayedLogs: string[] = [];
    let smallIspTotal = 0;
    let smallIspResidentialCount = 0;
    let smallIspUnverifiedCount = 0;
    let smallIspCappedCount = 0;

    for (const item of entries) {
      const parsed = parseIp(item.ip)!;
      const offline = store.lookup(parsed);
      const report = evaluateIpReport({ parsed, offline }) as IpReport & {
        ipTypeReasonCode?: string;
      };
      const score = report.score.value;
      const isDyn = isDynamicThreatFixture(item);

      if (score === null) {
        failures.push(`${item.ip} (${item.label}): got null score`);
        continue;
      }

      if (!item.allowed_types.includes(report.ipType)) {
        failures.push(
          `${item.ip} (${item.label}): ipType "${report.ipType}" not in allowed_types [${item.allowed_types.join(', ')}]`,
        );
      }

      if (item.required_flags) {
        for (const [flagKey, expectedVal] of Object.entries(item.required_flags)) {
          if (isDyn && flagKey === 'isTor') continue;
          const actualVal = report.flags[flagKey as keyof typeof report.flags];
          if (actualVal !== expectedVal) {
            failures.push(
              `${item.ip} (${item.label}): flags.${flagKey} expected ${String(expectedVal)}, got ${String(actualVal)}`,
            );
          }
        }
      }

      if (item.expected_reason_code && report.ipTypeReasonCode !== item.expected_reason_code) {
        failures.push(
          `${item.ip} (${item.label}): expected ipTypeReasonCode "${item.expected_reason_code}", got "${String(report.ipTypeReasonCode)}"`,
        );
      }

      if (item.category === 'vpn' && score > 65) {
        failures.push(`${item.ip} (${item.label}): vpn redline >65, got ${score}`);
      }
      if (
        (item.category === 'residential' || item.category === 'restricted_residential') &&
        score < 90
      ) {
        failures.push(`${item.ip} (${item.label}): residential redline <90, got ${score}`);
      }
      if (item.category === 'backbone_transit') {
        if (report.ipType === 'residential') {
          failures.push(`${item.ip} (${item.label}): backbone_transit redline misclassified as residential`);
        }
        // A split between sources does not necessarily differ from the registration country.
        const split = report.geo.discrepancyLevel === 'country';
        const registered = offline.registeredCountry ?? offline.asn.country;
        const located = report.geo.primary.countryCode;
        const broadcast = Boolean(registered && located && registered !== located);
        const deductions = new Map(report.score.breakdown.map((row) => [row.id, row.delta]));
        const ceiling = 94 - (split ? 4 : 0) - (broadcast ? 5 : 0);
        if (
          deductions.get('backbone_transit') !== -6 ||
          deductions.get('geo_country_split') !== (split ? -4 : undefined) ||
          deductions.get('broadcast_ip') !== (broadcast ? -5 : undefined) ||
          score > ceiling
        ) {
          failures.push(`${item.ip} (${item.label}): inconsistent backbone/geo deductions or score ${score} > ${ceiling}`);
        }
      }

      if (item.category === 'small_isp') {
        smallIspTotal++;
        if (report.ipType === 'residential') smallIspResidentialCount++;
        if (report.ipType === 'isp_unverified') smallIspUnverifiedCount++;
        if (report.score.appliedCap !== null) smallIspCappedCount++;
      }

      const liveDynamicFailures = checkDynamicAssertions(item, report);
      if (liveDynamicFailures.length > 0) {
        if (hasDecayedDynamicThreat(item, offline)) {
          // 即使上游滚动黑名单已自然过期，脏机房静态归属也绝不能评成干净家宽分数
          if (item.category === 'datacenter_dirty' && score > 86) {
            failures.push(
              `${item.ip} (${item.label}): decayed datacenter_dirty static score >86, got ${score}`,
            );
          }
          const replayedOffline = replayRecordedThreatSignals(item, offline);
          const replayedReport = evaluateIpReport({ parsed, offline: replayedOffline });
          const replayFailures = checkDynamicAssertions(item, replayedReport, ' [baseline-replay]');
          failures.push(...replayFailures);
          const rec = item.competitor_scores?.live_signals_20261208;
          decayedLogs.push(
            `${item.ip} (${item.category}): live ipsum=${offline.risk.ipsumHits}/tor=${offline.risk.isTorExit}/score=${score} vs recorded ipsum=${rec?.ipsum_hits ?? 0}/tor=${Boolean(rec?.tor_exit)} -> replayed=${replayedReport.score.value}`,
          );
        } else {
          failures.push(...liveDynamicFailures);
        }
      }
    }

    if (decayedLogs.length > 0) {
      console.info(`[benchmark dynamic-decay] ${decayedLogs.length} fixture(s) aged out of rolling lists:\n  - ${decayedLogs.join('\n  - ')}`);
    }

    expect(failures).toEqual([]);
    expect(smallIspTotal).toBeGreaterThanOrEqual(6);
    const smallIspResidentialRate = smallIspResidentialCount / smallIspTotal;
    const smallIspUnverifiedRate = smallIspUnverifiedCount / smallIspTotal;
    const smallIspCapRate = smallIspCappedCount / smallIspTotal;
    console.info(
      `[benchmark small_isp] total=${smallIspTotal}, residential=${smallIspResidentialCount} (${(smallIspResidentialRate * 100).toFixed(1)}%), isp_unverified=${smallIspUnverifiedCount} (${(smallIspUnverifiedRate * 100).toFixed(1)}%), capped=${smallIspCappedCount} (${(smallIspCapRate * 100).toFixed(1)}%)`,
    );
    expect(smallIspResidentialRate).toBeGreaterThan(0);
    expect(smallIspResidentialRate).toBeLessThan(1);
    expect(smallIspUnverifiedRate).toBeGreaterThan(0);
    expect(smallIspUnverifiedRate).toBeLessThan(1);
    expect(smallIspCapRate).toBe(0);
  });

  it('enforces anti-happy-table redlines on live dynamic threat cohorts sampled from risk-v4.bin', () => {
    const store = getStore();
    const riskPath = path.join(dataDir, 'risk-v4.bin');
    const risk = decodeRiskIndexV4(fs.readFileSync(riskPath));

    const TARGET_SAMPLES = 15;
    const seenDcNet24 = new Set<number>();
    const seenBlNet24 = new Set<number>();
    const seenTorNet24 = new Set<number>();

    const dcScores: number[] = [];
    const blScores: number[] = [];
    const torScores: number[] = [];
    const failures: string[] = [];

    for (let i = 0; i < risk.ipCount; i++) {
      if (
        dcScores.length >= TARGET_SAMPLES &&
        blScores.length >= TARGET_SAMPLES &&
        torScores.length >= TARGET_SAMPLES
      ) {
        break;
      }

      const ipInt = risk.ips[i];
      if (isPrivateIpv4(ipInt)) continue;

      const flag = risk.ipFlags[i];
      const ipsum = flag & RISK_FLAG_IPSUM_MASK;
      const isTor = (flag & RISK_FLAG_TOR_EXIT) !== 0;
      const net24 = ipInt >>> 8;

      const needDc = ipsum >= 4 && !isTor && dcScores.length < TARGET_SAMPLES && !seenDcNet24.has(net24);
      const needBl = ipsum >= 8 && blScores.length < TARGET_SAMPLES && !seenBlNet24.has(net24);
      const needTor = isTor && torScores.length < TARGET_SAMPLES && !seenTorNet24.has(net24);

      if (!needDc && !needBl && !needTor) continue;

      const ip = intToIpv4(ipInt);
      const parsed = parseIp(ip);
      if (!parsed || parsed.isPrivate || parsed.isBogon) continue;

      const offline = store.lookup(parsed);

      if (
        needDc &&
        offline.cloud.isDatacenter &&
        !offline.cloud.isCdnEdge &&
        !offline.cloud.isVpn &&
        !offline.cloud.isRelay
      ) {
        seenDcNet24.add(net24);
        const report = evaluateIpReport({ parsed, offline });
        const score = report.score.value;
        if (!report.flags.isDatacenter) {
          failures.push(`live datacenter_dirty ${ip} (ipsum=${ipsum}): flags.isDatacenter expected true`);
        }
        if (score === null || score > 60) {
          failures.push(`live datacenter_dirty ${ip} (ipsum=${ipsum}): score redline >60, got ${String(score)}`);
        } else {
          dcScores.push(score);
        }
      }

      if (needBl) {
        seenBlNet24.add(net24);
        const report = evaluateIpReport({ parsed, offline });
        const score = report.score.value;
        if (score === null || score > 35) {
          failures.push(`live blacklist_high ${ip} (ipsum=${ipsum}): score redline >35, got ${String(score)}`);
        } else {
          blScores.push(score);
        }
      }

      if (needTor) {
        seenTorNet24.add(net24);
        const report = evaluateIpReport({ parsed, offline });
        const score = report.score.value;
        if (!report.flags.isTor) {
          failures.push(`live tor ${ip}: flags.isTor expected true`);
        }
        if (score === null || score > 35) {
          failures.push(`live tor ${ip}: score redline >35, got ${String(score)}`);
        } else {
          torScores.push(score);
        }
      }
    }

    expect(failures).toEqual([]);
    expect(dcScores.length).toBeGreaterThanOrEqual(10);
    expect(blScores.length).toBeGreaterThanOrEqual(5);
    expect(torScores.length).toBeGreaterThanOrEqual(10);

    console.info(
      `[benchmark live-cohorts] datacenter_dirty=${dcScores.length} (${Math.min(...dcScores)}..${Math.max(...dcScores)}), blacklist_high=${blScores.length} (${Math.min(...blScores)}..${Math.max(...blScores)}), tor=${torScores.length} (${Math.min(...torScores)}..${Math.max(...torScores)})`,
    );
  });
});
