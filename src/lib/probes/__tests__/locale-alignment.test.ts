import { describe, expect, it } from 'vitest';
import {
  MULTILINGUAL_COUNTRY_MAP,
  compareLanguageAlignment,
  compareTimezoneAlignment,
  getTimezoneOffsetMinutes,
  resolvePlatformLocaleAlignment,
} from '../locale-alignment';

const FORBIDDEN_COPY_RE = /能用|露馅|真实出口|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box|绕过/i;

describe('locale-alignment', () => {
  describe('MULTILINGUAL_COUNTRY_MAP', () => {
    it('covers all 61 required countries/regions with lowercase BCP47 base codes', () => {
      const requiredCountries = [
        'US', 'GB', 'CA', 'AU', 'NZ', 'SG', 'JP', 'KR', 'TW', 'HK', 'MO', 'CN',
        'DE', 'FR', 'CH', 'NL', 'SE', 'NO', 'FI', 'DK', 'IE', 'IT', 'ES', 'PT',
        'BR', 'MX', 'IN', 'ID', 'MY', 'TH', 'VN', 'PH', 'PL', 'CZ', 'AT', 'BE',
        'LU', 'IL', 'AE', 'SA', 'TR', 'RU', 'UA', 'ZA', 'AR', 'CL', 'CO', 'PE',
        'RO', 'HU', 'GR', 'BG', 'HR', 'SK', 'SI', 'EE', 'LV', 'LT', 'IS', 'CY',
        'MT',
      ];

      expect(Object.keys(MULTILINGUAL_COUNTRY_MAP).length).toBeGreaterThanOrEqual(55);
      for (const code of requiredCountries) {
        const langs = MULTILINGUAL_COUNTRY_MAP[code];
        expect(langs, `missing country ${code}`).toBeDefined();
        expect(langs.length, `empty langs for ${code}`).toBeGreaterThan(0);
        for (const lang of langs) {
          expect(lang).toMatch(/^[a-z]{2,3}$/);
        }
      }

      expect(MULTILINGUAL_COUNTRY_MAP.SG).toEqual(['en', 'zh', 'ms', 'ta']);
      expect(MULTILINGUAL_COUNTRY_MAP.CA).toEqual(['en', 'fr']);
      expect(MULTILINGUAL_COUNTRY_MAP.CH).toEqual(['de', 'fr', 'it', 'rm']);
      expect(MULTILINGUAL_COUNTRY_MAP.HK).toEqual(['zh', 'en']);
      expect(MULTILINGUAL_COUNTRY_MAP.US).toEqual(['en', 'es']);
    });
  });

  describe('getTimezoneOffsetMinutes', () => {
    it('calculates DST-aware offsets including half-hour and 45-minute zones', () => {
      const winter = new Date('2026-01-15T12:00:00Z');
      const summer = new Date('2026-07-15T12:00:00Z');

      expect(getTimezoneOffsetMinutes('UTC', winter)).toBe(0);
      expect(getTimezoneOffsetMinutes('Asia/Shanghai', winter)).toBe(480);
      expect(getTimezoneOffsetMinutes('Asia/Tokyo', winter)).toBe(540);
      expect(getTimezoneOffsetMinutes('Asia/Kolkata', winter)).toBe(330);
      expect(getTimezoneOffsetMinutes('Asia/Kathmandu', winter)).toBe(345);

      // America/New_York observes DST: EST (-300) in Jan, EDT (-240) in Jul
      expect(getTimezoneOffsetMinutes('America/New_York', winter)).toBe(-300);
      expect(getTimezoneOffsetMinutes('America/New_York', summer)).toBe(-240);

      // America/Los_Angeles: PST (-480) in Jan, PDT (-420) in Jul
      expect(getTimezoneOffsetMinutes('America/Los_Angeles', winter)).toBe(-480);
      expect(getTimezoneOffsetMinutes('America/Los_Angeles', summer)).toBe(-420);

      // Europe/London: GMT (0) in Jan, BST (+60) in Jul
      expect(getTimezoneOffsetMinutes('Europe/London', winter)).toBe(0);
      expect(getTimezoneOffsetMinutes('Europe/London', summer)).toBe(60);
    });

    it('handles year-boundary rollover accurately and never throws on invalid inputs', () => {
      const yearEnd = new Date('2026-12-31T23:30:00Z');
      expect(getTimezoneOffsetMinutes('Asia/Shanghai', yearEnd)).toBe(480);
      expect(getTimezoneOffsetMinutes('Pacific/Chatham', yearEnd)).toBe(825); // +13:45 in NZ summer

      expect(getTimezoneOffsetMinutes('Mars/Olympus')).toBeNull();
      expect(getTimezoneOffsetMinutes('')).toBeNull();
      expect(getTimezoneOffsetMinutes('   ')).toBeNull();
      expect(getTimezoneOffsetMinutes('UTC', new Date('invalid'))).toBeNull();
    });
  });

  describe('compareTimezoneAlignment', () => {
    const winter = new Date('2026-01-15T12:00:00Z');

    it('marks exact IANA match and canonical aliases as aligned', () => {
      const exact = compareTimezoneAlignment('America/Los_Angeles', 'America/Los_Angeles', 'US', winter);
      expect(exact.status).toBe('aligned');
      expect(exact.offsetDiffMinutes).toBe(0);
      expect(exact.isChinaMainlandTimezone).toBe(false);
      expect(exact.recommendation).toBeNull();

      const cnAlias = compareTimezoneAlignment('Asia/Chongqing', 'Asia/Shanghai', 'CN', winter);
      expect(cnAlias.status).toBe('aligned');
      expect(cnAlias.offsetDiffMinutes).toBe(0);
      expect(cnAlias.isChinaMainlandTimezone).toBe(true);

      const prcAlias = compareTimezoneAlignment('PRC', 'Asia/Shanghai', 'CN', winter);
      expect(prcAlias.status).toBe('aligned');
      expect(prcAlias.isChinaMainlandTimezone).toBe(true);
    });

    it('marks different IANA names within <= 60 minutes offset as offset-match', () => {
      // Asia/Shanghai (+480) vs Asia/Singapore (+480) -> diff 0
      const sameOffset = compareTimezoneAlignment('Asia/Shanghai', 'Asia/Singapore', 'SG', winter);
      expect(sameOffset.status).toBe('offset-match');
      expect(sameOffset.offsetDiffMinutes).toBe(0);
      expect(sameOffset.isChinaMainlandTimezone).toBe(true);
      expect(sameOffset.recommendation).toBeNull();

      // Asia/Shanghai (+480) vs Asia/Tokyo (+540) -> diff -60 (<= 60)
      const oneHourDiff = compareTimezoneAlignment('Asia/Shanghai', 'Asia/Tokyo', 'JP', winter);
      expect(oneHourDiff.status).toBe('offset-match');
      expect(oneHourDiff.offsetDiffMinutes).toBe(-60);
      expect(oneHourDiff.recommendation).toBeNull();

      // Asia/Kolkata (+330) vs Asia/Kathmandu (+345) -> diff -15 (<= 60)
      const fifteenMin = compareTimezoneAlignment('Asia/Kolkata', 'Asia/Kathmandu', 'NP', winter);
      expect(fifteenMin.status).toBe('offset-match');
      expect(fifteenMin.offsetDiffMinutes).toBe(-15);
    });

    it('marks > 60 minutes offset difference as mismatch with neutral recommendation', () => {
      const res = compareTimezoneAlignment('Asia/Shanghai', 'America/New_York', 'US', winter);
      expect(res.status).toBe('mismatch');
      expect(res.browserOffsetMinutes).toBe(480);
      expect(res.exitOffsetMinutes).toBe(-300);
      expect(res.offsetDiffMinutes).toBe(780);
      expect(res.isChinaMainlandTimezone).toBe(true);
      expect(res.recommendation).toContain('America/New_York');
      expect(res.summary).not.toMatch(FORBIDDEN_COPY_RE);
      expect(res.recommendation).not.toMatch(FORBIDDEN_COPY_RE);
    });

    it('detects all China mainland timezones accurately', () => {
      for (const tz of ['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Urumqi', 'PRC']) {
        const res = compareTimezoneAlignment(tz, 'America/Los_Angeles', 'US', winter);
        expect(res.isChinaMainlandTimezone, `expected true for ${tz}`).toBe(true);
      }
      expect(compareTimezoneAlignment('Asia/Hong_Kong', 'America/Los_Angeles', 'US', winter).isChinaMainlandTimezone).toBe(false);
      expect(compareTimezoneAlignment('Asia/Taipei', 'America/Los_Angeles', 'US', winter).isChinaMainlandTimezone).toBe(false);
      expect(compareTimezoneAlignment('Asia/Macau', 'America/Los_Angeles', 'US', winter).isChinaMainlandTimezone).toBe(false);
      // 固定偏移 Etc/GMT-8 定位不到地区，不标为中国大陆时区
      expect(compareTimezoneAlignment('Etc/GMT-8', 'Asia/Tokyo', 'JP', winter).isChinaMainlandTimezone).toBe(false);
    });

    it('matches Asia/Shanghai with Australia/Perth as offset-match (UTC+8), distinct from Australia/Sydney', () => {
      const perth = compareTimezoneAlignment('Asia/Shanghai', 'Australia/Perth', 'AU', winter);
      expect(perth.status).toBe('offset-match');
      expect(perth.offsetDiffMinutes).toBe(0);
      expect(perth.isChinaMainlandTimezone).toBe(true);

      const sydney = compareTimezoneAlignment('Asia/Shanghai', 'Australia/Sydney', 'AU', winter);
      expect(sydney.status).toBe('mismatch');
      expect(sydney.isChinaMainlandTimezone).toBe(true);
    });

    it('returns unknown when either timezone is missing or invalid', () => {
      expect(compareTimezoneAlignment(null, 'America/New_York', 'US', winter).status).toBe('unknown');
      expect(compareTimezoneAlignment('Asia/Shanghai', null, 'US', winter).status).toBe('unknown');
      expect(compareTimezoneAlignment('Asia/Shanghai', null, 'US', winter).isChinaMainlandTimezone).toBe(true);
      expect(compareTimezoneAlignment('Invalid/Zone', 'America/New_York', 'US', winter).status).toBe('unknown');
    });
  });

  describe('resolvePlatformLocaleAlignment', () => {
    const fixedDate = new Date('2026-01-15T12:00:00Z');

    it('recomputes timezone and language alignment using platform exit when usesDifferentEgress is true', () => {
      const siteAlignTz = compareTimezoneAlignment(
        'Asia/Shanghai',
        'America/Los_Angeles',
        'US',
        fixedDate,
      );
      const siteAlignLang = compareLanguageAlignment(['zh-CN'], 'US');

      // 平台走了东京出口（与本站洛杉矶出口不同），不得复用本站对齐结果
      const resolved = resolvePlatformLocaleAlignment({
        isLookup: false,
        usesDifferentEgress: true,
        siteExitCountry: 'US',
        platformExitCountry: 'JP',
        platformExitTimezone: 'Asia/Tokyo',
        existingTimezoneAlignment: siteAlignTz,
        existingLanguageAlignment: siteAlignLang,
        browserTimezone: 'Asia/Shanghai',
        browserLanguages: ['ja-JP'],
        hasPlatformReport: true,
        now: fixedDate,
      });

      expect(resolved.timezoneAlignment?.exitTimezone).toBe('Asia/Tokyo');
      expect(resolved.timezoneAlignment?.status).toBe('offset-match');
      expect(resolved.timezoneAlignment?.isChinaMainlandTimezone).toBe(true);
      expect(resolved.languageAlignment?.exitCountry).toBe('JP');
      expect(resolved.languageAlignment?.status).toBe('aligned');

      // 平台走了未核实独立出口（无 platformReport、无时区）时，应重算为 unknown，而非泄露本站时区
      const unverified = resolvePlatformLocaleAlignment({
        isLookup: false,
        usesDifferentEgress: true,
        siteExitCountry: 'US',
        platformExitCountry: 'SG',
        platformExitTimezone: null,
        existingTimezoneAlignment: siteAlignTz,
        existingLanguageAlignment: siteAlignLang,
        browserTimezone: 'Asia/Shanghai',
        browserLanguages: ['zh-CN'],
        hasPlatformReport: false,
        now: fixedDate,
      });
      expect(unverified.timezoneAlignment?.exitTimezone).toBeNull();
      expect(unverified.timezoneAlignment?.status).toBe('unknown');
      expect(unverified.languageAlignment?.exitCountry).toBe('SG');
      expect(unverified.languageAlignment?.status).toBe('aligned');
    });
  });

  describe('compareLanguageAlignment', () => {
    it('aligns multilingual countries and locale region tags properly', () => {
      expect(compareLanguageAlignment(['zh-CN', 'en'], 'SG')).toMatchObject({
        status: 'aligned',
        primaryLanguage: 'zh-CN',
        isChinesePrimary: true,
        recommendation: null,
      });

      expect(compareLanguageAlignment(['fr-CA'], 'CA').status).toBe('aligned');
      expect(compareLanguageAlignment(['it-CH'], 'CH').status).toBe('aligned');
      expect(compareLanguageAlignment(['es-MX'], 'US').status).toBe('aligned');
      expect(compareLanguageAlignment(['zh-Hant-HK'], 'HK').status).toBe('aligned');
      expect(compareLanguageAlignment(['en-JP'], 'JP').status).toBe('aligned');
    });

    it('reports mismatch neutrally without shaming Chinese users or violating guardrails', () => {
      const res = compareLanguageAlignment(['zh-CN', 'zh', 'en-US'], 'US');
      expect(res.status).toBe('mismatch');
      expect(res.primaryLanguage).toBe('zh-CN');
      expect(res.expectedLanguages).toEqual(['en', 'es']);
      expect(res.exitCountry).toBe('US');
      expect(res.isChinesePrimary).toBe(true);
      expect(res.recommendation).toBeTruthy();
      expect(res.summary).not.toMatch(FORBIDDEN_COPY_RE);
      expect(res.recommendation).not.toMatch(FORBIDDEN_COPY_RE);
      expect(res.recommendation).toContain('正常');
    });

    it('returns unknown for missing languages or unmapped countries', () => {
      expect(compareLanguageAlignment([], 'US')).toMatchObject({
        status: 'unknown',
        primaryLanguage: null,
        isChinesePrimary: false,
        recommendation: null,
      });
      expect(compareLanguageAlignment(['en-US'], null).status).toBe('unknown');
      expect(compareLanguageAlignment(['en-US'], 'AQ').status).toBe('unknown');
      expect(compareLanguageAlignment(['en-US'], 'XX').status).toBe('unknown');
    });
  });
});
