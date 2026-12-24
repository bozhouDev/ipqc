import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DnsLeakReport, EgressReport, IpReport, ProbeResult, WebRtcReport } from '@/types/ipqc';
import {
  buildFingerprintDossier,
  classifyGpuProfile,
  cleanGpuRendererName,
  clearStorageTraces,
  collectLocalFingerprintSnapshot,
  computeDualClockComparison,
  estimateLocalEntropy,
  guessDeviceModel,
  inferPhysicalScreen,
  inspectIpv6Eui64Mac,
  inspectStorageTraces,
  sha256HexLocal,
  snapRefreshRate,
  type EntropyModelInput,
  type LocalFingerprintSnapshot,
} from '../fingerprint-profile';
import {
  getInitialLiveTelemetrySnapshot,
  subscribeLiveTelemetry,
  type LiveTelemetrySnapshot,
} from '../live-telemetry';

// 合规禁词红线（与全站 tool-reading.test.ts / locale-alignment.test.ts 保持一致）
const FORBIDDEN_PROMISE_RE = /保证不封|保活|能用/;
const FORBIDDEN_TONE_RE = /露馅|真实出口|绕过/;
const FORBIDDEN_CLIENT_RE =
  /\b(clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i;
const FORBIDDEN_VERSION_RE = /\bv1\.\d+\b|\bai-v\d+\b/i;
const FORBIDDEN_AD_RE = /\b(?:ad-free|no-ads|no ads)\b/i;

function assertCompliance(text: string) {
  expect(text).not.toMatch(FORBIDDEN_PROMISE_RE);
  expect(text).not.toMatch(FORBIDDEN_TONE_RE);
  expect(text).not.toMatch(FORBIDDEN_CLIENT_RE);
  expect(text).not.toMatch(FORBIDDEN_VERSION_RE);
  expect(text).not.toMatch(FORBIDDEN_AD_RE);
}

function makeMockLocalSnapshot(
  overrides: Partial<LocalFingerprintSnapshot> = {},
): LocalFingerprintSnapshot {
  const baseEntropyInput: EntropyModelInput = {
    osFamily: 'macos',
    browserFamily: 'chrome',
    isBrave: false,
    screen: { physicalWidth: 5120, physicalHeight: 2880, dpr: 2, isExtended: true },
    refreshRateHz: 120,
    gpu: { cleanName: 'Apple M4 Pro', isVirtualOrSoftware: false, usageTier: 'workstation' },
    hardwareConcurrency: 12,
    deviceMemory: 8,
    fonts: {
      supported: true,
      detected: ['PingFang SC', 'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Helvetica Neue'],
      developerFonts: ['JetBrains Mono', 'Fira Code', 'Cascadia Code'],
      designFonts: ['Helvetica Neue'],
    },
    timezone: 'Asia/Shanghai',
    languages: ['zh-CN', 'en-US'],
    canvasHash: 'deadbeef',
    canvasConsistent: true,
    audioConsistent: true,
    timerPrecisionMs: 0.1,
    colorGamut: 'p3',
    hdr: true,
    adblockDetected: true,
    extensionsCount: 1,
  };

  const base: LocalFingerprintSnapshot = {
    collectedAt: '2026-12-24T02:42:00.000Z',
    isBrowser: true,
    osFamily: 'macos',
    browserFamily: 'chrome',
    browserSignals: {
      geolocationPermission: 'prompt',
      webdriver: false,
      headlessHints: [],
      platformConsistency: 'consistent',
      platformMismatchDetail: null,
      osLabel: 'macOS',
      browserLabel: 'Chrome 143',
      cookieEnabled: true,
      hardwareConcurrency: 12,
      deviceMemory: 8,
      webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)',
      canvasHash: 'deadbeef',
      webglHash: 'cafebabe',
      canvasConsistent: true,
      audioConsistent: true,
      webgpuInfo: { supported: true, vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: false },
    },
    screen: {
      cssWidth: 1512,
      cssHeight: 982,
      availWidth: 1512,
      availHeight: 944,
      innerWidth: 1440,
      innerHeight: 860,
      dpr: 2,
      colorDepth: 30,
      physicalWidth: 3024,
      physicalHeight: 1964,
      panelLabel: 'Liquid Retina XDR 14"',
      isExtended: true,
      screenX: 0,
      screenY: 0,
      taskbarHeight: 38,
    },
    deviceModel: {
      category: 'laptop',
      label: 'MacBook Pro 14 · Apple M4 Pro',
      basis: '内置视网膜默认点阵与图形芯片匹配',
    },
    gpu: {
      rawRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)',
      cleanName: 'Apple M4 Pro',
      secondaryRenderer: null,
      secondaryCleanName: null,
      isVirtualOrSoftware: false,
      virtualReason: null,
      usageTier: 'workstation',
      usageLabel: '高配创作与多任务图形核心',
    },
    refreshRateHz: 120,
    refreshRateSource: 'raf',
    fonts: {
      supported: true,
      probedCount: 42,
      detected: ['PingFang SC', 'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Helvetica Neue'],
      cjkFonts: ['PingFang SC'],
      developerFonts: ['JetBrains Mono', 'Fira Code', 'Cascadia Code'],
      designFonts: ['Helvetica Neue'],
      officeFonts: [],
      fontHash: '12345678',
      clues: ['检出编程等宽字体（JetBrains Mono / Fira Code / Cascadia Code）'],
    },
    display: {
      colorScheme: 'dark',
      colorGamut: 'p3',
      hdr: true,
      reducedMotion: false,
      contrastPreference: 'no-preference',
      forcedColors: false,
      defaultFontSizePx: 16,
    },
    battery: {
      status: 'supported',
      charging: false,
      level: 64,
      summary: '电池供电（剩余 64%）',
    },
    locale: {
      timezone: 'Asia/Shanghai',
      intlLocale: 'zh-CN',
      languages: ['zh-CN', 'en-US'],
      dateOffsetMinutes: -480,
      intlOffsetMinutes: -480,
      clockInternalConsistent: true,
      hourCycle: '24h',
      weekStartDay: '周一',
      localPeriodLabel: '上午 10 时',
      localTimeShort: '10:42',
    },
    integrity: {
      jsEngine: 'V8',
      jsFeatureScore: 10,
      jsFeatureTotal: 10,
      cssFeatureScore: 8,
      cssFeatureTotal: 8,
      iframeTamperDetected: false,
      tamperNotes: [],
      timerPrecisionMs: 0.1,
    },
    adblockDetected: true,
    extensions: {
      detectedNames: ['React DevTools'],
      categories: ['devtools'],
    },
    input: {
      maxTouchPoints: 0,
      primaryPointer: 'fine',
      anyHover: true,
      scrollbarWidthPx: 0,
    },
    capabilities: {
      av1HwDecode: true,
      hevcHwDecode: true,
      cameras: 1,
      microphones: 2,
      speakers: 1,
      passkeyAvailable: true,
      storageQuotaGb: 120.5,
    },
    storageTraces: {
      activeToken: null,
      channels: [
        { id: 'localStorage', label: 'localStorage', supported: true, present: false, tokenPreview: null },
        { id: 'indexedDB', label: 'IndexedDB', supported: true, present: false, tokenPreview: null },
        { id: 'cacheStorage', label: 'CacheStorage', supported: true, present: false, tokenPreview: null },
        { id: 'windowName', label: 'window.name', supported: true, present: false, tokenPreview: null },
      ],
      presentCount: 0,
      supportedCount: 4,
      recoveredFromPartialClear: false,
      summary: '4 处本地存储通道均无留痕（可用 4 处），可点击自测演示多通道持久标记。',
    },
    fpid: 'FP-8A3F-C12B',
    hwid: 'HW-4E10-9B2D',
    entropy: estimateLocalEntropy(baseEntropyInput),
  };

  return { ...base, ...overrides };
}

function makeMockIpReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '203.0.113.42',
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-24T02:42:00.000Z',
    cacheStatus: 'miss',
    dataFreshness: {
      offlineBuiltAt: '2026-12-24T00:00:00.000Z',
      onlineFetchedAt: '2026-12-24T02:42:00.000Z',
      onlineSource: 'test',
      degraded: false,
    },
    score: {
      value: 74,
      grade: 'moderate',
      label: '中性',
      verdict: '中性',
      insufficientEvidence: false,
      evidenceCount: 8,
      baseScore: 100,
      appliedCap: null,
      breakdown: [],
    },
    ipType: 'datacenter',
    ipTypeLabel: '数据中心/机房',
    ipTypeSource: 'test',
    asn: { asn: 13335, org: 'Example Cloud Inc.', source: 'test' },
    geo: {
      primary: {
        source: 'db-ip',
        countryCode: 'US',
        countryName: '美国',
        city: '洛杉矶',
        timezone: 'America/Los_Angeles',
      },
      sources: [
        { source: 'db-ip', countryCode: 'US', countryName: '美国', city: '洛杉矶', timezone: 'America/Los_Angeles' },
        { source: 'maxmind', countryCode: 'US', countryName: '美国', city: '洛杉矶', timezone: 'America/Los_Angeles' },
      ],
      sourceCount: 2,
      citySourceCount: 2,
      discrepancyLevel: 'none',
      hasDiscrepancy: false,
    },
    nativeCheck: {
      status: 'native',
      label: '疑似原生',
      registeredCountry: 'US',
      locatedCountry: 'US',
      note: '登记国与定位国一致',
      source: 'rir',
    },
    neighbor: {
      cidr24: '203.0.113.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ratio: 0,
      level: 'clean',
      summary: '同 /24 网段 203.0.113.0/24 未见异常邻居',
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
      blacklistHitCount: 0,
    },
    signals: [],
    latencyMs: 32,
    ...overrides,
  };
}

