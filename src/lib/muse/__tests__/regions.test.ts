import { describe, expect, it } from 'vitest';
import { makeReport } from '@/lib/purity/__tests__/fixtures';
import {
  evaluateMuseCountryCheck,
  evaluateMuseZoneCheck,
  FEATURED_MUSE_REGIONS,
  getMuseCountryTimeZones,
  isMuseOpenRegion,
  MUSE_OPEN_REGION_CODES,
  OTHER_OPEN_MUSE_REGION_CODES,
} from '../regions';

describe('Muse open-region snapshot and timezone helpers', () => {
  it('covers 52 open region codes with featured + other partition and IANA timezones', () => {
    expect(MUSE_OPEN_REGION_CODES.size).toBe(52);
    expect(FEATURED_MUSE_REGIONS[0].code).toBe('US');
    const featuredCodes = new Set(FEATURED_MUSE_REGIONS.map((r) => r.code));
    expect(featuredCodes.size + OTHER_OPEN_MUSE_REGION_CODES.length).toBe(52);

    for (const code of ['US', 'CA', 'MX', 'BR', 'GB', 'DE', 'FR', 'JP', 'SG', 'KR', 'TW', 'HK', 'MO', 'AU', 'NZ', 'IN', 'IL', 'AE', 'SA', 'QA', 'KW', 'BH', 'OM']) {
      expect(isMuseOpenRegion(code), code).toBe(true);
    }
    for (const code of ['CN', 'RU', 'VN', 'TH', 'ID', 'XX', 'ZZ', 'T1', '', null, undefined]) {
      expect(isMuseOpenRegion(code), String(code)).toBe(false);
    }
    for (const code of MUSE_OPEN_REGION_CODES) {
      expect(getMuseCountryTimeZones(code).length, `timezones for ${code}`).toBeGreaterThan(0);
    }
  });

  it('marks country-level DB splits and infrastructure as uncertain instead of open/closed', () => {
    const splitReport = makeReport({
      geo: {
        primary: {
          source: 'db-ip',
          countryName: 'United States',
          countryCode: 'US',
          city: 'LA',
          timezone: 'America/Los_Angeles',
        },
        sources: [],
        sourceCount: 3,
        hasDiscrepancy: true,
        discrepancyLevel: 'country',
      },
    });
    expect(evaluateMuseCountryCheck('self', { kind: 'auto' }, splitReport)).toMatchObject({
      exitInOpenSnapshot: null,
      comparison: 'uncertain',
      reliable: false,
    });

    const infraReport = makeReport({
      flags: { ...makeReport().flags, infrastructureKind: 'public_dns' },
    });
    expect(evaluateMuseCountryCheck('lookup', { kind: 'open_only' }, infraReport)).toMatchObject({
      exitInOpenSnapshot: null,
      comparison: 'uncertain',
      reliable: false,
    });
  });

  it('distinguishes open baseline, not_open, target_same, and target_diff deterministically', () => {
    const usReport = makeReport({
      geo: {
        primary: {
          source: 'db-ip',
          countryName: 'United States',
          countryCode: 'US',
          city: 'San Jose',
          timezone: 'America/Los_Angeles',
        },
        sources: [],
        sourceCount: 2,
        hasDiscrepancy: false,
        discrepancyLevel: 'none',
      },
    });
    const cnReport = makeReport({
      geo: {
        primary: {
          source: 'db-ip',
          countryName: 'China',
          countryCode: 'CN',
          city: 'Shanghai',
          timezone: 'Asia/Shanghai',
        },
        sources: [],
        sourceCount: 2,
        hasDiscrepancy: false,
        discrepancyLevel: 'none',
      },
    });

    expect(evaluateMuseCountryCheck('self', { kind: 'auto' }, usReport)).toMatchObject({
      exitInOpenSnapshot: true,
      comparison: 'open_baseline',
    });
    expect(evaluateMuseCountryCheck('lookup', { kind: 'open_only' }, cnReport)).toMatchObject({
      exitInOpenSnapshot: false,
      comparison: 'not_open',
    });
    expect(evaluateMuseCountryCheck('self', { kind: 'manual', country: 'US' }, usReport)).toMatchObject({
      exitInOpenSnapshot: true,
      comparison: 'target_same',
    });
    expect(evaluateMuseCountryCheck('lookup', { kind: 'manual', country: 'JP' }, usReport)).toMatchObject({
      exitInOpenSnapshot: true,
      comparison: 'target_diff',
    });
    expect(evaluateMuseCountryCheck('lookup', { kind: 'manual', country: 'JP' }, cnReport)).toMatchObject({
      exitInOpenSnapshot: false,
      comparison: 'target_diff',
    });
  });

  it('computes timezone offsets strictly from passed atMs without reading Date.now()', () => {
    const atMs = Date.parse('2026-12-31T12:00:00Z');
    const usReport = makeReport({
      geo: {
        primary: {
          source: 'db-ip',
          countryName: 'United States',
          countryCode: 'US',
          city: 'LA',
          timezone: 'America/Los_Angeles',
        },
        sources: [],
        sourceCount: 2,
        hasDiscrepancy: false,
        discrepancyLevel: 'none',
      },
    });
    const cc = evaluateMuseCountryCheck('self', { kind: 'auto' }, usReport);
    const aligned = evaluateMuseZoneCheck({
      selection: { kind: 'auto' },
      countryCheck: cc,
      report: usReport,
      browserTz: 'America/Los_Angeles',
      browserLang: 'en-US',
      atMs,
    });
    expect(aligned.deltaMinutes).toBe(0);
    expect(aligned.language).toBe('typical');

    const far = evaluateMuseZoneCheck({
      selection: { kind: 'auto' },
      countryCheck: cc,
      report: usReport,
      browserTz: 'Asia/Shanghai',
      browserLang: 'zh-CN',
      atMs,
    });
    expect(far.deltaMinutes).toBe(16 * 60);
    expect(far.language).toBe('other');
  });
});
