import { describe, expect, it } from 'vitest';
import type { IpReport } from '@/types/ipqc';
import {
  buildChineseBrowserSignals,
  buildOverallHeadline,
  buildPrioritySuggestions,
  evaluateEnvironment,
  type BrowserEnvironmentSnapshot,
} from '../environment';

function makeSnapshot(
  overrides: Partial<BrowserEnvironmentSnapshot> = {},
): BrowserEnvironmentSnapshot {
  return {
    timezone: 'America/Los_Angeles',
    dateOffsetMinutes: 480,
    intlOffsetMinutes: 480,
    languages: ['en-US', 'en'],
    intlLocale: 'en-US',
    simplifiedChineseFonts: [],
    traditionalChineseFonts: [],
    fontProbeSupported: true,
    speechVoiceLangs: ['en-US', 'en-GB'],
    speechVoicesSupported: true,
    currencySample: { cny: 'CN¥100.00', usd: '$100.00' },
    flagEmoji: {
      supported: true,
      rendersAsFlagGlyph: true,
      note: '系统支持完整国旗 Emoji 字形（低权重参考）',
    },
    osFamily: 'macos',
    browserFamily: 'chrome',
    ...overrides,
  };
}

function makeDatacenterReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '203.0.113.16',
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-09T00:00:00Z',
    cacheStatus: 'miss',
    dataFreshness: {
      offlineBuiltAt: null,
      onlineFetchedAt: null,
      onlineSource: null,
      degraded: false,
    },
    score: {
      value: 72,
      grade: 'moderate',
      label: '一般',
      verdict: '一般',
      insufficientEvidence: false,
      evidenceCount: 5,
      baseScore: 100,
      appliedCap: null,
      breakdown: [],
    },
    ipType: 'datacenter',
    ipTypeLabel: '数据中心/机房',
    ipTypeSource: 'detect-radar',
    asn: { asn: 25820, org: 'IT7 Networks', source: 'iptoasn' },
    geo: {
      primary: { source: 'dbip', countryCode: 'US', countryName: '美国' },
      sources: [],
      hasDiscrepancy: false,
    },
    nativeCheck: {
      status: 'broadcast',
      label: '广播 IP',
      registeredCountry: 'CA',
      locatedCountry: 'US',
      note: '',
      source: 'nro',
    },
    neighbor: {
      cidr24: '203.0.113.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ratio: 0,
      level: 'clean',
      summary: '干净',
      source: 'ipsum',
    },
    flags: {
      isTor: false,
      isVpn: false,
      isProxy: false,
      isDatacenter: true,
      isMobile: false,
      isAbuser: false,
      isBot: false,
      isRelay: false,
      isBogon: false,
      ipsumHits: 0,
      inBitwire: false,
    },
    signals: [],
    latencyMs: 30,
    ...overrides,
  };
}

