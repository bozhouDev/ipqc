import { describe, expect, it } from 'vitest';
import {
  evaluateCountryCheck,
  evaluateZoneCheck,
  EXTENDED_MARKET_CODES,
  getCountryTimeZones,
  isReliableExitCountry,
  normalizeCountryCode,
} from '../market';
import type { IpReport } from '@/types/ipqc';

function reportStub(country: string | null, tz: string | null, discrepancyLevel: 'none' | 'city' | 'country' = 'none', sourceCount = 3): IpReport {
  return {
    ip: '198.51.100.1',
    version: 4,
    geo: {
      primary: { countryCode: country ?? '', timezone: tz ?? undefined },
      sourceCount,
      discrepancyLevel,
    },
    flags: { infrastructureKind: null },
  } as unknown as IpReport;
}

describe('TikTok market & timezone comparison', () => {
  const WINTER = Date.parse('2026-12-31T00:00:00.000Z');
  const SUMMER = Date.parse('2026-06-15T00:00:00.000Z');

  it('rejects non-single-country codes and checks exit reliability', () => {
    expect(normalizeCountryCode('us')).toBe('US');
    expect(normalizeCountryCode('XX')).toBeNull();
    expect(normalizeCountryCode('ZZ')).toBeNull();
    expect(normalizeCountryCode('T1')).toBeNull();
    expect(normalizeCountryCode('EU')).toBeNull();
    expect(isReliableExitCountry(reportStub('US', 'America/Los_Angeles', 'none', 1))).toBe(false);
    expect(isReliableExitCountry(reportStub('US', 'America/Los_Angeles', 'country', 3))).toBe(false);
    expect(isReliableExitCountry(reportStub('US', 'America/Los_Angeles', 'city', 3))).toBe(true);
  });

  it('distinguishes winter (16h) vs summer DST (15h) for Los Angeles and 13h nearest US set', () => {
    const rLa = reportStub('US', 'America/Los_Angeles');
    const cAuto = evaluateCountryCheck('self', { kind: 'auto' }, rLa);
    const zWinter = evaluateZoneCheck({ market: { kind: 'auto' }, countryCheck: cAuto, report: rLa, browserTz: 'Asia/Shanghai', browserLang: 'zh-CN', atMs: WINTER });
    const zSummer = evaluateZoneCheck({ market: { kind: 'auto' }, countryCheck: cAuto, report: rLa, browserTz: 'Asia/Shanghai', browserLang: 'zh-CN', atMs: SUMMER });
    expect(zWinter.basis).toBe('exitZone');
    expect(zWinter.deltaMinutes).toBe(16 * 60);
    expect(zSummer.deltaMinutes).toBe(15 * 60);

    // Without exit timezone, falls back to US representative set (America/New_York UTC-5 vs Shanghai UTC+8 = 13h)
    const rNoTz = reportStub('US', null);
    const zSet = evaluateZoneCheck({ market: { kind: 'auto' }, countryCheck: cAuto, report: rNoTz, browserTz: 'Asia/Shanghai', browserLang: 'zh-CN', atMs: WINTER });
    expect(zSet.basis).toBe('countrySet');
    expect(zSet.deltaMinutes).toBe(13 * 60);
  });

  it('handles 0/30/60/90/180m deltas, Seller Center off, and pauses auto tz on geoSplit', () => {
    const rJp = reportStub('JP', 'Asia/Tokyo');
    const cJp = evaluateCountryCheck('self', { kind: 'auto' }, rJp);
    expect(evaluateZoneCheck({ market: { kind: 'auto' }, countryCheck: cJp, report: rJp, browserTz: 'Asia/Tokyo', browserLang: 'ja', atMs: SUMMER }).deltaMinutes).toBe(0);
    expect(evaluateZoneCheck({ market: { kind: 'manual', country: 'TH' }, countryCheck: cJp, report: rJp, browserTz: 'Asia/Yangon', browserLang: 'th', atMs: SUMMER }).deltaMinutes).toBe(30);
    expect(evaluateZoneCheck({ market: { kind: 'manual', country: 'JP' }, countryCheck: cJp, report: rJp, browserTz: 'Asia/Shanghai', browserLang: 'zh-CN', atMs: SUMMER }).deltaMinutes).toBe(60);
    expect(evaluateZoneCheck({ market: { kind: 'manual', country: 'AU' }, countryCheck: cJp, report: rJp, browserTz: 'Asia/Yangon', browserLang: 'en-AU', atMs: SUMMER }).deltaMinutes).toBe(90);

    const seller = evaluateZoneCheck({ market: { kind: 'seller' }, countryCheck: { exit: 'US', target: null, comparison: 'off' }, report: rJp, browserTz: 'Asia/Shanghai', browserLang: 'zh-CN', atMs: SUMMER });
    expect(seller.basis).toBe('off');
    expect(seller.language).toBe('off');

    const splitReport = reportStub('US', 'America/Los_Angeles', 'country', 3);
    const cSplit = evaluateCountryCheck('self', { kind: 'auto' }, splitReport);
    const zSplit = evaluateZoneCheck({ market: { kind: 'auto' }, countryCheck: cSplit, report: splitReport, browserTz: 'Asia/Shanghai', browserLang: 'zh-CN', atMs: WINTER });
    expect(zSplit.basis).toBe('unknown');
    expect(zSplit.deltaMinutes).toBeNull();
  });

  it('handles Lookup country comparison strictly without timezone', () => {
    const rUs = reportStub('US', 'America/Los_Angeles');
    expect(evaluateCountryCheck('lookup', { kind: 'none' }, rUs).comparison).toBe('off');
    expect(evaluateCountryCheck('lookup', { kind: 'manual', country: 'US' }, rUs).comparison).toBe('same');
    expect(evaluateCountryCheck('lookup', { kind: 'manual', country: 'JP' }, rUs).comparison).toBe('different');
    expect(evaluateCountryCheck('lookup', { kind: 'manual', country: 'JP' }, reportStub('US', null, 'country', 3)).comparison).toBe('uncertain');
    expect(evaluateCountryCheck('lookup', { kind: 'manual', country: 'JP' }, reportStub('US', null, 'none', 1)).comparison).toBe('uncertain');
    expect(EXTENDED_MARKET_CODES).toContain('CH');
    expect(getCountryTimeZones('CH')).toContain('Europe/Zurich');
  });
});
