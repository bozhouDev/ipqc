import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIp } from '@/lib/datasets/ip-utils';
import { DatasetStore } from '@/lib/datasets/store';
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
  it('passes all type, flag, reasonCode, score range, and anti-happy-table redlines against real offline datasets', () => {
    const dataDir = process.env.IPQC_DATA_DIR?.trim() || path.join(process.cwd(), 'data');
    const dataManifest = path.join(dataDir, 'manifest.json');
    if (!fs.existsSync(dataManifest)) {
      throw new Error(`Missing real offline dataset manifest at ${dataManifest}. Set IPQC_DATA_DIR or build data/.`);
    }

    const benchPath = path.join(
      process.cwd(),
      'src/lib/scoring/__tests__/fixtures/benchmark-ips.json',
    );
    if (!fs.existsSync(benchPath)) {
      throw new Error(`Missing benchmark fixture at ${benchPath}`);
    }

    const entries = validateBenchmarkFixture(JSON.parse(fs.readFileSync(benchPath, 'utf8')));
    const store = new DatasetStore(dataDir);
    store.forceReload();

    const failures: string[] = [];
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
      const [minS, maxS] = item.expected_score_range;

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

      if (item.category === 'tor' && score > 35) {
        failures.push(`${item.ip} (${item.label}): Tor redline >35, got ${score}`);
      }
      if (item.category === 'blacklist_high' && score > 35) {
        failures.push(`${item.ip} (${item.label}): blacklist_high redline >35, got ${score}`);
      }
      if (item.category === 'datacenter_dirty' && score > 60) {
        failures.push(`${item.ip} (${item.label}): datacenter_dirty redline >60, got ${score}`);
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
        if (score > 89) {
          failures.push(`${item.ip} (${item.label}): backbone_transit redline >89, got ${score}`);
        }
      }

      if (item.category === 'small_isp') {
        smallIspTotal++;
        if (report.ipType === 'residential') smallIspResidentialCount++;
        if (report.ipType === 'isp_unverified') smallIspUnverifiedCount++;
        if (report.score.appliedCap !== null) smallIspCappedCount++;
      }

      if (score < minS || score > maxS) {
        failures.push(
          `${item.ip} (${item.label}): score ${score} outside [${minS}, ${maxS}]`,
        );
      }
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
});