describe('environment', () => {
  it('scores high consistency for aligned US browser and US IP', () => {
    const report = evaluateEnvironment(makeSnapshot(), {
      ipCountry: 'US',
      ipTimezone: 'America/Los_Angeles',
    });

    expect(report.status).toBe('ok');
    expect(report.consistencyScore).toBeGreaterThanOrEqual(95);
    expect(report.chineseTraceLevel).toBe('none');
    expect(report.suggestions).toHaveLength(0);
    const flagItem = report.items.find((i) => i.id === 'flag_emoji');
    expect(flagItem?.weight).toBeLessThanOrEqual(5);
    expect(flagItem?.status).toBe('normal');
  });

  it('does NOT scare normal Chinese users on US exit with severe alarms, 0/100 score, or English-first prescription', () => {
    const cnSnapshot = makeSnapshot({
      timezone: 'Asia/Shanghai',
      dateOffsetMinutes: -480,
      intlOffsetMinutes: -480,
      languages: ['zh-CN', 'zh', 'en'],
      intlLocale: 'zh-CN',
      simplifiedChineseFonts: ['PingFang SC', 'Hiragino Sans GB'],
      speechVoiceLangs: ['zh-CN', 'en-US'],
      currencySample: { cny: '¥100.00', usd: 'US$100.00' },
      osFamily: 'macos',
      browserFamily: 'chrome',
    });

    const report = evaluateEnvironment(cnSnapshot, {
      ipCountry: 'US',
      ipTimezone: 'America/Los_Angeles',
    });

    // 中文偏好与地理时差均降级为温和 notice，绝不打成 severe / critical，也不再打出荒谬的 0/100！
    expect(report.status).toBe('notice');
    expect(report.consistencyScore).toBeGreaterThanOrEqual(80);
    expect(report.items.find((i) => i.id === 'timezone')?.status).toBe('notice');
    expect(report.items.find((i) => i.id === 'language')?.status).toBe('notice');
    expect(report.items.find((i) => i.id === 'utc_offset')?.status).toBe('normal');
    // 没有真正泄露/设备矛盾时，优先核对建议应为 0 条（绝不劝中文用户把英文移到第一位）
    expect(report.suggestions).toHaveLength(0);
  });

  it('drops the domestic-STUN item when global STUN proves the main exit is used (expected split routing)', () => {
    const suggestions = buildPrioritySuggestions({
      ipReport: makeDatacenterReport(),
      browserFamily: 'chrome',
      webrtc: {
        status: 'notice',
        leakedIps: ['198.51.100.240'],
        globalStunIps: ['203.0.113.16'],
        chinaStunIps: ['198.51.100.240'],
        hasDomesticLeak: true,
        hasMdnsOnly: false,
        candidates: [],
        conclusion: '',
        evidence: '',
        latencyMs: 200,
      },
    });
    // 国外 STUN 看到的就是主出口，国内 STUN 的额外地址属于预期分流，不进优先核对
    expect(suggestions).toHaveLength(0);
  });

  it('produces 1 structured 3-part suggestion with real Chrome guide for domestic-STUN-only observation without global proof (and 0 for clean datacenter)', () => {
    // 干净机房本身不应产生浏览器整改命令
    expect(buildPrioritySuggestions({ ipReport: makeDatacenterReport() })).toHaveLength(0);

    // 国外 STUN 没拿到结果：缺少"国外站走主出口"的正证据，保留温和提示
    const suggestions = buildPrioritySuggestions({
      ipReport: makeDatacenterReport(),
      browserFamily: 'chrome',
      webrtc: {
        status: 'notice',
        leakedIps: ['198.51.100.240'],
        globalStunIps: [],
        chinaStunIps: ['198.51.100.240'],
        hasDomesticLeak: true,
        hasMdnsOnly: false,
        candidates: [
          {
            stunServer: 'stun:stun.chat.bilibili.com:3478',
            region: 'china',
            ips: ['198.51.100.240'],
            status: 'ok',
            latencyMs: 90,
          },
        ],
        conclusion: '国内 STUN（Bilibili 国内 STUN）观察到另一公网地址（198.51.100.240）',
        evidence: '若属于预期网络分流可保留现状。',
        latencyMs: 200,
      },
    });

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].id).toBe('fix-webrtc-domestic');
    expect(suggestions[0].severity).toBe('medium');
    expect(suggestions[0].observed).toContain('Bilibili 国内 STUN');
    expect(suggestions[0].whenToCare).toContain('保留现状');
    expect(suggestions[0].howToVerify).toContain('WebRTC Network Limiter');
    const fullText = JSON.stringify(suggestions);
    expect(fullText).not.toMatch(/Clash|Surge|Shadowrocket|规则配置|绕过|露馅|真实出口/);
  });

  it('keeps genuine internal clock contradiction (Date vs Intl) as severe / critical', () => {
    const spoofed = makeSnapshot({
      timezone: 'America/New_York',
      dateOffsetMinutes: -480,
      intlOffsetMinutes: 300,
    });

    const report = evaluateEnvironment(spoofed, {
      ipCountry: 'US',
      ipTimezone: 'America/New_York',
    });

    const offsetItem = report.items.find((i) => i.id === 'utc_offset');
    expect(offsetItem?.status).toBe('severe');
    expect(report.suggestions[0].id).toBe('fix-tz-self-conflict');
    expect(report.suggestions[0].severity).toBe('critical');
    expect(report.suggestions[0].observed).toBeTruthy();
    expect(report.suggestions[0].howToVerify).toBeTruthy();
  });

  it('builds clean headlines without grammar bug (；但 after negative clause), 露馅, or lookup boilerplate', () => {
    const dcReport = makeDatacenterReport();
    const lookupHeadline = buildOverallHeadline({ mode: 'lookup', ipReport: dcReport });
    expect(lookupHeadline).not.toContain('指定 IP 离线与在线核验完成');
    expect(lookupHeadline).not.toContain('露馅');

    const selfHeadline = buildOverallHeadline({
      mode: 'self',
      ipReport: dcReport,
      webrtc: {
        status: 'notice',
        leakedIps: ['198.51.100.240'],
        globalStunIps: ['203.0.113.16'],
        chinaStunIps: ['198.51.100.240'],
        hasDomesticLeak: true,
        hasMdnsOnly: false,
        candidates: [],
        conclusion: '',
        evidence: '',
        latencyMs: 100,
      },
    });
    expect(selfHeadline).not.toContain('；但');
    // 国外 STUN 已证明走主出口：预期分流不再写进总评
    expect(selfHeadline).not.toContain('本机另有发现');

    const unprovenHeadline = buildOverallHeadline({
      mode: 'self',
      ipReport: dcReport,
      webrtc: {
        status: 'notice',
        leakedIps: ['198.51.100.240'],
        globalStunIps: [],
        chinaStunIps: ['198.51.100.240'],
        hasDomesticLeak: true,
        hasMdnsOnly: false,
        candidates: [],
        conclusion: '',
        evidence: '',
        latencyMs: 100,
      },
    });
    // 缺少国外 STUN 证据时照旧提示
    expect(unprovenHeadline).toContain('同时本机另有发现');
    expect(unprovenHeadline).not.toContain('；但');
    expect(selfHeadline).not.toContain('真实出口');
    expect(selfHeadline).not.toContain('露馅');
  });

  it('populates timezoneAlignment and languageAlignment while preserving zero-punishment rules for Chinese users', () => {
    const usAligned = evaluateEnvironment(makeSnapshot(), {
      ipCountry: 'US',
      ipTimezone: 'America/Los_Angeles',
    });
    expect(usAligned.timezoneAlignment?.status).toBe('aligned');
    expect(usAligned.timezoneAlignment?.offsetDiffMinutes).toBe(0);
    expect(usAligned.timezoneAlignment?.isChinaMainlandTimezone).toBe(false);
    expect(usAligned.languageAlignment?.status).toBe('aligned');
    expect(usAligned.languageAlignment?.isChinesePrimary).toBe(false);

    const cnSnapshot = makeSnapshot({
      timezone: 'Asia/Shanghai',
      dateOffsetMinutes: -480,
      intlOffsetMinutes: -480,
      languages: ['zh-CN', 'en'],
      intlLocale: 'zh-CN',
    });
    const cnOnUs = evaluateEnvironment(cnSnapshot, {
      ipCountry: 'US',
      ipTimezone: 'America/Los_Angeles',
    });
    expect(cnOnUs.timezoneAlignment?.status).toBe('mismatch');
    expect(cnOnUs.timezoneAlignment?.isChinaMainlandTimezone).toBe(true);
    expect(cnOnUs.languageAlignment?.status).toBe('mismatch');
    expect(cnOnUs.languageAlignment?.isChinesePrimary).toBe(true);
    // 仍严格维持温和提示与零恐吓红线
    expect(cnOnUs.status).toBe('notice');
    expect(cnOnUs.consistencyScore).toBeGreaterThanOrEqual(80);
    expect(cnOnUs.suggestions).toHaveLength(0);

    // 直接传入 ipReport（新加坡多语地区 + 同偏移时区）：语言对齐，时区 offset-match
    const sgReport = makeDatacenterReport({
      geo: {
        primary: {
          source: 'dbip',
          countryCode: 'SG',
          countryName: '新加坡',
          timezone: 'Asia/Singapore',
        },
        sources: [],
        hasDiscrepancy: false,
      },
    });
    const cnOnSg = evaluateEnvironment(cnSnapshot, { ipReport: sgReport });
    expect(cnOnSg.timezoneAlignment?.status).toBe('offset-match');
    expect(cnOnSg.timezoneAlignment?.offsetDiffMinutes).toBe(0);
    expect(cnOnSg.languageAlignment?.status).toBe('aligned');
    expect(cnOnSg.languageAlignment?.exitCountry).toBe('SG');

    // 当多时区国家缺少显式 ipTimezone 时，同国其他时区（如纽约）不应被 LA 兜底误判为 mismatch
    const nyOnUsNoTz = evaluateEnvironment(
      makeSnapshot({
        timezone: 'America/New_York',
        dateOffsetMinutes: 300,
        intlOffsetMinutes: 300,
      }),
      { ipCountry: 'US', ipTimezone: null },
    );
    expect(nyOnUsNoTz.timezoneAlignment?.status).toBe('aligned');
  });

  it('builds 4 chineseBrowserSignals strictly distinguishing unavailable / not_matched / matched without mentioning Claude or altering scores', () => {
    // 1. unavailable（接口未读到）
    const unavailableSnap = makeSnapshot({
      fontProbeSupported: false,
      simplifiedChineseFonts: [],
      traditionalChineseFonts: [],
      speechVoicesSupported: false,
      speechVoiceLangs: [],
      currencySample: { cny: null, usd: null },
      flagEmoji: {
        supported: false,
        rendersAsFlagGlyph: null,
        note: '不可用',
      },
    });
    const unavailableSignals = buildChineseBrowserSignals(unavailableSnap);
    expect(unavailableSignals).toHaveLength(4);
    for (const sig of unavailableSignals) {
      expect(sig.state).toBe('unavailable');
      expect(sig.summary).toContain('接口未读到');
      expect(sig.summary).not.toBe('无');
    }

    // 2. not_matched（读到了但候选里未发现）
    const notMatchedSnap = makeSnapshot({
      fontProbeSupported: true,
      simplifiedChineseFonts: [],
      traditionalChineseFonts: [],
      speechVoicesSupported: true,
      speechVoiceLangs: ['en-US', 'en-GB'],
      currencySample: { cny: 'CN¥100.00', usd: '$100.00' },
      flagEmoji: {
        supported: true,
        rendersAsFlagGlyph: true,
        note: '可显示彩色国旗',
      },
    });
    const notMatchedSignals = buildChineseBrowserSignals(notMatchedSnap);
    expect(notMatchedSignals).toHaveLength(4);
    for (const sig of notMatchedSignals) {
      expect(sig.state).toBe('not_matched');
      expect(sig.summary).not.toContain('接口未读到');
      expect(sig.summary).not.toBe('无');
    }

    // 3. matched（读到了且发现）
    const matchedSnap = makeSnapshot({
      fontProbeSupported: true,
      simplifiedChineseFonts: ['PingFang SC', 'Hiragino Sans GB'],
      traditionalChineseFonts: ['PingFang TC'],
      speechVoicesSupported: true,
      speechVoiceLangs: ['zh-CN', 'en-US'],
      currencySample: { cny: '¥100.00', usd: 'US$100.00' },
      flagEmoji: {
        supported: true,
        rendersAsFlagGlyph: false,
        note: '字母呈现',
      },
    });
    const matchedSignals = buildChineseBrowserSignals(matchedSnap);
    expect(matchedSignals).toHaveLength(4);
    for (const sig of matchedSignals) {
      expect(sig.state).toBe('matched');
    }
    expect(matchedSignals.find((s) => s.id === 'chinese_fonts')?.summary).toContain('匹配 3 项');
    expect(matchedSignals.find((s) => s.id === 'speech_voices')?.summary).toContain('包含中文');
    expect(matchedSignals.find((s) => s.id === 'currency_format')?.summary).toContain('¥100.00');
    expect(matchedSignals.find((s) => s.id === 'currency_format')?.summary).toContain('US$100.00');
    expect(matchedSignals.find((s) => s.id === 'flag_emoji')?.summary).toContain('按字形宽度推测');

    // 统一检查：绝不出现 Claude、绝不写成系统事实、绝不给修改建议，且 evaluateEnvironment 附带该字段但不改变既有分数
    const allCopy = JSON.stringify([unavailableSignals, notMatchedSignals, matchedSignals]);
    expect(allCopy).not.toMatch(/claude/i);
    expect(allCopy).not.toMatch(/你的系统是中文|系统货币是人民币|卸载|改成英文|中国用户评分/);

    const envReport = evaluateEnvironment(matchedSnap, {
      ipCountry: 'US',
      ipTimezone: 'America/Los_Angeles',
    });
    expect(envReport.chineseBrowserSignals).toHaveLength(4);
    expect(envReport.consistencyScore).toBe(100);
  });
});