describe('SSR 安全降级', () => {
  it('Node 环境下 collectLocalFingerprintSnapshot 与 buildFingerprintDossier(null) 均不抛错且无假数据', async () => {
    const snap = await collectLocalFingerprintSnapshot({ now: new Date('2026-12-24T02:42:00Z') });
    expect(snap.isBrowser).toBe(false);
    expect(snap.osFamily).toBe('unknown');
    expect(snap.fpid).toBe('FP-0000-0000');
    expect(snap.battery.summary).toContain('隐私加分');

    const storage = await inspectStorageTraces({ seedIfMissing: true });
    expect(storage.supportedCount).toBe(0);
    const cleared = await clearStorageTraces();
    expect(cleared.presentCount).toBe(0);

    const dossier = buildFingerprintDossier(null, { networkLoading: true });
    expect(dossier.ready).toBe(false);
    expect(dossier.verdictCode).toBe('loading');
    expect(dossier.totalSlots).toBe(12);
    expect(dossier.facts).toHaveLength(6);
    expect(dossier.facts[0].value).toBe('—');
    expect(dossier.facts[5].value).toBe('核验中…');
    expect(dossier.narrative).toHaveLength(3);
    expect(dossier.missingCount).toBe(3);

    const initialLive = getInitialLiveTelemetrySnapshot();
    expect(initialLive.viewportLabel).toBe('—');
    const unsub = subscribeLiveTelemetry(() => {});
    expect(() => unsub()).not.toThrow();
  });
});

describe('双时区同一 UTC 时刻精确对照（含跨天 / 同日 / 同区 / DST / 半小时区）', () => {
  it('冬令时跨日领先（洛杉矶 UTC−08 vs 上海 UTC+08）精确输出「我的浏览器先到了明天。」', () => {
    const res = computeDualClockComparison({
      browserTimeZone: 'Asia/Shanghai',
      exitTimeZone: 'America/Los_Angeles',
      exitPlaceLabel: '洛杉矶',
      now: new Date('2026-12-24T02:42:00Z'),
    });

    expect(res.status).toBe('cross-day-ahead');
    expect(res.dayDelta).toBe(1);
    expect(res.diffMinutes).toBe(960);
    expect(res.bridgeLabel).toBe('+16 h');
    expect(res.exitClock?.dateLabel).toBe('12 月 23 日');
    expect(res.exitClock?.timeLabel).toBe('18:42');
    expect(res.exitClock?.utcOffsetLabel).toBe('UTC−08');
    expect(res.browserClock?.dateLabel).toBe('12 月 24 日');
    expect(res.browserClock?.timeLabel).toBe('10:42');
    expect(res.browserClock?.utcOffsetLabel).toBe('UTC+08');
    expect(res.shareFirstPersonLine).toBe('我的浏览器先到了明天。');
    expect(res.needsAttention).toBe(true);
  });

  it('夏令时自动感知（洛杉矶 PDT UTC−07 vs 上海 UTC+08 = +15 h）', () => {
    const res = computeDualClockComparison({
      browserTimeZone: 'Asia/Shanghai',
      exitTimeZone: 'America/Los_Angeles',
      exitPlaceLabel: '洛杉矶',
      now: new Date('2026-07-15T02:42:00Z'),
    });

    expect(res.status).toBe('cross-day-ahead');
    expect(res.diffMinutes).toBe(900);
    expect(res.bridgeLabel).toBe('+15 h');
    expect(res.exitClock?.utcOffsetLabel).toBe('UTC−07');
    expect(res.exitClock?.timeLabel).toBe('19:42');
  });

  it('浏览器落后跨日（上海出口 vs 洛杉矶浏览器）绝不误用「先到了明天」', () => {
    const res = computeDualClockComparison({
      browserTimeZone: 'America/Los_Angeles',
      exitTimeZone: 'Asia/Shanghai',
      exitPlaceLabel: '上海',
      now: new Date('2026-12-24T02:42:00Z'),
    });

    expect(res.status).toBe('cross-day-behind');
    expect(res.dayDelta).toBe(-1);
    expect(res.bridgeLabel).toBe('−16 h');
    expect(res.shareFirstPersonLine).toBe('我的两只钟，走着不同的时间。');
  });

  it('同日异时（东京 UTC+09 vs 上海 UTC+08）输出「我的两只钟，走着不同的时间。」且 1 小时容差内不告警', () => {
    const res = computeDualClockComparison({
      browserTimeZone: 'Asia/Shanghai',
      exitTimeZone: 'Asia/Tokyo',
      exitPlaceLabel: '东京',
      now: new Date('2026-12-24T12:00:00Z'),
    });

    expect(res.status).toBe('same-day-diff');
    expect(res.dayDelta).toBe(0);
    expect(res.diffMinutes).toBe(-60);
    expect(res.bridgeLabel).toBe('−1 h');
    expect(res.shareFirstPersonLine).toBe('我的两只钟，走着不同的时间。');
    expect(res.needsAttention).toBe(false);
  });

  it('同一时区输出「两只钟走在同一刻。」且无时差', () => {
    const res = computeDualClockComparison({
      browserTimeZone: 'Asia/Shanghai',
      exitTimeZone: 'Asia/Shanghai',
      exitPlaceLabel: '上海',
      now: new Date('2026-12-24T12:00:00Z'),
    });

    expect(res.status).toBe('same-zone');
    expect(res.diffMinutes).toBe(0);
    expect(res.bridgeLabel).toBe('0 h');
    expect(res.shareFirstPersonLine).toBe('两只钟走在同一刻。');
    expect(res.needsAttention).toBe(false);
  });

  it('半小时时区（加尔各答 UTC+05:30 vs 上海 UTC+08:00）输出 +2.5 h', () => {
    const res = computeDualClockComparison({
      browserTimeZone: 'Asia/Shanghai',
      exitTimeZone: 'Asia/Kolkata',
      now: new Date('2026-12-24T12:00:00Z'),
    });

    expect(res.diffMinutes).toBe(150);
    expect(res.bridgeLabel).toBe('+2.5 h');
  });

  it('网络未就绪态诚实返回 pending 与「核验中…」', () => {
    const res = computeDualClockComparison({
      browserTimeZone: 'Asia/Shanghai',
      exitTimeZone: null,
      networkLoading: true,
      now: new Date('2026-12-24T02:42:00Z'),
    });

    expect(res.status).toBe('pending');
    expect(res.bridgeLabel).toBe('核验中…');
    expect(res.exitClock).toBeNull();
    expect(res.browserClock).not.toBeNull();
  });
});

describe('本地硬件、屏幕、GPU、刷新率、IPv6 EUI-64 与 SHA-256 探针', () => {
  it('物理屏幕去缩放还原常见 4K / 5K / 6K / Liquid Retina 面板', () => {
    expect(inferPhysicalScreen(1512, 982, 2)).toEqual({
      physicalWidth: 3024,
      physicalHeight: 1964,
      panelLabel: 'Liquid Retina XDR 14"',
    });
    expect(inferPhysicalScreen(2560, 1440, 2)).toEqual({
      physicalWidth: 5120,
      physicalHeight: 2880,
      panelLabel: '5K 视网膜屏',
    });
    expect(inferPhysicalScreen(2560, 1440, 1.5)).toEqual({
      physicalWidth: 3840,
      physicalHeight: 2160,
      panelLabel: '4K UHD',
    });
  });

  it('GPU 友好名清洗与用途/虚拟机判断准确', () => {
    expect(
      cleanGpuRendererName('ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)'),
    ).toBe('Apple M4 Pro');
    expect(
      cleanGpuRendererName('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)'),
    ).toBe('NVIDIA GeForce RTX 4070');

    const macWorkstation = classifyGpuProfile({
      rawRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)',
      osFamily: 'macos',
      refreshRateHz: 120,
    });
    expect(macWorkstation.usageTier).toBe('workstation');
    expect(macWorkstation.isVirtualOrSoftware).toBe(false);

    const pcGaming = classifyGpuProfile({
      rawRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)',
      osFamily: 'windows',
      refreshRateHz: 144,
    });
    expect(pcGaming.usageTier).toBe('gaming');

    const vm = classifyGpuProfile({
      rawRenderer: 'Google SwiftShader',
      osFamily: 'linux',
      refreshRateHz: 60,
    });
    expect(vm.isVirtualOrSoftware).toBe(true);
    expect(vm.usageTier).toBe('virtual');
  });

  it('机型粗推覆盖 MacBook Pro / iPhone / Windows 笔记本', () => {
    expect(
      guessDeviceModel({
        osFamily: 'macos',
        cssWidth: 1512,
        cssHeight: 982,
        dpr: 2,
        gpuCleanName: 'Apple M4 Pro',
        maxTouchPoints: 0,
        battery: { status: 'blocked', charging: null, level: null, summary: '浏览器已屏蔽 · 隐私加分' },
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      }).label,
    ).toBe('MacBook Pro 14 · Apple M4 Pro');

    expect(
      guessDeviceModel({
        osFamily: 'ios',
        cssWidth: 402,
        cssHeight: 874,
        dpr: 3,
        gpuCleanName: 'Apple GPU',
        maxTouchPoints: 5,
        battery: { status: 'blocked', charging: null, level: null, summary: '浏览器已屏蔽 · 隐私加分' },
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      }).category,
    ).toBe('mobile');

    expect(
      guessDeviceModel({
        osFamily: 'windows',
        cssWidth: 1920,
        cssHeight: 1080,
        dpr: 1.25,
        gpuCleanName: 'Intel Iris Xe Graphics',
        maxTouchPoints: 0,
        battery: { status: 'supported', charging: false, level: 72, summary: '电池供电（剩余 72%）' },
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      }).category,
    ).toBe('laptop');
  });

  it('rAF 刷新率吸附标准档位并过滤异常值', () => {
    expect(snapRefreshRate(16.66)).toBe(60);
    expect(snapRefreshRate(11.1)).toBe(90);
    expect(snapRefreshRate(8.33)).toBe(120);
    expect(snapRefreshRate(6.94)).toBe(144);
    expect(snapRefreshRate(4.16)).toBe(240);
    expect(snapRefreshRate(0)).toBeNull();
    expect(snapRefreshRate(Number.NaN)).toBeNull();
  });

  it('IPv6 EUI-64 网卡位检查精确区分 EUI-64 与隐私临时地址且仅输出脱敏 OUI', () => {
    const eui = inspectIpv6Eui64Mac('2408:8207:1234:5678:0211:22ff:fe33:4455');
    expect(eui.checked).toBe(true);
    expect(eui.hasEui64Mac).toBe(true);
    expect(eui.addressKind).toBe('eui64');
    expect(eui.maskedMacPreview).toBe('00:11:22:**:**:**');
    expect(eui.summary).not.toContain('33:44:55');

    const priv = inspectIpv6Eui64Mac('2408:8207:1234:5678:a1b2:c3d4:e5f6:7890');
    expect(priv.checked).toBe(true);
    expect(priv.hasEui64Mac).toBe(false);
    expect(priv.addressKind).toBe('temporary_or_random');

    const v4 = inspectIpv6Eui64Mac('203.0.113.1');
    expect(v4.checked).toBe(false);
    expect(v4.isIpv6).toBe(false);
  });

  it('纯本地 SHA-256 输出匹配标准向量', async () => {
    const digest = await sha256HexLocal('abc');
    expect(digest).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('纯本地静态先验信息熵模型与防指纹盾牌降权', () => {
  const baseUnprotected: EntropyModelInput = {
    osFamily: 'macos',
    browserFamily: 'chrome',
    isBrave: false,
    screen: { physicalWidth: 5120, physicalHeight: 2880, dpr: 2, isExtended: true },
    refreshRateHz: 120,
    gpu: { cleanName: 'Apple M4 Pro', isVirtualOrSoftware: false, usageTier: 'workstation' },
    hardwareConcurrency: 12,
    deviceMemory: 8,
    fonts: {
      supported: true,
      detected: ['PingFang SC', 'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Myriad Pro'],
      developerFonts: ['JetBrains Mono', 'Fira Code', 'Cascadia Code'],
      designFonts: ['Myriad Pro'],
    },
    timezone: 'Asia/Shanghai',
    languages: ['zh-CN', 'en-US'],
    canvasHash: 'a1b2c3d4',
    canvasConsistent: true,
    audioConsistent: true,
    timerPrecisionMs: 0.1,
    colorGamut: 'p3',
    hdr: true,
    adblockDetected: true,
    extensionsCount: 2,
  };

  it('常规 Chrome 高配环境产出合理高熵与 Top 3 贡献项', () => {
    const est = estimateLocalEntropy(baseUnprotected);
    expect(est.isProtected).toBe(false);
    expect(est.protectionKind).toBe('none');
    expect(est.entropyBits).toBeGreaterThanOrEqual(15);
    expect(est.entropyBits).toBeLessThanOrEqual(22);
    expect(est.topContributors).toHaveLength(3);
    const renderBucket = est.breakdown.find((b) => b.id === 'render');
    expect(renderBucket?.bits).toBeGreaterThan(0);
  });

  it('Brave 随机化防护给予渲染项 0 bits 降权并标记正面盾牌', () => {
    const braveEst = estimateLocalEntropy({
      ...baseUnprotected,
      isBrave: true,
      canvasConsistent: false,
      audioConsistent: false,
    });
    const chromeEst = estimateLocalEntropy(baseUnprotected);

    expect(braveEst.isProtected).toBe(true);
    expect(braveEst.protectionKind).toBe('brave');
    expect(braveEst.level).toBe('protected');
    const renderBucket = braveEst.breakdown.find((b) => b.id === 'render');
    expect(renderBucket?.bits).toBe(0);
    expect(renderBucket?.protectedZero).toBe(true);
    expect(braveEst.entropyBits).toBeLessThan(chromeEst.entropyBits);
  });

  it('Firefox RFP 粗化计时器给予渲染/屏幕/显卡/时区 0 bits 降权', () => {
    const rfpEst = estimateLocalEntropy({
      ...baseUnprotected,
      browserFamily: 'firefox',
      timezone: 'UTC',
      timerPrecisionMs: 16.7,
      canvasConsistent: false,
    });

    expect(rfpEst.isProtected).toBe(true);
    expect(rfpEst.protectionKind).toBe('firefox-rfp');
    for (const id of ['render', 'screen', 'gpu', 'fonts', 'locale']) {
      const bucket = rfpEst.breakdown.find((b) => b.id === id);
      expect(bucket?.bits).toBe(0);
      expect(bucket?.protectedZero).toBe(true);
    }
  });

  it('Safari 高级防指纹参数收敛给予 GPU 与渲染 0 bits 降权', () => {
    const safariEst = estimateLocalEntropy({
      ...baseUnprotected,
      browserFamily: 'safari',
      gpu: { cleanName: 'Apple GPU', isVirtualOrSoftware: false, usageTier: 'integrated' },
    });

    expect(safariEst.isProtected).toBe(true);
    expect(safariEst.protectionKind).toBe('safari-advanced');
    expect(safariEst.breakdown.find((b) => b.id === 'render')?.bits).toBe(0);
    expect(safariEst.breakdown.find((b) => b.id === 'gpu')?.bits).toBe(0);
  });
});

describe('画像档案、生活化三幕大白话侧写、证据溯源完整性与合规护栏', () => {
  it('双时区开发 Mac 完整档案：三幕生活化侧写、10/12 刻度、所有 proofId 有效、MRZ 与文本零敏感泄露', () => {
    const local = makeMockLocalSnapshot();
    const ipReport = makeMockIpReport();
    const webrtc: ProbeResult<WebRtcReport> = {
      id: 'webrtc',
      name: 'WebRTC',
      status: 'ok',
      conclusion: '未发现 WebRTC 泄露',
      evidence: 'STUN 返回地址与出口 203.0.113.42 一致',
      source: 'WebRTC STUN',
      latencyMs: 120,
      updatedAt: '2026-12-24T02:42:00.000Z',
    };
    const dns: ProbeResult<DnsLeakReport> = {
      id: 'dns',
      name: 'DNS',
      status: 'ok',
      conclusion: 'DNS 解析与出口一致',
      evidence: '使用 Cloudflare 公共解析器 1.1.1.1',
      source: 'IPQC 权威 DNS',
      latencyMs: 90,
      updatedAt: '2026-12-24T02:42:00.000Z',
      data: {
        status: 'ok',
        beta: false,
        resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare', source: 'observer' }],
        hasLeak: false,
        conclusion: 'DNS 解析与出口一致',
        evidence: '使用 Cloudflare 公共解析器',
        source: 'IPQC 权威 DNS',
        latencyMs: 90,
      },
    };

    const dossier = buildFingerprintDossier(local, {
      ipReport,
      webrtc,
      dns,
      now: new Date('2026-12-24T02:42:00Z'),
    });

    expect(dossier.ready).toBe(true);
    expect(dossier.verdictCode).toBe('dual_clock');
    expect(dossier.verdictLabel).toBe('双时区访客');
    expect(dossier.readableCount).toBe(10);
    expect(dossier.totalSlots).toBe(12);
    expect(dossier.missingCount).toBe(3);
    expect(dossier.facts).toHaveLength(6);
    expect(dossier.facts[5].id).toBe('ip_purity');
    expect(dossier.facts[5].value).toContain('74 分');

    // 验证 3 幕生活化大白话侧写包含高爽点内容
    expect(dossier.narrative).toHaveLength(3);
    const fullNarrativeText = dossier.narrative
      .map((p) => p.segments.map((s) => s.text).join(''))
      .join('\n');
    expect(fullNarrativeText).toContain('MacBook Pro 14 · Apple M4 Pro');
    expect(fullNarrativeText).toContain('不止一块显示器');
    expect(fullNarrativeText).toContain('电池供电（剩余 64%）');
    expect(fullNarrativeText).toContain('会写代码');
    expect(fullNarrativeText).toContain('广告拦截');
    expect(fullNarrativeText).toContain('洛杉矶');
    expect(fullNarrativeText).toContain('74 / 100');

    // 验证所有引用的 proofId 都能在 evidence 里找到（词即索引 0 断链）
    const evidenceIds = new Set(dossier.evidence.map((e) => e.id));
    for (const seg of [...dossier.storySegments, ...dossier.alertSegments]) {
      if (seg.proofId) expect(evidenceIds.has(seg.proofId)).toBe(true);
    }
    for (const para of dossier.narrative) {
      for (const seg of para.segments) {
        if (seg.proofId) expect(evidenceIds.has(seg.proofId)).toBe(true);
      }
    }
    for (const tag of dossier.personaTags) {
      expect(evidenceIds.has(tag.proofId)).toBe(true);
    }
    for (const fact of dossier.facts) {
      expect(evidenceIds.has(fact.proofId)).toBe(true);
    }
    for (const ctrl of dossier.controllability) {
      expect(evidenceIds.has(ctrl.proofId)).toBe(true);
    }

    // 中文语言不恐吓
    const langEv = dossier.evidence.find((e) => e.id === 'lang');
    expect(langEv?.needsAttention).toBe(false);
    expect(langEv?.state).not.toBe('bad');

    // 白名单 MRZ 绝不含 IP、城市、机型、显卡、哈希
    expect(dossier.mrzLine).not.toContain('203.0.113');
    expect(dossier.mrzLine).not.toContain('洛杉矶');
    expect(dossier.mrzLine).not.toContain('M4');
    expect(dossier.mrzLine).not.toContain('8A3F');
    expect(dossier.mrzLine).not.toContain('4E10');

    // 全输出零明文主 IP（均已脱敏为 203.0.113.***）且零合规禁词
    const serialized = JSON.stringify({
      verdictLabel: dossier.verdictLabel,
      headlinePortrait: dossier.headlinePortrait,
      storySegments: dossier.storySegments,
      narrative: dossier.narrative,
      personaTags: dossier.personaTags,
      controllability: dossier.controllability,
      honestyFootnote: dossier.honestyFootnote,
      facts: dossier.facts,
      evidence: dossier.evidence,
      mrzLine: dossier.mrzLine,
    });
    expect(serialized).not.toContain('203.0.113.42');
    assertCompliance(serialized);
  });

  it('确证 WebRTC 跨界泄露优先取代时差成为首要发现，并进入「建议优先核对」', () => {
    const local = makeMockLocalSnapshot();
    const ipReport = makeMockIpReport();
    const webrtcCritical: ProbeResult<WebRtcReport> = {
      id: 'webrtc',
      name: 'WebRTC',
      status: 'critical',
      conclusion: '国外 STUN 返回额外公网 IP 198.51.100.77',
      evidence: '与主出口 203.0.113.42 不同',
      source: 'WebRTC STUN',
      latencyMs: 110,
      updatedAt: '2026-12-24T02:42:00.000Z',
    };

    const dossier = buildFingerprintDossier(local, {
      ipReport,
      webrtc: webrtcCritical,
      now: new Date('2026-12-24T02:42:00Z'),
    });

    expect(dossier.verdictCode).toBe('cross_border_leak');
    expect(dossier.verdictLabel).toBe('跨界通道访客');
    expect(dossier.facts[5].tone).toBe('bad');
    expect(dossier.controllability.some((c) => c.tier === 'verify' && c.proofId === 'webrtc')).toBe(
      true,
    );

    const serialized = JSON.stringify(dossier.evidence) + JSON.stringify(dossier.controllability);
    expect(serialized).not.toContain('198.51.100.77');
    expect(serialized).not.toContain('203.0.113.42');
    assertCompliance(serialized);
  });

  it('多地理库跨国冲突时自动降级，不展示冲突城市名', () => {
    const local = makeMockLocalSnapshot();
    const conflictIp = makeMockIpReport({
      geo: {
        primary: {
          source: 'db-ip',
          countryCode: 'US',
          countryName: '美国',
          city: '洛杉矶',
          timezone: 'America/Los_Angeles',
        },
        sources: [
          { source: 'db-ip', countryCode: 'US', countryName: '美国', city: '洛杉矶' },
          { source: 'maxmind', countryCode: 'SG', countryName: '新加坡', city: '新加坡' },
        ],
        sourceCount: 2,
        discrepancyLevel: 'country',
        hasDiscrepancy: true,
      },
    });

    const dossier = buildFingerprintDossier(local, {
      ipReport: conflictIp,
      now: new Date('2026-12-24T02:42:00Z'),
    });

    expect(dossier.meta.exitCitySafe).toBeNull();
    const storyText = dossier.storySegments.map((s) => s.text).join('');
    expect(storyText).not.toContain('洛杉矶');
    expect(storyText).toContain('美国');
  });

  it('同区无异常时输出零差值访客，且 Brave 防护环境下输出隐私护盾访客', () => {
    const shanghaiIp = makeMockIpReport({
      geo: {
        primary: {
          source: 'db-ip',
          countryCode: 'CN',
          countryName: '中国大陆',
          city: '上海',
          timezone: 'Asia/Shanghai',
        },
        sources: [],
        discrepancyLevel: 'none',
        hasDiscrepancy: false,
      },
    });

    const plainDesktop = makeMockLocalSnapshot({
      refreshRateHz: 60,
      screen: {
        cssWidth: 1920,
        cssHeight: 1080,
        availWidth: 1920,
        availHeight: 1040,
        innerWidth: 1440,
        innerHeight: 900,
        dpr: 1,
        colorDepth: 24,
        physicalWidth: 1920,
        physicalHeight: 1080,
        panelLabel: 'FHD 1080p',
        isExtended: false,
        screenX: 0,
        screenY: 0,
        taskbarHeight: 40,
      },
      fonts: {
        supported: true,
        probedCount: 42,
        detected: ['PingFang SC'],
        cjkFonts: ['PingFang SC'],
        developerFonts: [],
        designFonts: [],
        officeFonts: [],
        fontHash: '11111111',
        clues: [],
      },
      extensions: { detectedNames: [], categories: [] },
    });

    const zeroDossier = buildFingerprintDossier(plainDesktop, {
      ipReport: shanghaiIp,
      now: new Date('2026-12-24T02:42:00Z'),
    });
    expect(zeroDossier.verdictCode).toBe('zero_delta');
    expect(zeroDossier.verdictLabel).toBe('零差值访客');

    const braveEntropy = estimateLocalEntropy({
      osFamily: 'macos',
      browserFamily: 'chrome',
      isBrave: true,
      screen: plainDesktop.screen,
      refreshRateHz: 60,
      gpu: plainDesktop.gpu,
      hardwareConcurrency: 8,
      deviceMemory: 8,
      fonts: plainDesktop.fonts,
      timezone: 'Asia/Shanghai',
      languages: ['zh-CN'],
      canvasHash: 'abc',
      canvasConsistent: false,
      audioConsistent: false,
      timerPrecisionMs: 0.1,
      colorGamut: 'srgb',
      hdr: false,
      adblockDetected: true,
      extensionsCount: 0,
    });
    const braveDossier = buildFingerprintDossier(
      { ...plainDesktop, entropy: braveEntropy },
      { ipReport: shanghaiIp, now: new Date('2026-12-24T02:42:00Z') },
    );
    expect(braveDossier.verdictCode).toBe('privacy_shield');
    expect(braveDossier.verdictLabel).toBe('隐私护盾访客');
  });

  it('egress 中包含 EUI-64 IPv6 时在证据与核对清单中标注留意', () => {
    const local = makeMockLocalSnapshot();
    const egress: ProbeResult<EgressReport> = {
      id: 'egress',
      name: 'Egress',
      status: 'ok',
      conclusion: '双栈已检测',
      evidence: 'IPv4/IPv6',
      source: 'egress',
      latencyMs: 80,
      updatedAt: '2026-12-24T02:42:00.000Z',
      data: {
        ipv4: '203.0.113.42',
        ipv6: '2408:8207:1234:5678:0211:22ff:fe33:4455',
        hasIpv6: true,
        chinaIp: null,
        endpoints: [],
        splitRoutingDetected: false,
        uniqueIps: ['203.0.113.42'],
        summary: '已测站点出口一致',
      },
    };
    const dossier = buildFingerprintDossier(local, {
      ipReport: makeMockIpReport(),
      egress,
      now: new Date('2026-12-24T02:42:00Z'),
    });
    expect(dossier.ipv6Eui64.hasEui64Mac).toBe(true);
    expect(dossier.evidence.find((e) => e.id === 'egress_v6')?.needsAttention).toBe(true);
    expect(dossier.controllability.some((c) => c.id === 'ctrl-eui64')).toBe(true);
  });
});

describe('live-telemetry 实时活体监听与监听器清理', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalNavigator = globalThis.navigator;

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true, writable: true });
  });

  it('响应 resize、系统深浅色、电池事件与切屏返回，并在卸载后彻底解绑', async () => {
    const winListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    const mqListeners = new Set<() => void>();
    const batListeners = new Map<string, Set<() => void>>();

    let isDark = false;
    let visState: 'visible' | 'hidden' = 'visible';

    const mockBattery = {
      charging: true,
      level: 0.8,
      addEventListener: (ev: string, fn: () => void) => {
        if (!batListeners.has(ev)) batListeners.set(ev, new Set());
        batListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        batListeners.get(ev)?.delete(fn);
      },
    };

    const mockWindow = {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener: (ev: string, fn: () => void) => {
        if (!winListeners.has(ev)) winListeners.set(ev, new Set());
        winListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        winListeners.get(ev)?.delete(fn);
      },
      matchMedia: () => ({
        get matches() {
          return isDark;
        },
        addEventListener: (_: string, fn: () => void) => mqListeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => mqListeners.delete(fn),
      }),
    };

    const mockDocument = {
      get visibilityState() {
        return visState;
      },
      addEventListener: (ev: string, fn: () => void) => {
        if (!docListeners.has(ev)) docListeners.set(ev, new Set());
        docListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        docListeners.get(ev)?.delete(fn);
      },
    };

    Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: mockDocument, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'navigator', {
      value: { getBattery: vi.fn().mockResolvedValue(mockBattery) },
      configurable: true,
      writable: true,
    });

    const snapshots: LiveTelemetrySnapshot[] = [];
    const unsubscribe = subscribeLiveTelemetry((s) => snapshots.push(s));

    // 等待 getBattery Promise 初始读取完成
    await Promise.resolve();
    await Promise.resolve();

    expect(snapshots[snapshots.length - 1].batteryLevel).toBe(80);
    expect(snapshots[snapshots.length - 1].batteryLabel).toBe('充电中 · 80%');

    // 1. 触发窗口变化
    mockWindow.innerWidth = 1280;
    mockWindow.innerHeight = 840;
    winListeners.get('resize')?.forEach((fn) => fn());
    expect(snapshots[snapshots.length - 1].lastChangedField).toBe('viewport');
    expect(snapshots[snapshots.length - 1].lastEventNote).toBe('刚刚将窗口调整为 1280 × 840');

    // 2. 触发系统外观变化
    isDark = true;
    mqListeners.forEach((fn) => fn());
    expect(snapshots[snapshots.length - 1].lastChangedField).toBe('scheme');
    expect(snapshots[snapshots.length - 1].lastEventNote).toBe('检测到系统外观切换为深色');

    // 3. 触发电源变化
    mockBattery.charging = false;
    mockBattery.level = 0.64;
    batListeners.get('chargingchange')?.forEach((fn) => fn());
    expect(snapshots[snapshots.length - 1].lastChangedField).toBe('battery');
    expect(snapshots[snapshots.length - 1].batteryLabel).toBe('电池供电 · 64%');

    // 4. 触发切出再返回
    visState = 'hidden';
    docListeners.get('visibilitychange')?.forEach((fn) => fn());
    visState = 'visible';
    docListeners.get('visibilitychange')?.forEach((fn) => fn());
    expect(snapshots[snapshots.length - 1].lastChangedField).toBe('visibility');
    expect(snapshots[snapshots.length - 1].tabSwitchCount).toBe(1);
    expect(snapshots[snapshots.length - 1].lastEventNote).toContain('刚刚切回此标签页');

    // 卸载清理后不再收到事件
    const countBeforeUnsub = snapshots.length;
    unsubscribe();
    expect(winListeners.get('resize')?.size ?? 0).toBe(0);
    expect(mqListeners.size).toBe(0);
    expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(batListeners.get('chargingchange')?.size ?? 0).toBe(0);

    mockWindow.innerWidth = 900;
    winListeners.get('resize')?.forEach((fn) => fn());
    expect(snapshots.length).toBe(countBeforeUnsub);
  });

  it('浏览器不支持 getBattery 时清晰返回「已屏蔽 · 隐私加分」', () => {
    Object.defineProperty(globalThis, 'window', {
      value: {
        innerWidth: 1024,
        innerHeight: 768,
        addEventListener: () => {},
        removeEventListener: () => {},
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'document', {
      value: { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });

    const snap = getInitialLiveTelemetrySnapshot();
    expect(snap.batteryStatus).toBe('blocked');
    expect(snap.batteryLabel).toBe('已屏蔽 · 隐私加分');
  });
});
