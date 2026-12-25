import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AddressTool,
  FraudScoreView,
  Native,
  RelatedAddressNav,
  Reputation,
  Residential,
  resolveRelatedAddressLink,
} from '@/components/tools/AddressTool';
import {
  classifyListedDnsblZone,
  resolveExemptNoticeKind,
  summarizeLists,
} from '@/lib/tools/address';
import { parseIp } from '@/lib/datasets/ip-utils';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import { evaluateIpReport } from '@/lib/scoring/engine';
import {
  buildEnMarkdownReport,
  buildEnPurityView,
  formatDnsblMeaningEn,
} from '@/lib/en/purity-en-view';
import {
  formatEnScanError,
  formatEnTargetResolveError,
} from '@/components/en/EnPurityWorkbench';
import {
  buildEnClaudeCodePrompt,
  buildEnTerminalDeepCommands,
} from '@/lib/en/claude-checkup-en';
import { buildEnClaudeViewModel } from '@/lib/en/claude-en-view';
import { RejectedLookupNotice } from '@/components/en/EnClaudeWorkbench';
import { resolveIpsteadyScenarioCopy } from '@/lib/promo/ipsteady-scenarios';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import { buildEnglishEvidenceList, getLiveDnsblCoverage } from '@/lib/en/fingerprint-en';
import { buildEnglishChapters } from '@/components/en/EnFingerprintWorkbench';
import {
  buildFingerprintDossier,
  estimateLocalEntropy,
  type LocalFingerprintSnapshot,
} from '@/lib/probes/fingerprint-profile';
import { makeReport } from '@/lib/purity/__tests__/fixtures';
import type { DnsblZoneResult, FullScanState, IpReport } from '@/types/ipqc';

const FORBIDDEN_ZH_RE =
  /能用|保证不封|保活|必过|露馅|真实出口|规则配置|绕过|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box|小火箭|转为通过|变为通过|显示通过|v1\.\d/i;
const NO_VENDOR_SCRIPT_RE =
  /复制话术|复制给商家|预览要复制|找商家|请商家核对|联系商家|联系服务商|向商家核实|向运营方核实|Copy message|Copy replacement|Copy provider|ask the provider|asking your provider/i;
const HAN_OR_CJK_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;

const LOADED_FRESHNESS = {
  offlineBuiltAt: '2026-12-25T00:00:00Z',
  onlineFetchedAt: '2026-12-25T00:00:00Z',
  onlineSource: 'test',
  degraded: false,
} as const;

function makeCleanZones(count = 11): DnsblZoneResult[] {
  return Array.from({ length: count }, (_, idx) => ({
    zoneId: `clean_zone_${idx + 1}`,
    name: `CleanBL-${idx + 1}`,
    category: 'mail_policy' as const,
    status: 'clean' as const,
  }));
}

function makeAllPassResidentialReport(): IpReport {
  return makeReport({
    ip: '198.51.100.42',
    ipType: 'residential',
    ipTypeReasonCode: 'known_residential_whitelist',
    ipTypeLabel: '住宅家宽',
    asn: { asn: 7922, org: 'Comcast Cable Communications, LLC', source: 'iptoasn' },
    flags: {
      ...makeReport().flags,
      isDatacenter: false,
      cloudProvider: null,
    },
    registry: {
      registry: 'arin',
      status: 'ok',
      handle: 'NET-198-51-100-0-1',
      name: 'COMCAST-RESIDENTIAL-BB',
      rawType: 'DIRECT ALLOCATION',
      rdapStatus: ['active'],
      range: null,
      directRegistrant: {
        name: 'Comcast Cable Communications, LLC',
        handle: 'CCCS',
        source: 'arin',
      },
      curatedMatch: null,
      keywordTags: { hosting: [], access: ['RESIDENTIAL', 'BROADBAND'], static: [] },
      rwhoisHint: false,
      officialUrl: 'https://rdap.arin.net/registry/ip/198.51.100.42',
    },
    ptr: {
      status: 'found',
      hostname: 'c-198-51-100-42.hsd1.ca.comcast.net',
      forwardConfirmed: true,
      ownershipVerified: true,
    },
    score: {
      ...makeReport().score,
      value: 96,
      grade: 'extremely_clean',
      label: '极度纯净',
      verdict: '干净',
    },
  });
}

function makeUnknownPendingRdapReport(): IpReport {
  return makeReport({
    ip: '198.51.100.77',
    ipType: 'isp_unverified',
    ipTypeReasonCode: 'isp_unverified',
    ipTypeLabel: '运营商网络 · 未确认家宽',
    asn: { asn: 4134, org: 'CHINANET-BACKBONE', source: 'iptoasn' },
    flags: {
      ...makeReport().flags,
      isDatacenter: false,
      cloudProvider: null,
    },
    registry: null,
    ptr: {
      status: 'nxdomain',
      hostname: null,
      forwardConfirmed: false,
      ownershipVerified: false,
    },
    score: {
      ...makeReport().score,
      value: 85,
      grade: 'clean',
      label: '纯净',
      verdict: '干净',
    },
  });
}

function makeBackboneReport(withRegistry = true): IpReport {
  return makeReport({
    ip: '203.0.113.88',
    ipType: 'business',
    ipTypeReasonCode: 'backbone_transit',
    ipTypeLabel: '骨干网',
    asn: { asn: 2914, org: 'NTT America Inc.', source: 'test' },
    flags: { ...makeReport().flags, isDatacenter: false, cloudProvider: null },
    registry: withRegistry
      ? {
          registry: 'arin',
          status: 'ok',
          handle: null,
          name: 'NTT-TRANSIT',
          rawType: 'DIRECT ALLOCATION',
          rdapStatus: [],
          range: null,
          directRegistrant: null,
          curatedMatch: null,
          keywordTags: { hosting: [], access: [], static: [] },
          rwhoisHint: true,
          officialUrl: '',
        }
      : null,
    ptr: { status: 'nxdomain', hostname: null, forwardConfirmed: false, ownershipVerified: false },
    score: {
      ...makeReport().score,
      value: 92,
      grade: 'extremely_clean',
      label: '极度纯净',
      verdict: '干净',
    },
  });
}

function makeChineseMetadataReport(): IpReport {
  return makeReport({
    ip: '203.0.113.199',
    ipType: 'datacenter',
    ipTypeLabel: '数据中心/机房',
    asn: { asn: 4134, org: '中国电信股份有限公司', source: 'iptoasn' },
    geo: {
      primary: {
        source: 'dbip',
        countryCode: 'CN',
        countryName: '中国',
        region: '北京',
        city: '北京市',
      },
      sources: [
        {
          source: 'dbip',
          countryCode: 'CN',
          countryName: '中国',
          region: '北京',
          city: '北京市',
        },
      ],
      sourceCount: 1,
      discrepancyLevel: 'none',
      hasDiscrepancy: false,
    },
    nativeCheck: {
      status: 'native',
      label: '疑似原生',
      registeredCountry: 'CN',
      locatedCountry: 'CN',
      note: '',
      source: 'apnic',
    },
    flags: {
      ...makeReport().flags,
      cloudProvider: '阿里云数据中心',
    },
    dnsblResults: makeCleanZones(5),
    score: {
      ...makeReport().score,
      value: 82,
      grade: 'clean',
      label: '纯净',
      verdict: '干净',
    },
  });
}

describe('AddressTool · P0 #6 masked related links never leak full IP', () => {
  it('omits ?ip= whenever local hidden OR global effectiveMaskIp is true, and restores safely', () => {
    // 1. No global mask preference (effectiveMaskIp=false), local hidden=true, WITH handoff context
    const maskedLocalWithUi = resolveRelatedAddressLink({
      slug: 'native-ip-check',
      target: '52.95.110.1',
      reportIp: '52.95.110.1',
      hidden: true,
      effectiveMaskIp: false,
      hasInPageHandoff: true,
    });
    expect(maskedLocalWithUi).toEqual({
      href: '/native-ip-check',
      handoffIp: '52.95.110.1',
      carriesIp: true,
    });

    // 2. No global preference (effectiveMaskIp=false), local hidden=true, WITHOUT handoff context -> safe degrade
    const maskedNoUi = resolveRelatedAddressLink({
      slug: 'vps-ip-check',
      target: '52.95.110.1',
      reportIp: '52.95.110.1',
      hidden: true,
      effectiveMaskIp: false,
      hasInPageHandoff: false,
    });
    expect(maskedNoUi).toEqual({
      href: '/vps-ip-check',
      handoffIp: null,
      carriesIp: false,
    });

    // 3. Explicitly unmasked locally AND globally -> carries ?ip=
    const unmasked = resolveRelatedAddressLink({
      slug: 'vps-ip-check',
      target: '52.95.110.1',
      reportIp: '52.95.110.1',
      hidden: false,
      effectiveMaskIp: false,
      hasInPageHandoff: true,
    });
    expect(unmasked).toEqual({
      href: '/vps-ip-check?ip=52.95.110.1',
      handoffIp: null,
      carriesIp: true,
    });

    // 4. Global mask enabled even if locally shown -> still never writes ?ip= into href
    const maskedGlobal = resolveRelatedAddressLink({
      slug: 'ip-blacklist-check',
      target: '52.95.110.1',
      reportIp: '52.95.110.1',
      hidden: false,
      effectiveMaskIp: true,
      hasInPageHandoff: true,
    });
    expect(maskedGlobal).toEqual({
      href: '/ip-blacklist-check',
      handoffIp: '52.95.110.1',
      carriesIp: true,
    });

    // Render RelatedAddressNav across masked, unmasked, re-masked, and no-context states
    const maskedHtml = renderToStaticMarkup(
      createElement(RelatedAddressNav, {
        id: 'residential-ip-check',
        target: '52.95.110.1',
        reportIp: '52.95.110.1',
        hidden: true,
        effectiveMaskIp: false,
        onHandoff: () => {},
      }),
    );
    expect(maskedHtml).not.toContain('52.95.110.1');
    expect(maskedHtml).not.toContain('?ip=');
    expect(maskedHtml).toContain('用此地址继续查');

    const noContextHtml = renderToStaticMarkup(
      createElement(RelatedAddressNav, {
        id: 'residential-ip-check',
        target: '52.95.110.1',
        reportIp: '52.95.110.1',
        hidden: true,
        effectiveMaskIp: false,
      }),
    );
    expect(noContextHtml).not.toContain('52.95.110.1');
    expect(noContextHtml).not.toContain('?ip=');
    expect(noContextHtml).toContain('其他地址工具');

    const shownHtml = renderToStaticMarkup(
      createElement(RelatedAddressNav, {
        id: 'residential-ip-check',
        target: '52.95.110.1',
        reportIp: '52.95.110.1',
        hidden: false,
        effectiveMaskIp: false,
      }),
    );
    expect(shownHtml).toContain('href="/vps-ip-check?ip=52.95.110.1"');
  });
});

describe('AddressTool · Residential visual hierarchy (ZH & EN)', () => {
  it('renders 1-gate datacenter conflict accurately (never "多项公开记录"), neutral score, RDAP disclosure, and zero vendor scripts', () => {
    const report = makeReport({
      ip: '52.95.110.1',
      registry: null,
      ptr: { status: 'nxdomain', hostname: null, forwardConfirmed: false, ownershipVerified: false },
      score: { ...makeReport().score, value: 85, grade: 'clean', label: '纯净', verdict: '干净' },
    });
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));

    expect(html).toContain('role="status"');
    expect(html).toContain('data-tone="bad"');
    expect(html).toContain('与家宽不符');
    expect(html).toContain('现有证据不支持家宽承诺');
    // Must describe actual 1 conflict + 3 unconfirmed, never "多项公开记录"
    expect(html).toContain('网络角色指向「机房/数据中心网络」，另 3 项未确认');
    expect(html).not.toContain('多项公开记录');
    // Conflict state uses calm neutral score text instead of a bright green grade chip
    expect(html).toContain('信誉 85 分，家宽另核');
    expect(html).not.toContain('data-grade="clean"');
    // Optional RDAP button + adjacent disclosure, with zero vendor inquiry scripts
    expect(html).toContain('补查注册局（RDAP）');
    expect(html).toContain('可选：浏览器会直接把查询 IP 发给官方注册局');
    expect(html).not.toMatch(NO_VENDOR_SCRIPT_RE);
    // Only PrivateSummary uses <pre>
    expect(html.split('<pre>').length).toBe(2);
    expect(html).not.toContain(report.ip);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders unknown + missing RDAP with warn verdict, RDAP disclosure, and zero vendor scripts', () => {
    const report = makeUnknownPendingRdapReport();
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));

    expect(html).toContain('data-tone="warn"');
    expect(html).toContain('待补查注册局');
    expect(html).toContain('还不能确认是住宅宽带');
    expect(html).toContain('补查注册局（RDAP）');
    expect(html).toContain('可选：浏览器会直接把查询 IP 发给官方注册局');
    expect(html.indexOf('补查注册局（RDAP）')).toBeLessThan(html.indexOf('四项公开证据核验'));
    expect(html).not.toMatch(NO_VENDOR_SCRIPT_RE);
    expect(html).not.toContain(report.ip);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders backboneOnly with muted tone, zero warn tones, RDAP disclosure when missing registry, and zero vendor scripts', () => {
    const report = makeBackboneReport(false);
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));

    expect(html).toContain('data-tone="muted"');
    expect(html).not.toContain('data-tone="warn"');
    expect(html).toContain('data-grade="extremely_clean"');
    expect(html).toContain('运营商骨干网 · 住宅接入待核实');
    expect(html).toContain('IP 纯净度 92 / 100 · 极度纯净');
    expect(html).toContain('补查注册局（RDAP）');
    expect(html).toContain('可选：浏览器会直接把查询 IP 发给官方注册局');
    expect(html).not.toMatch(NO_VENDOR_SCRIPT_RE);
    expect(html).not.toContain(report.ip);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders all-four-pass with good verdict and honest compliance boundary note', () => {
    const report = makeAllPassResidentialReport();
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));

    expect(html).toContain('data-tone="good"');
    expect(html).toContain('四项均支持');
    expect(html).toContain('四项证据均支持住宅接入');
    expect(html).toContain('支持 4 / 4 项');
    expect(html).toContain('核验边界');
    expect(html).not.toMatch(NO_VENDOR_SCRIPT_RE);
    expect(html).not.toContain(report.ip);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders English residential states with zero CJK even for Chinese ASN orgs, plus EN RDAP disclosure and zero vendor scripts', () => {
    const cases = [
      makeReport({ registry: null }),
      makeUnknownPendingRdapReport(),
      makeBackboneReport(false),
      makeAllPassResidentialReport(),
      makeChineseMetadataReport(),
    ];
    for (const report of cases) {
      const html = renderToStaticMarkup(createElement(Residential, { report, en: true }));
      expect(html).not.toMatch(HAN_OR_CJK_RE);
      expect(html).not.toMatch(NO_VENDOR_SCRIPT_RE);
      expect(html).not.toContain(report.ip);
      expect(html).toContain('Four-gate residential verification');
    }
    const conflictEn = renderToStaticMarkup(
      createElement(Residential, { report: makeReport({ registry: null }), en: true }),
    );
    expect(conflictEn).toContain('Check public registry (RDAP)');
    expect(conflictEn).toContain(
      'Optional: your browser sends this IP directly to its official registry.',
    );
    expect(conflictEn).not.toMatch(NO_VENDOR_SCRIPT_RE);

    const cnOrgEn = renderToStaticMarkup(
      createElement(Residential, { report: makeChineseMetadataReport(), en: true }),
    );
    expect(cnOrgEn).toContain('AS4134');
    expect(cnOrgEn).not.toMatch(HAN_OR_CJK_RE);
  });
});

describe('AddressTool · Reputation & VPS unified counts, folded failures, and factual wording', () => {
  it('uses neutral fold title, unified counts, zero "全部清白", and no redundant green banner when all clean', () => {
    const report = makeReport({
      dataFreshness: { ...LOADED_FRESHNESS },
      dnsblResults: makeCleanZones(11),
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
      },
    });
    const html = renderToStaticMarkup(createElement(Reputation, { report, vps: false, en: false }));

    expect(html).toContain('data-tone="good"');
    expect(html).toContain('未见命中');
    expect(html).toContain('已核对名单均未命中');
    expect(html).toContain('风险 0 · 邮件提示 0 · 未命中 15 · 未响应 0');
    expect(html).toContain('未命中 15 项');
    expect(html).not.toContain('全部清白');
    expect(html).not.toContain('展开查看');
    expect(html).not.toContain('无命中且无查询失败');
    expect(html).toContain('只看命中');
    expect(html).toMatch(/<details[^>]*cleanFold[^>]*>/);
    expect(html).not.toMatch(/<details[^>]*cleanFold[^>]*open/);
    expect(html).not.toContain(report.ip);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('frames mail-policy-only hits factually around direct email sending', () => {
    const report = makeReport({
      dataFreshness: { ...LOADED_FRESHNESS },
      dnsblResults: [
        {
          zoneId: 'spamhaus_zen',
          name: 'Spamhaus ZEN',
          category: 'policy_info',
          status: 'listed',
          codes: ['127.0.0.11'],
          meaning: 'Spamhaus PBL 动态宽带发信策略提示',
        },
        ...makeCleanZones(10),
      ],
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
      },
    });
    const html = renderToStaticMarkup(createElement(Reputation, { report, vps: false, en: false }));

    expect(html).toContain('仅邮件策略提示');
    expect(html).toContain('仅命中邮件策略记录，这条记录主要影响直接发信');
    expect(html).toContain('风险 0 · 邮件提示 1 · 未命中 14 · 未响应 0');
    expect(html).toContain('未命中 14 项');
    expect(html).not.toContain('data-tone="bad"');
    expect(html).not.toContain('全部清白');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('collapses 8 failed DNSBL lookups into one expandable drawer, unifies counts with PrivateSummary, and notes offline scope', () => {
    const failedZones: DnsblZoneResult[] = Array.from({ length: 8 }, (_, idx) => ({
      zoneId: `failed_${idx + 1}`,
      name: `FailedBL-${idx + 1}`,
      category: 'mail_policy',
      status: 'error',
    }));
    const report = makeReport({
      dataFreshness: {
        ...LOADED_FRESHNESS,
        degraded: true,
      },
      dnsblResults: [
        {
          zoneId: 'spamhaus_zen',
          name: 'Spamhaus ZEN',
          category: 'policy_info',
          status: 'listed',
          codes: ['127.0.0.11'],
          meaning: 'Spamhaus PBL 动态宽带发信策略提示',
        },
        ...failedZones,
      ],
      flags: {
        ...makeReport().flags,
        ipsumHits: 2,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
      },
    });
    const html = renderToStaticMarkup(createElement(Reputation, { report, vps: false, en: false }));
    const summary = html.split('<pre>')[1].split('</pre>')[0];

    // Unified counts match everywhere: Risk 1 (IPsum) · Mail 1 (Spamhaus ZEN PBL) · Unlisted 3 (offline) · Unanswered 8 (failed)
    const unified = '风险 1 · 邮件提示 1 · 未命中 3 · 未响应 8';
    expect(html.split(unified).length).toBeGreaterThanOrEqual(4); // L1 meta + breakdown header + summary
    expect(summary).toContain(unified);
    expect(summary).toContain('风险命中：IPsum（离线）');
    expect(summary).toContain('邮件提示：Spamhaus ZEN（实时）');
    expect(summary).toContain('未响应 8 项');

    // Offline scope difference explicitly noted when only offline hit matched
    expect(html).toContain('实时 DNSBL 与离线库的查询范围和更新节奏不同');
    // Degraded notice absorbed cleanly into L1 card
    expect(html).toContain('部分在线资料缺失（含 8 项名单未响应/暂无数据）');
    // 8 failed zones collapsed into ONE drawer, NOT 8 .listRow cards
    expect(html).toContain('8 项未响应，稍后复测');
    expect(html.match(/class="[^"]*listRowBadge[^"]*"/g)?.length).toBe(2); // only IPsum + JustSpam
    expect(html.indexOf('FailedBL-1')).toBeGreaterThan(html.indexOf('8 项未响应，稍后复测'));
    expect(html).toContain('未命中 3 项');
    expect(html).not.toContain('展开查看');
    expect(html).not.toContain(report.ip);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('converges degraded VPS partial timeout into a single L1 verdict card with 2x2 VPS grid', () => {
    const failedZones: DnsblZoneResult[] = Array.from({ length: 8 }, (_, idx) => ({
      zoneId: `failed_${idx + 1}`,
      name: `FailedBL-${idx + 1}`,
      category: 'attack',
      status: 'error',
    }));
    const report = makeReport({
      dataFreshness: {
        ...LOADED_FRESHNESS,
        degraded: true,
      },
      dnsblResults: [...makeCleanZones(1), ...failedZones],
      ptr: {
        status: 'found',
        hostname: 'vps.example.com',
        forwardConfirmed: true,
        ownershipVerified: false,
      },
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
      },
    });
    const html = renderToStaticMarkup(createElement(Reputation, { report, vps: true, en: false }));

    expect(html).toContain('实时名单 1 项未命中，8 项未响应');
    expect(html).toContain('部分在线资料缺失（含 8 项名单未响应/暂无数据）');
    expect(html).toContain('8 项未响应，稍后复测');
    expect(html).toContain('未命中 5 项');
    expect(html).toContain('VPS 新机四项验收摘要');
    expect(html).toContain('交付机房');
    expect(html).toContain('地区与登记');
    expect(html).toContain('/24 邻居背景');
    expect(html).toContain('反向解析 PTR');
    expect(html).toContain('IPQC · VPS 验收单');
    expect(html).not.toContain(report.ip);
    expect(html).not.toContain('vps.example.com');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('clarifies auxiliary degradation when unanswered is 0', () => {
    const report = makeReport({
      dataFreshness: { ...LOADED_FRESHNESS, degraded: true },
      dnsblResults: makeCleanZones(5),
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
      },
    });
    const zh = renderToStaticMarkup(createElement(Reputation, { report, vps: false, en: false }));
    expect(zh).toContain('风险 0 · 邮件提示 0 · 未命中 9 · 未响应 0');
    expect(zh).toContain('部分定位或在线辅助资料缺失，不影响当前名单计数。');
    expect(zh).not.toMatch(FORBIDDEN_ZH_RE);

    const en = renderToStaticMarkup(createElement(Reputation, { report, vps: false, en: true }));
    expect(en).toContain('does not affect the blocklist counts above');
    expect(en).not.toMatch(HAN_OR_CJK_RE);
  });

  it('renders English /en/ip-blacklist-check across all states with zero Han and unified EN counts', () => {
    const cleanReport = makeReport({
      dataFreshness: { ...LOADED_FRESHNESS },
      dnsblResults: makeCleanZones(10),
      flags: { ...makeReport().flags, ipsumHits: 0, inBitwire: false, inSpamhausDrop: false, inAsnDrop: false },
    });
    const policyReport = makeReport({
      dataFreshness: { ...LOADED_FRESHNESS },
      dnsblResults: [
        { zoneId: 'spamhaus_zen', name: 'Spamhaus ZEN', category: 'policy_info', status: 'listed', codes: ['127.0.0.11'] },
        ...makeCleanZones(8),
      ],
      flags: { ...makeReport().flags, ipsumHits: 0, inBitwire: false, inSpamhausDrop: false, inAsnDrop: false },
    });
    const abuseReport = makeReport({
      dataFreshness: { ...LOADED_FRESHNESS, degraded: true },
      dnsblResults: [
        { zoneId: 'dan_torexit', name: 'dan.me.uk Tor Exit', category: 'tor_exit', status: 'listed', codes: ['127.0.0.100'] },
        { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'refused' },
        ...makeCleanZones(8),
      ],
      flags: { ...makeReport().flags, ipsumHits: 3, inBitwire: false, inSpamhausDrop: false, inAsnDrop: false },
    });

    for (const report of [cleanReport, policyReport, abuseReport, makeChineseMetadataReport()]) {
      const html = renderToStaticMarkup(createElement(Reputation, { report, vps: false, en: true }));
      expect(html).not.toMatch(HAN_OR_CJK_RE);
      expect(html).not.toContain(report.ip);
      expect(html).not.toContain('Expand');
      expect(html).toContain('Listed only');
    }

    const policyEn = renderToStaticMarkup(createElement(Reputation, { report: policyReport, vps: false, en: true }));
    expect(policyEn).toContain('Mail policy notice only');
    expect(policyEn).toContain('mainly affects direct outbound email');
    expect(policyEn).not.toContain('data-tone="bad"');

    const abuseEn = renderToStaticMarkup(createElement(Reputation, { report: abuseReport, vps: false, en: true }));
    expect(abuseEn).toContain('Abuse 2 · Mail notice 0 · Not listed 11 · Unanswered 1');
    expect(abuseEn).toContain('1 unanswered — retest later');
    expect(abuseEn).toContain('Not listed (11)');
    expect(abuseEn).toContain('Impact note');
    expect(abuseEn).toContain('increase verification challenges or blocks');
    expect(abuseEn).not.toMatch(NO_VENDOR_SCRIPT_RE);

    const abuseZh = renderToStaticMarkup(createElement(Reputation, { report: abuseReport, vps: false, en: false }));
    expect(abuseZh).toContain('影响说明');
    expect(abuseZh).toContain('可能增加访问验证或拦截概率');
    expect(abuseZh).not.toMatch(NO_VENDOR_SCRIPT_RE);
    const abuseVpsZh = renderToStaticMarkup(createElement(Reputation, { report: abuseReport, vps: true, en: false }));
    expect(abuseVpsZh).toContain('影响说明');
    expect(abuseVpsZh).not.toMatch(NO_VENDOR_SCRIPT_RE);
  });

  it('marks IPv4-only offline lists (IPsum, Bitwire) as unsupported on IPv6 and never inflates unlisted counts', () => {
    const v6Report = makeReport({
      ip: '2606:4700:4700::1111',
      version: 6,
      dataFreshness: { ...LOADED_FRESHNESS },
      dnsblResults: [
        { zoneId: 'spamhaus_zen', name: 'Spamhaus ZEN', category: 'policy_info', status: 'clean' },
        { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'unsupported' },
        { zoneId: 'barracuda', name: 'Barracuda', category: 'mail_policy', status: 'unsupported' },
      ],
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: undefined,
      },
    });

    const summaryData = summarizeLists(v6Report, false);
    expect(summaryData.offline).toEqual([
      { name: 'IPsum', status: 'unsupported' },
      { name: 'Bitwire', status: 'unsupported' },
      { name: 'Spamhaus DROP', status: 'clean' },
      { name: 'Spamhaus ASN-DROP', status: 'unavailable' },
    ]);
    expect(summaryData.offlineClean).toBe(1);
    expect(summaryData.offlineUnsupported).toBe(2);
    expect(summaryData.offlineUnavailable).toBe(1);

    const zhHtml = renderToStaticMarkup(
      createElement(Reputation, { report: v6Report, vps: false, en: false }),
    );
    const zhSummary = zhHtml.split('<pre>')[1].split('</pre>')[0];
    // 1 live clean + 1 Spamhaus DROP clean = 2 (NOT 4!); 2 live + 2 offline unsupported = 4; 1 unavailable = 1 unanswered
    const expectedZhCounts = '风险 0 · 邮件提示 0 · 未命中 2 · 未响应 1 · 不适用 4';
    expect(zhHtml.split(expectedZhCounts).length).toBeGreaterThanOrEqual(4);
    expect(zhSummary).toContain(expectedZhCounts);
    expect(zhSummary).toContain('不适用 2 项');
    expect(zhSummary).toContain('暂无数据 1 项');
    expect(zhHtml).toContain('未命中 2 项 · 不适用 4 项');
    expect(zhHtml).toContain('不适用 · 离线');
    expect(zhHtml).toContain('1 项未响应，稍后复测');
    expect(zhHtml).not.toMatch(FORBIDDEN_ZH_RE);

    const enHtml = renderToStaticMarkup(
      createElement(Reputation, { report: v6Report, vps: false, en: true }),
    );
    const enSummary = enHtml.split('<pre>')[1].split('</pre>')[0];
    const expectedEnCounts = 'Abuse 0 · Mail notice 0 · Not listed 2 · Unanswered 1 · N/A 4';
    expect(enHtml.split(expectedEnCounts).length).toBeGreaterThanOrEqual(4);
    expect(enSummary).toContain(expectedEnCounts);
    expect(enHtml).toContain('Not applicable · Offline');
    expect(enHtml).not.toMatch(HAN_OR_CJK_RE);
  });

  it('uses dedicated IPv6 offline-feed verdict when all live DNSBLs are IPv4-only unsupported (both clean and hit)', () => {
    const allUnsupportedZones: DnsblZoneResult[] = Array.from({ length: 9 }, (_, idx) => ({
      zoneId: `v4_only_${idx + 1}`,
      name: `V4OnlyBL-${idx + 1}`,
      category: 'mail_policy',
      status: 'unsupported',
    }));

    const v6Clean = makeReport({
      ip: '2606:4700:4700::1111',
      version: 6,
      dataFreshness: { ...LOADED_FRESHNESS },
      dnsblResults: allUnsupportedZones,
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
      },
    });

    const zhClean = renderToStaticMarkup(
      createElement(Reputation, { report: v6Clean, vps: false, en: false }),
    );
    const zhCleanSummary = zhClean.split('<pre>')[1].split('</pre>')[0];
    expect(zhClean).toContain('IPv6 离线核验');
    expect(zhClean).toContain('IPv6 不适用实时黑名单，离线库未见命中');
    expect(zhClean).toContain('当前 9 项实时黑名单仅支持 IPv4');
    expect(zhClean).toContain('风险 0 · 邮件提示 0 · 未命中 2 · 未响应 0 · 不适用 11');
    expect(zhClean).not.toContain('实时未响应');
    expect(zhClean).not.toContain('未取得有效回复');
    expect(zhClean).not.toContain('请稍后复测确认');
    expect(zhCleanSummary).toContain('当前 9 项实时 DNSBL 仅支持 IPv4（不适用）');
    expect(zhCleanSummary).not.toContain('未取得有效回复');
    expect(zhClean).not.toMatch(FORBIDDEN_ZH_RE);

    const enClean = renderToStaticMarkup(
      createElement(Reputation, { report: v6Clean, vps: false, en: true }),
    );
    const enCleanSummary = enClean.split('<pre>')[1].split('</pre>')[0];
    expect(enClean).toContain('IPv6 · Offline feeds');
    expect(enClean).toContain('Live DNSBLs are IPv4-only; no offline hits');
    expect(enClean).toContain('Abuse 0 · Mail notice 0 · Not listed 2 · Unanswered 0 · N/A 11');
    expect(enClean).not.toContain('No live replies');
    expect(enClean).not.toContain('retest later');
    expect(enCleanSummary).toContain('Live DNSBLs: 9 IPv4-only (not applicable)');
    expect(enClean).not.toMatch(HAN_OR_CJK_RE);

    const v6Hit = makeReport({
      ip: '2606:4700:4700::1111',
      version: 6,
      dataFreshness: { ...LOADED_FRESHNESS },
      dnsblResults: allUnsupportedZones,
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: true,
        inAsnDrop: false,
      },
    });
    const zhHit = renderToStaticMarkup(
      createElement(Reputation, { report: v6Hit, vps: false, en: false }),
    );
    expect(zhHit).toContain('data-tone="bad"');
    expect(zhHit).toContain('当前 9 项实时黑名单仅支持 IPv4，以下为离线库命中记录。');
    expect(zhHit).toContain('Spamhaus DROP');
    expect(zhHit).not.toMatch(FORBIDDEN_ZH_RE);

    const enHit = renderToStaticMarkup(
      createElement(Reputation, { report: v6Hit, vps: false, en: true }),
    );
    expect(enHit).toContain('data-tone="bad"');
    expect(enHit).toContain('9 live DNSBL lists are IPv4-only');
    expect(enHit).not.toMatch(HAN_OR_CJK_RE);
  });

  it('never reports false-negative "not listed" when offline datasets are not loaded (both IPv4 and IPv6)', () => {
    const allUnsupportedZones: DnsblZoneResult[] = Array.from({ length: 9 }, (_, idx) => ({
      zoneId: `v4_only_${idx + 1}`,
      name: `V4OnlyBL-${idx + 1}`,
      category: 'mail_policy',
      status: 'unsupported',
    }));

    const v6Unloaded = makeReport({
      ip: '2606:4700:4700::1111',
      version: 6,
      dataFreshness: {
        offlineBuiltAt: null,
        onlineFetchedAt: null,
        onlineSource: null,
        degraded: false,
      },
      anonymousNetwork: {
        overallState: 'partial_unavailable',
        headline: '离线名单未加载',
        allApplicableCheckedClean: false,
        rows: [
          {
            group: 'own_list',
            groupLabel: '本站名单',
            sourceId: 'own_list',
            sourceLabel: '离线与自有名单',
            state: 'unavailable',
            summary: '本站离线名单未加载',
            scored: false,
          },
        ],
      },
      dnsblResults: allUnsupportedZones,
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
      },
    });

    const summaryV6 = summarizeLists(v6Unloaded, false);
    expect(summaryV6.offlineAvailable).toBe(false);
    expect(summaryV6.offlineClean).toBe(0);
    expect(summaryV6.offlineUnsupported).toBe(2);
    expect(summaryV6.offlineUnavailable).toBe(2);

    const zhUnloaded = renderToStaticMarkup(
      createElement(Reputation, { report: v6Unloaded, vps: false, en: false }),
    );
    const zhUnloadedSummary = zhUnloaded.split('<pre>')[1].split('</pre>')[0];
    expect(zhUnloaded).toContain('离线库暂无可核验数据');
    expect(zhUnloaded).not.toContain('离线库未见命中');
    expect(zhUnloaded).toContain('风险 0 · 邮件提示 0 · 未命中 0 · 未响应 2 · 不适用 11');
    expect(zhUnloadedSummary).toContain('离线库暂无可核验数据');
    expect(zhUnloaded).not.toMatch(FORBIDDEN_ZH_RE);

    const enUnloaded = renderToStaticMarkup(
      createElement(Reputation, { report: v6Unloaded, vps: false, en: true }),
    );
    const enUnloadedSummary = enUnloaded.split('<pre>')[1].split('</pre>')[0];
    expect(enUnloaded).toContain('no verifiable offline feed data');
    expect(enUnloaded).not.toContain('no offline hits');
    expect(enUnloaded).toContain('Abuse 0 · Mail notice 0 · Not listed 0 · Unanswered 2 · N/A 11');
    expect(enUnloadedSummary).toContain('no verifiable offline feed data');
    expect(enUnloaded).not.toMatch(HAN_OR_CJK_RE);

    // IPv4 with unloaded offline datasets: all 4 offline lists must be unavailable (0 clean)
    const v4Unloaded = makeReport({
      dataFreshness: {
        offlineBuiltAt: null,
        onlineFetchedAt: null,
        onlineSource: null,
        degraded: false,
      },
      dnsblResults: [{ zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'error' }],
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
      },
    });
    const summaryV4 = summarizeLists(v4Unloaded, false);
    expect(summaryV4.offlineAvailable).toBe(false);
    expect(summaryV4.offlineClean).toBe(0);
    expect(summaryV4.offlineUnavailable).toBe(4);
    const zhV4Unloaded = renderToStaticMarkup(
      createElement(Reputation, { report: v4Unloaded, vps: false, en: false }),
    );
    expect(zhV4Unloaded).toContain('实时名单未响应，离线库暂无可核验数据');
    expect(zhV4Unloaded).toContain('风险 0 · 邮件提示 0 · 未命中 0 · 未响应 5');
  });

  it('never double-counts live Spamhaus ZEN 127.0.0.9 as an offline Spamhaus DROP hit (unloaded and clean offline)', () => {
    const baseOffline = (loaded: boolean): OfflineLookupResult => ({
      datasetsLoaded: loaded,
      builtAt: loaded ? '2026-12-25T00:00:00Z' : null,
      asn: {
        asn: 25820,
        org: 'IT7 Networks Inc',
        country: 'US',
        category: 'hosting',
        networkRole: 'hosting',
        handle: null,
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 1000,
        inAsnDrop: false,
        allocatedDate: null,
        isTier1: false,
      },
      geo: { countryCode: 'US', region: null, city: null, source: loaded ? 'DB-IP Lite' : null },
      geoLite2: null,
      secondaryGeoCountry: loaded ? 'US' : null,
      registeredCountry: loaded ? 'US' : null,
      risk: {
        ipsumHits: 0,
        inBitwire: false,
        inBitwireInbound: false,
        isTorExit: false,
        isBotProxy: false,
        inSpamhausDrop: false,
        inBlocklistDe: false,
        avastel1d: null,
      },
      ownLibrary: null,
      neighbor24: { cidr24: '45.194.92.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      cloud: {
        matched: false,
        provider: null,
        isDatacenter: false,
        isCdnEdge: false,
        isRelay: false,
        isVpn: false,
        isWarp: false,
      },
    });

    const liveZenDropOnline = {
      source: 'Engine Unbound DNSBL',
      fetchedAt: '2026-12-25T00:00:00Z',
      dnsblResults: [
        {
          zoneId: 'spamhaus_zen',
          name: 'Spamhaus ZEN',
          category: 'attack' as const,
          status: 'listed' as const,
          codes: ['127.0.0.9'],
          meaning: 'Spamhaus DROP 被盗用或纯恶意网段（127.0.0.9，与离线 DROP 去重）',
        },
      ],
    };

    // Case 1: Live ZEN 127.0.0.9 ONLY + offline datasets NOT loaded
    const reportUnloaded = evaluateIpReport({
      parsed: parseIp('45.194.92.46')!,
      offline: baseOffline(false),
      online: liveZenDropOnline,
    });
    expect(reportUnloaded.flags.inSpamhausDrop).toBe(true);
    expect(reportUnloaded.flags.inSpamhausDropOffline).toBe(false);
    const listUnloaded = summarizeLists(reportUnloaded, false);
    expect(listUnloaded.offlineHits).toBe(0);
    expect(listUnloaded.offlineClean).toBe(0);
    expect(listUnloaded.offlineUnavailable).toBe(4);
    expect(listUnloaded.offline.find((o) => o.name === 'Spamhaus DROP')?.status).toBe('unavailable');

    const zhUnloaded = renderToStaticMarkup(
      createElement(Reputation, { report: reportUnloaded, vps: false, en: false }),
    );
    const zhUnloadedSummary = zhUnloaded.split('<pre>')[1].split('</pre>')[0];
    expect(zhUnloaded).toContain('命中 1 项公开风险名单');
    expect(zhUnloaded).toContain('风险 1 · 邮件提示 0 · 未命中 0 · 未响应 4');
    expect(zhUnloadedSummary).toContain('风险命中：Spamhaus ZEN（实时）');
    expect(zhUnloadedSummary).not.toContain('Spamhaus DROP（离线）');
    expect(zhUnloaded.match(/class="[^"]*listRowBadge[^"]*"/g)?.length).toBe(1);
    expect(zhUnloaded).not.toMatch(FORBIDDEN_ZH_RE);

    const enUnloaded = renderToStaticMarkup(
      createElement(Reputation, { report: reportUnloaded, vps: false, en: true }),
    );
    const enUnloadedSummary = enUnloaded.split('<pre>')[1].split('</pre>')[0];
    expect(enUnloaded).toContain('1 public abuse listing found');
    expect(enUnloaded).toContain('Abuse 1 · Mail notice 0 · Not listed 0 · Unanswered 4');
    expect(enUnloadedSummary).toContain('Abuse hits: Spamhaus ZEN (Live)');
    expect(enUnloadedSummary).not.toContain('Spamhaus DROP (Offline)');
    expect(enUnloaded).not.toMatch(HAN_OR_CJK_RE);

    // Case 2: Live ZEN 127.0.0.9 ONLY + offline datasets loaded and offline DROP clean
    const reportLoadedClean = evaluateIpReport({
      parsed: parseIp('45.194.92.46')!,
      offline: baseOffline(true),
      online: liveZenDropOnline,
    });
    expect(reportLoadedClean.flags.inSpamhausDrop).toBe(true);
    expect(reportLoadedClean.flags.inSpamhausDropOffline).toBe(false);
    const listLoaded = summarizeLists(reportLoadedClean, false);
    expect(listLoaded.offlineHits).toBe(0);
    expect(listLoaded.offlineClean).toBe(4);
    expect(listLoaded.offline.find((o) => o.name === 'Spamhaus DROP')?.status).toBe('clean');

    const zhLoaded = renderToStaticMarkup(
      createElement(Reputation, { report: reportLoadedClean, vps: false, en: false }),
    );
    const zhLoadedSummary = zhLoaded.split('<pre>')[1].split('</pre>')[0];
    expect(zhLoaded).toContain('命中 1 项公开风险名单');
    expect(zhLoaded).toContain('风险 1 · 邮件提示 0 · 未命中 4 · 未响应 0');
    expect(zhLoadedSummary).toContain('风险命中：Spamhaus ZEN（实时）');
    expect(zhLoadedSummary).not.toContain('Spamhaus DROP（离线）');
    expect(zhLoaded.match(/class="[^"]*listRowBadge[^"]*"/g)?.length).toBe(1);
    expect(zhLoaded).not.toMatch(FORBIDDEN_ZH_RE);

    const enLoaded = renderToStaticMarkup(
      createElement(Reputation, { report: reportLoadedClean, vps: false, en: true }),
    );
    const enLoadedSummary = enLoaded.split('<pre>')[1].split('</pre>')[0];
    expect(enLoaded).toContain('Abuse 1 · Mail notice 0 · Not listed 4 · Unanswered 0');
    expect(enLoadedSummary).toContain('Abuse hits: Spamhaus ZEN (Live)');
    expect(enLoadedSummary).not.toContain('Spamhaus DROP (Offline)');
    expect(enLoaded).not.toMatch(HAN_OR_CJK_RE);

    // Case 3: Legacy cached report missing inSpamhausDropOffline when live ZEN 127.0.0.9 is present
    // 3a. Ambiguous legacy cache (only ZEN source, no explicit offline DROP proof) -> 'unavailable', never guessed 'clean' or double-counted
    const legacyAmbiguous = makeReport({
      dataFreshness: { ...LOADED_FRESHNESS },
      dnsblResults: liveZenDropOnline.dnsblResults,
      flags: {
        ...makeReport().flags,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: true,
        inAsnDrop: false,
      },
      score: {
        ...makeReport().score,
        breakdown: [
          {
            id: 'spamhaus_drop',
            label: 'Spamhaus DROP 极恶意网段',
            reason: '',
            delta: -75,
            cap: 25,
            source: 'Spamhaus ZEN (127.0.0.9)',
            severity: 'critical',
            category: 'reputation',
          },
        ],
      },
    });
    const listLegacyAmbiguous = summarizeLists(legacyAmbiguous, false);
    expect(listLegacyAmbiguous.offline.find((o) => o.name === 'Spamhaus DROP')?.status).toBe(
      'unavailable',
    );
    expect(listLegacyAmbiguous.offlineHits).toBe(0);
    expect(listLegacyAmbiguous.offlineUnavailable).toBe(1);
    const zhLegacyAmbiguous = renderToStaticMarkup(
      createElement(Reputation, { report: legacyAmbiguous, vps: false, en: false }),
    );
    expect(zhLegacyAmbiguous).toContain('风险 1 · 邮件提示 0 · 未命中 3 · 未响应 1');
    expect(zhLegacyAmbiguous).not.toMatch(FORBIDDEN_ZH_RE);

    // 3b. Legacy cache with explicit dual-source breakdown ('Spamhaus DROP + Spamhaus ZEN (127.0.0.9)') -> preserves offline 'listed'
    const legacyDualHit = makeReport({
      ...legacyAmbiguous,
      score: {
        ...legacyAmbiguous.score,
        breakdown: [
          {
            id: 'spamhaus_drop',
            label: 'Spamhaus DROP 极恶意网段',
            reason: '',
            delta: -75,
            cap: 25,
            source: 'Spamhaus DROP + Spamhaus ZEN (127.0.0.9)',
            severity: 'critical',
            category: 'reputation',
          },
        ],
      },
    });
    const listLegacyDual = summarizeLists(legacyDualHit, false);
    expect(listLegacyDual.offline.find((o) => o.name === 'Spamhaus DROP')?.status).toBe('listed');
    expect(listLegacyDual.offlineHits).toBe(1);
  });
});

describe('AddressTool · Native side-by-side comparison', () => {
  it('renders broadcast IP with side-by-side RIR vs Geo card and copyable vendor inquiry', () => {
    const report = makeReport({
      geo: {
        primary: { source: 'dbip', countryCode: 'US', countryName: '美国', city: 'Los Angeles' },
        sources: [
          { source: 'DB-IP', countryCode: 'US', countryName: '美国', city: 'Los Angeles' },
          { source: 'MaxMind', countryCode: 'US', countryName: '美国', city: 'Los Angeles' },
        ],
        sourceCount: 2,
        discrepancyLevel: 'none',
        hasDiscrepancy: false,
      },
      nativeCheck: {
        status: 'broadcast',
        label: '广播 IP',
        registeredCountry: 'CA',
        locatedCountry: 'US',
        note: '',
        source: 'arin',
      },
    });
    const html = renderToStaticMarkup(createElement(Native, { report }));

    expect(html).toContain('data-tone="warn"');
    expect(html).toContain('跨区广播');
    expect(html).toContain('跨区广播段（登记国与定位国不同）');
    expect(html).toContain('注册局登记国 (RIR)');
    expect(html).toContain('当前定位国 (多地理库)');
    expect(html).toContain('跨区不同');
    expect(html).toContain('CA · 加拿大');
    expect(html).toContain('US · 美国');
    expect(html).toContain('实际影响说明');
    expect(html).not.toMatch(NO_VENDOR_SCRIPT_RE);
    expect(html).toContain('IPQC · 登记地核对');
    expect(html).not.toContain(report.ip);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders native match with clean source caption and honest non-residential boundary', () => {
    const report = makeReport({
      geo: {
        primary: { source: 'dbip', countryCode: 'JP', countryName: '日本', city: 'Tokyo' },
        sources: [{ source: 'DB-IP', countryCode: 'JP', countryName: '日本', city: 'Tokyo' }],
        sourceCount: 1,
        discrepancyLevel: 'none',
        hasDiscrepancy: false,
      },
      nativeCheck: {
        status: 'native',
        label: '疑似原生',
        registeredCountry: 'JP',
        locatedCountry: 'JP',
        note: '',
        source: 'RIR delegated 离线登记库',
      },
    });
    const html = renderToStaticMarkup(createElement(Native, { report }));

    expect(html).toContain('data-tone="good"');
    expect(html).toContain('原生线索');
    expect(html).toContain('来源：RIR delegated 离线登记库');
    expect(html).not.toContain('离线登记库 分配记录');
    expect(html).toContain('同国一致');
    expect(html).toContain('不能单独证明原生或住宅接入');
    expect(html).not.toMatch(NO_VENDOR_SCRIPT_RE);
    expect(html).not.toContain(report.ip);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders multi-DB discrepancy and unknown states accurately', () => {
    const discrepancy = makeReport({
      geo: {
        primary: { source: 'dbip', countryCode: 'US', countryName: '美国' },
        sources: [
          { source: 'DB-IP', countryCode: 'US', countryName: '美国' },
          { source: 'MaxMind', countryCode: 'SG', countryName: '新加坡' },
        ],
        sourceCount: 2,
        discrepancyLevel: 'country',
        hasDiscrepancy: true,
      },
      nativeCheck: {
        status: 'native',
        label: '疑似原生',
        registeredCountry: 'US',
        locatedCountry: 'US',
        note: '',
        source: 'arin',
      },
    });
    const discrepancyHtml = renderToStaticMarkup(createElement(Native, { report: discrepancy }));
    expect(discrepancyHtml).toContain('多库分歧');
    expect(discrepancyHtml).toContain('不同定位库的国家记录有分歧');
    expect(discrepancyHtml).not.toMatch(FORBIDDEN_ZH_RE);

    const unknown = makeReport({
      nativeCheck: {
        status: 'unknown',
        label: '无法判定',
        registeredCountry: null,
        locatedCountry: null,
        note: '',
        source: 'nro',
      },
    });
    const unknownHtml = renderToStaticMarkup(createElement(Native, { report: unknown }));
    expect(unknownHtml).toContain('data-tone="muted"');
    expect(unknownHtml).toContain('暂时无法核对登记与定位');
    expect(unknownHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });
});

describe('AddressTool · outer wrapper and FraudScoreView zero-CJK guard', () => {
  it('keeps outer AddressTool attributes and guards FraudScoreView against Chinese dynamic org/city/region', () => {
    const shell = renderToStaticMarkup(
      createElement(AddressTool, { id: 'ip-blacklist-check', initial: null }),
    );
    expect(shell).toContain('data-nosnippet="true"');
    expect(shell).toContain('data-replay-block=""');
    expect(shell).toContain('输入其他公网 IPv4 或 IPv6');

    const fraud = renderToStaticMarkup(
      createElement(FraudScoreView, { report: makeReport(), maskIp: true }),
    );
    expect(fraud).toContain('IP FRAUD SCORE');
    expect(fraud).toContain('Itemized risk triggers');
    expect(fraud).not.toMatch(HAN_OR_CJK_RE);

    // Extension-A Han ("㐀 Telecom"), Chinese curatedLeasingEntityName, vpnProvider, cloudProvider, org/city/region must all be stripped with 0 Han
    const cnVpnReport = makeReport({
      ...makeChineseMetadataReport(),
      asn: { asn: 4134, org: '㐀 Telecom', source: 'iptoasn' },
      geo: {
        ...makeChineseMetadataReport().geo,
        sources: [
          {
            source: 'DB-IP',
            countryCode: 'CN',
            countryName: '中国',
            region: '广东',
            city: '深圳',
          },
          {
            source: 'MaxMind',
            countryCode: 'CN',
            countryName: '中国',
            region: '㐀 省',
            city: '㐀 市',
          },
        ],
        sourceCount: 2,
      },
      ipTypeReasonCode: 'curated_leasing_entity',
      flags: {
        ...makeChineseMetadataReport().flags,
        isVpn: true,
        vpnProvider: '某商业VPN节点',
        vpnLabelKind: 'verified_exit',
        cloudProvider: '阿里云数据中心',
        inCuratedLeasingEntity: true,
        curatedLeasingEntityName: '某地址租赁机构',
      },
      subleaseInfo: {
        status: 'subleased_hosting',
        label: '运营商子段外租托管',
        asnOrg: '㐀 Telecom',
        registrantOrg: '某云托管机房',
        evidence: '中文分配说明',
      },
      score: {
        ...makeChineseMetadataReport().score,
        value: 40,
        grade: 'risky',
        label: '风险偏高',
        verdict: '风险偏高',
        breakdown: [
          {
            id: 'vpn_confirmed',
            label: '商业 VPN 出口',
            reason: '命中商业 VPN',
            delta: -40,
            cap: 45,
            source: 'VPN 名单',
            severity: 'high',
            category: 'anonymizer',
          },
          {
            id: 'isp_unverified',
            label: '运营商网络 · 疑似转租',
            reason: '命中地址租赁商',
            delta: 0,
            source: 'RDAP',
            severity: 'info',
            category: 'type',
          },
        ],
      },
    });

    const cnScanState: FullScanState = {
      mode: 'lookup',
      targetIp: cnVpnReport.ip,
      phase: 'complete',
      progress: 100,
      whoami: null,
      ipReport: cnVpnReport,
      egress: null,
      webrtc: null,
      dns: null,
      environment: null,
      platforms: { claude: null, chatgpt: null, gemini: null },
      suggestions: [],
      headline: '',
      historyDiff: null,
      feedbackToken: null,
      startedAt: cnVpnReport.queriedAt,
      completedAt: cnVpnReport.queriedAt,
    };
    const cnEnView = buildEnPurityView(cnScanState, cnVpnReport, { maskIp: true });
    expect(cnEnView.ipTypeRationale).toContain('AS4134');
    expect(cnEnView.ipTypeRationale).not.toContain('㐀');
    expect(cnEnView.anonHeadline).toBe('Commercial VPN');
    expect(cnEnView.geoSources.every((s) => s.city === null && s.region === null)).toBe(true);
    expect(JSON.stringify(cnEnView)).not.toMatch(HAN_OR_CJK_RE);

    const cnEnMd = buildEnMarkdownReport(cnEnView, cnScanState, cnVpnReport);
    expect(cnEnMd).toContain('AS4134');
    expect(cnEnMd).toContain('| **Anonymizer Signals** | Commercial VPN |');
    expect(cnEnMd).not.toContain('㐀');
    expect(cnEnMd).not.toMatch(HAN_OR_CJK_RE);

    const cnFraud = renderToStaticMarkup(
      createElement(FraudScoreView, { report: cnVpnReport, maskIp: true }),
    );
    expect(cnFraud).toContain('AS4134');
    expect(cnFraud).toContain('China');
    expect(cnFraud).toContain('Commercial VPN');
    expect(cnFraud).toContain('IP leasing entity');
    expect(cnFraud).not.toMatch(HAN_OR_CJK_RE);
    const fraudSummary = cnFraud.split('<pre>')[1].split('</pre>')[0];
    expect(fraudSummary).not.toMatch(HAN_OR_CJK_RE);

    const cnResEn = renderToStaticMarkup(
      createElement(Residential, { report: cnVpnReport, en: true }),
    );
    expect(cnResEn).toContain('AS4134');
    expect(cnResEn).not.toContain('㐀');
    expect(cnResEn).not.toMatch(HAN_OR_CJK_RE);

    const cnRepEn = renderToStaticMarkup(
      createElement(Reputation, { report: cnVpnReport, vps: false, en: true }),
    );
    expect(cnRepEn).not.toMatch(HAN_OR_CJK_RE);
  });

  it('aligns all EN downstream surfaces (FraudScoreView, purity-en-view, fingerprint-en, EnFingerprintWorkbench) via blacklist-fact for external-abuse-only and PBL-only reports', () => {
    const cleanOffline: OfflineLookupResult = {
      datasetsLoaded: true,
      builtAt: '2026-12-25T00:00:00Z',
      asn: {
        asn: 7922,
        org: 'Comcast Cable Communications, LLC',
        country: 'US',
        category: 'isp',
        networkRole: 'access_provider',
        handle: 'COMCAST-7922',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 50_000_000,
        inAsnDrop: false,
        allocatedDate: null,
        isTier1: false,
      },
      geo: { countryCode: 'US', region: 'California', city: 'San Jose', source: 'DB-IP Lite' },
      geoLite2: null,
      secondaryGeoCountry: 'US',
      registeredCountry: 'US',
      risk: {
        ipsumHits: 0,
        inBitwire: false,
        inBitwireInbound: false,
        isTorExit: false,
        isBotProxy: false,
        inSpamhausDrop: false,
        inBlocklistDe: false,
        avastel1d: null,
      },
      ownLibrary: null,
      neighbor24: { cidr24: '73.158.20.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      cloud: {
        matched: false,
        provider: null,
        isDatacenter: false,
        isCdnEdge: false,
        isRelay: false,
        isVpn: false,
        isWarp: false,
      },
    };

    const makeExternalAbuseReport = (includePbl: boolean) =>
      evaluateIpReport({
        parsed: parseIp('73.158.20.5')!,
        offline: cleanOffline,
        online: {
          source: 'Online Consensus',
          fetchedAt: '2026-12-25T00:00:00Z',
          isAbuser: true,
          externalConsensus: {
            checkedSources: 1,
            succeededSources: 1,
            proxyVotes: 0,
            vpnVotes: 0,
            hostingVotes: 0,
            abuserVotes: 1,
            sources: [
              {
                id: 'abuseipdb',
                label: 'AbuseIPDB',
                status: 'hit',
                flags: ['abuser'],
                scope: 'ip',
                observedAt: '2026-12-25T00:00:00Z',
              },
            ],
          },
          dnsblResults: [
            { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
            { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'clean' },
            { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'clean' },
            ...(includePbl
              ? [
                  {
                    zoneId: 'spamhaus_zen',
                    name: 'Spamhaus ZEN',
                    category: 'policy_info' as const,
                    status: 'listed' as const,
                    codes: ['127.0.0.11'],
                    meaning: 'Spamhaus PBL 动态宽带策略提示',
                  },
                ]
              : []),
          ],
          dnsblStats: {
            applicable: includePbl ? 4 : 3,
            succeeded: includePbl ? 4 : 3,
            listed: includePbl ? 1 : 0,
            failed: 0,
          },
        },
      });

    for (const includePbl of [false, true]) {
      const extReport = makeExternalAbuseReport(includePbl);
      // Engine still sets raw blacklistHitCount = 1 for external_abuser, which EN views must NOT report as a public blocklist hit
      expect(extReport.flags.isAbuser).toBe(true);
      expect(extReport.flags.blacklistHitCount).toBe(1);

      const scanState: FullScanState = {
        mode: 'lookup',
        targetIp: extReport.ip,
        phase: 'complete',
        progress: 100,
        whoami: null,
        ipReport: extReport,
        egress: null,
        webrtc: null,
        dns: null,
        environment: null,
        platforms: { claude: null, chatgpt: null, gemini: null },
        suggestions: [],
        headline: '',
        historyDiff: null,
        feedbackToken: null,
        startedAt: extReport.queriedAt,
        completedAt: extReport.queriedAt,
      };

      // 1. summarizeLists & buildEnPurityView & buildEnMarkdownReport (/en workbench & /en/ip-fraud-score view model)
      const listSummary = summarizeLists(extReport, true);
      expect(listSummary.abuseListed).toBe(0);
      expect(listSummary.policyNoticeCount).toBe(includePbl ? 1 : 0);
      expect(listSummary.answered).toBe(includePbl ? 4 : 3);
      expect(listSummary.failed).toBe(0);

      const view = buildEnPurityView(scanState, extReport, { maskIp: true });
      const blFact = view.facts.find((f) => f.key === 'blacklist');
      expect(blFact?.value).toBe('External abuse flag (0 blocklist hits)');
      expect(blFact?.tone).toBe('warn');
      expect(view.verdict).toContain('external abuse intelligence flag (0 public blocklist hits)');
      expect(view.verdict).not.toContain('flagged by 1 blacklist');
      expect(view.mrz).toContain('BL0/');
      expect(view.mrz).not.toContain('BL1/');
      expect(view.dnsblSummary).toBe(
        includePbl
          ? '4 applicable · 4 succeeded · 0 listed · 1 policy notice · 0 failed'
          : '3 applicable · 3 succeeded · 0 listed · 0 failed',
      );
      expect(JSON.stringify(view)).not.toMatch(HAN_OR_CJK_RE);

      const md = buildEnMarkdownReport(view, scanState, extReport);
      expect(md).not.toContain('flagged by 1 blacklist');
      expect(md).toContain('external abuse intelligence flag (0 public blocklist hits)');
      expect(md).toContain(
        includePbl
          ? '| **Blacklists** | 4 applicable · 4 succeeded · 0 listed · 1 policy notice · 0 failed |'
          : '| **Blacklists** | 3 applicable · 3 succeeded · 0 listed · 0 failed |',
      );
      expect(md).not.toContain('1 listed');
      expect(md).not.toMatch(HAN_OR_CJK_RE);

      // 2. FraudScoreView (/en/ip-fraud-score body & <pre> summary)
      const fraudHtml = renderToStaticMarkup(
        createElement(FraudScoreView, { report: extReport, maskIp: true }),
      );
      const fraudSummary = fraudHtml.split('<pre>')[1].split('</pre>')[0];
      expect(fraudHtml).not.toContain('flagged by 1 blacklist');
      expect(fraudHtml).not.toContain('1 live listed');
      expect(fraudHtml).toContain('external abuse intelligence flag (0 public blocklist hits)');
      if (includePbl) {
        expect(fraudHtml).toContain('0 listed · 1 policy notice · 4 live answered');
        expect(fraudHtml).toContain(
          'Spamhaus PBL dynamic mail-policy notice present (+0 risk penalty).',
        );
        expect(fraudSummary).toContain(
          'Blacklists: 4 live answered, 0 listed, 1 policy notice, 0 failed, 0 offline listed',
        );
        expect(fraudSummary).not.toContain('1 listed');
      } else {
        expect(fraudHtml).toContain('0 listed · 3 live answered');
        expect(fraudSummary).toContain(
          'Blacklists: 3 live answered, 0 listed, 0 failed, 0 offline listed',
        );
      }
      expect(fraudHtml).not.toMatch(HAN_OR_CJK_RE);
      expect(fraudSummary).not.toMatch(HAN_OR_CJK_RE);

      // 3. fingerprint-en.ts (buildEnglishEvidenceList) & EnFingerprintWorkbench (buildEnglishChapters)
      const dossier = buildFingerprintDossier(null, scanState);
      const evidenceItems = buildEnglishEvidenceList(dossier, null, scanState);
      const ipPurityItem = evidenceItems.find((item) => item.id === 'ip_purity');
      const expectedReplied = includePbl ? 4 : 3;
      expect(ipPurityItem?.detail).toContain(
        `external abuse flag (0 listed across ${expectedReplied} replied)`,
      );
      expect(ipPurityItem?.detail).not.toContain('blacklist hits: 1');
      expect(JSON.stringify(evidenceItems)).not.toMatch(HAN_OR_CJK_RE);

      const fakeLocal: LocalFingerprintSnapshot = {
        collectedAt: extReport.queriedAt,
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
          hardwareConcurrency: 8,
          deviceMemory: 16,
          webglRenderer: 'ANGLE (Apple, Apple M3)',
          canvasHash: 'deadbeef',
          webglHash: 'cafebabe',
          canvasConsistent: true,
          audioConsistent: true,
          webgpuInfo: { supported: true, vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: false },
        },
        screen: {
          cssWidth: 1440,
          cssHeight: 900,
          availWidth: 1440,
          availHeight: 875,
          innerWidth: 1440,
          innerHeight: 860,
          dpr: 2,
          colorDepth: 24,
          physicalWidth: 2880,
          physicalHeight: 1800,
          panelLabel: 'Retina 14"',
          isExtended: false,
          screenX: 0,
          screenY: 0,
          taskbarHeight: 25,
        },
        deviceModel: { category: 'laptop', label: 'MacBook Pro 14', basis: 'test' },
        gpu: {
          rawRenderer: 'Apple M3',
          cleanName: 'Apple M3',
          secondaryRenderer: null,
          secondaryCleanName: null,
          isVirtualOrSoftware: false,
          virtualReason: null,
          usageTier: 'workstation',
          usageLabel: 'Workstation GPU',
        },
        refreshRateHz: 60,
        refreshRateSource: 'raf',
        fonts: {
          supported: true,
          probedCount: 10,
          detected: ['Helvetica Neue'],
          cjkFonts: [],
          developerFonts: [],
          designFonts: ['Helvetica Neue'],
          officeFonts: [],
          fontHash: '12345678',
          clues: [],
        },
        display: {
          colorScheme: 'light',
          colorGamut: 'p3',
          hdr: false,
          reducedMotion: false,
          contrastPreference: 'no-preference',
          forcedColors: false,
          defaultFontSizePx: 16,
        },
        battery: { status: 'unsupported', charging: null, level: null, summary: '' },
        locale: {
          timezone: 'America/Los_Angeles',
          intlLocale: 'en-US',
          languages: ['en-US'],
          dateOffsetMinutes: 480,
          intlOffsetMinutes: 480,
          clockInternalConsistent: true,
          hourCycle: '12h',
          weekStartDay: '周日',
          localPeriodLabel: 'Morning',
          localTimeShort: '09:00',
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
        adblockDetected: false,
        extensions: { detectedNames: [], categories: [] },
        input: { maxTouchPoints: 0, primaryPointer: 'fine', anyHover: true, scrollbarWidthPx: 0 },
        capabilities: {
          av1HwDecode: true,
          hevcHwDecode: true,
          cameras: 1,
          microphones: 1,
          speakers: 1,
          passkeyAvailable: true,
          storageQuotaGb: 100,
        },
        storageTraces: {
          activeToken: null,
          channels: [],
          presentCount: 0,
          supportedCount: 4,
          recoveredFromPartialClear: false,
          summary: '',
        },
        fpid: 'FP-8A3F-C12B',
        hwid: 'HW-4E10-9B2D',
        entropy: estimateLocalEntropy({
          osFamily: 'macos',
          browserFamily: 'chrome',
          isBrave: false,
          screen: { physicalWidth: 2880, physicalHeight: 1800, dpr: 2, isExtended: false },
          refreshRateHz: 60,
          gpu: { cleanName: 'Apple M3', isVirtualOrSoftware: false, usageTier: 'workstation' },
          hardwareConcurrency: 8,
          deviceMemory: 16,
          fonts: { supported: true, detected: ['Helvetica Neue'], developerFonts: [], designFonts: ['Helvetica Neue'] },
          timezone: 'America/Los_Angeles',
          languages: ['en-US'],
          canvasHash: 'deadbeef',
          canvasConsistent: true,
          audioConsistent: true,
          timerPrecisionMs: 0.1,
          colorGamut: 'p3',
          hdr: false,
          adblockDetected: false,
          extensionsCount: 0,
        }),
      };
      const chapters = buildEnglishChapters(
        dossier,
        fakeLocal,
        scanState as unknown as Parameters<typeof buildEnglishChapters>[2],
      );
      const ch4Text = chapters[3].segments.map((seg) => seg.text).join('');
      expect(ch4Text).toContain(
        `external abuse flag (0 listed across ${expectedReplied} replied)`,
      );
      expect(ch4Text).not.toContain('1 blacklist category hit');
      expect(ch4Text).not.toMatch(HAN_OR_CJK_RE);
    }

    // 4. Unanswered live DNSBLs + EN fingerprint decoupling regressions
    const makeFakeLocalForFp = (collectedAt: string): LocalFingerprintSnapshot => ({
      collectedAt,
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
        hardwareConcurrency: 8,
        deviceMemory: 16,
        webglRenderer: 'ANGLE (Apple, Apple M3)',
        canvasHash: 'deadbeef',
        webglHash: 'cafebabe',
        canvasConsistent: true,
        audioConsistent: true,
        webgpuInfo: { supported: true, vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: false },
      },
      screen: {
        cssWidth: 1440,
        cssHeight: 900,
        availWidth: 1440,
        availHeight: 875,
        innerWidth: 1440,
        innerHeight: 860,
        dpr: 2,
        colorDepth: 24,
        physicalWidth: 2880,
        physicalHeight: 1800,
        panelLabel: 'Retina 14"',
        isExtended: false,
        screenX: 0,
        screenY: 0,
        taskbarHeight: 25,
      },
      deviceModel: { category: 'laptop', label: 'MacBook Pro 14', basis: 'test' },
      gpu: {
        rawRenderer: 'Apple M3',
        cleanName: 'Apple M3',
        secondaryRenderer: null,
        secondaryCleanName: null,
        isVirtualOrSoftware: false,
        virtualReason: null,
        usageTier: 'workstation',
        usageLabel: 'Workstation GPU',
      },
      refreshRateHz: 60,
      refreshRateSource: 'raf',
      fonts: {
        supported: true,
        probedCount: 10,
        detected: ['Helvetica Neue'],
        cjkFonts: [],
        developerFonts: [],
        designFonts: ['Helvetica Neue'],
        officeFonts: [],
        fontHash: '12345678',
        clues: [],
      },
      display: {
        colorScheme: 'light',
        colorGamut: 'p3',
        hdr: false,
        reducedMotion: false,
        contrastPreference: 'no-preference',
        forcedColors: false,
        defaultFontSizePx: 16,
      },
      battery: { status: 'unsupported', charging: null, level: null, summary: '' },
      locale: {
        timezone: 'America/Los_Angeles',
        intlLocale: 'en-US',
        languages: ['en-US'],
        dateOffsetMinutes: 480,
        intlOffsetMinutes: 480,
        clockInternalConsistent: true,
        hourCycle: '12h',
        weekStartDay: '周日',
        localPeriodLabel: 'Morning',
        localTimeShort: '09:00',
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
      adblockDetected: false,
      extensions: { detectedNames: [], categories: [] },
      input: { maxTouchPoints: 0, primaryPointer: 'fine', anyHover: true, scrollbarWidthPx: 0 },
      capabilities: {
        av1HwDecode: true,
        hevcHwDecode: true,
        cameras: 1,
        microphones: 1,
        speakers: 1,
        passkeyAvailable: true,
        storageQuotaGb: 100,
      },
      storageTraces: {
        activeToken: null,
        channels: [],
        presentCount: 0,
        supportedCount: 4,
        recoveredFromPartialClear: false,
        summary: '',
      },
      fpid: 'FP-8A3F-C12B',
      hwid: 'HW-4E10-9B2D',
      entropy: estimateLocalEntropy({
        osFamily: 'macos',
        browserFamily: 'chrome',
        isBrave: false,
        screen: { physicalWidth: 2880, physicalHeight: 1800, dpr: 2, isExtended: false },
        refreshRateHz: 60,
        gpu: { cleanName: 'Apple M3', isVirtualOrSoftware: false, usageTier: 'workstation' },
        hardwareConcurrency: 8,
        deviceMemory: 16,
        fonts: { supported: true, detected: ['Helvetica Neue'], developerFonts: [], designFonts: ['Helvetica Neue'] },
        timezone: 'America/Los_Angeles',
        languages: ['en-US'],
        canvasHash: 'deadbeef',
        canvasConsistent: true,
        audioConsistent: true,
        timerPrecisionMs: 0.1,
        colorGamut: 'p3',
        hdr: false,
        adblockDetected: false,
        extensionsCount: 0,
      }),
    });

    const wrapScan = (ipReport: ReturnType<typeof makeReport>): FullScanState => ({
      mode: 'lookup',
      targetIp: ipReport.ip,
      phase: 'complete',
      progress: 100,
      whoami: null,
      ipReport,
      egress: null,
      webrtc: null,
      dns: null,
      environment: null,
      platforms: { claude: null, chatgpt: null, gemini: null },
      suggestions: [],
      headline: '',
      historyDiff: null,
      feedbackToken: null,
      startedAt: ipReport.queriedAt,
      completedAt: ipReport.queriedAt,
    });

    // 4a. No external abuse flag + all live DNSBLs failed (0 succeeded, 3 failed)
    const unansweredReport = makeReport({
      dataFreshness: { offlineBuiltAt: null, onlineFetchedAt: null, onlineSource: null, degraded: true },
      dnsblResults: [
        { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'error' },
        { zoneId: 'dronebl', name: 'DroneBL', category: 'attack', status: 'refused' },
        { zoneId: 'barracuda', name: 'Barracuda', category: 'mail_policy', status: 'error' },
      ],
      dnsblStats: { applicable: 3, succeeded: 0, listed: 0, failed: 3 },
      flags: { ...makeReport().flags, blacklistHitCount: 0, isAbuser: false, isTor: false },
    });
    const unansweredScan = wrapScan(unansweredReport);
    const unansweredView = buildEnPurityView(unansweredScan, unansweredReport, { maskIp: true });
    const unansweredBl = unansweredView.facts.find((f) => f.key === 'blacklist');
    expect(unansweredBl?.value).toBe('0 live replies (3 failed)');
    expect(unansweredBl?.tone).toBe('neutral');
    expect(unansweredView.verdict).toContain('live blacklist checks unanswered');
    expect(unansweredView.verdict).not.toContain('clean across checked blacklists');

    const unansweredDossier = buildFingerprintDossier(null, unansweredScan);
    const unansweredEv = buildEnglishEvidenceList(unansweredDossier, null, unansweredScan);
    const unansweredPurity = unansweredEv.find((item) => item.id === 'ip_purity');
    expect(unansweredPurity?.detail).toContain('live blacklist checks unanswered');
    expect(unansweredPurity?.detail).not.toContain('blacklist hits: 0');
    const unansweredCh4 = buildEnglishChapters(
      unansweredDossier,
      makeFakeLocalForFp(unansweredReport.queriedAt),
      unansweredScan as unknown as Parameters<typeof buildEnglishChapters>[2],
    )[3].segments
      .map((seg) => seg.text)
      .join('');
    expect(unansweredCh4).toContain('live blacklist checks unanswered');
    expect(unansweredCh4).not.toContain('blacklist hits: 0');
    expect(unansweredCh4).not.toMatch(HAN_OR_CJK_RE);

    // 4b. External abuse flag + all live DNSBLs failed (0 succeeded, 3 failed)
    const extUnansweredReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: cleanOffline,
      online: {
        source: 'Online Consensus',
        fetchedAt: '2026-12-25T00:00:00Z',
        isAbuser: true,
        externalConsensus: {
          checkedSources: 1,
          succeededSources: 1,
          proxyVotes: 0,
          vpnVotes: 0,
          hostingVotes: 0,
          abuserVotes: 1,
          sources: [
            {
              id: 'abuseipdb',
              label: 'AbuseIPDB',
              status: 'hit',
              flags: ['abuser'],
              scope: 'ip',
              observedAt: '2026-12-25T00:00:00Z',
            },
          ],
        },
        dnsblResults: [
          { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'error' },
          { zoneId: 'dronebl', name: 'DroneBL', category: 'attack', status: 'refused' },
          { zoneId: 'barracuda', name: 'Barracuda', category: 'mail_policy', status: 'error' },
        ],
        dnsblStats: { applicable: 3, succeeded: 0, listed: 0, failed: 3 },
      },
    });
    const extUnansweredScan = wrapScan(extUnansweredReport);
    const extUnansweredDossier = buildFingerprintDossier(null, extUnansweredScan);
    const extUnansweredEv = buildEnglishEvidenceList(
      extUnansweredDossier,
      null,
      extUnansweredScan,
    );
    const extUnansweredPurity = extUnansweredEv.find((item) => item.id === 'ip_purity');
    expect(extUnansweredPurity?.detail).toContain(
      'external abuse flag (live blacklist checks unanswered)',
    );
    expect(extUnansweredPurity?.detail).not.toContain('blacklist hits: 1');
    const extUnansweredCh4 = buildEnglishChapters(
      extUnansweredDossier,
      makeFakeLocalForFp(extUnansweredReport.queriedAt),
      extUnansweredScan as unknown as Parameters<typeof buildEnglishChapters>[2],
    )[3].segments
      .map((seg) => seg.text)
      .join('');
    expect(extUnansweredCh4).toContain('external abuse flag (live blacklist checks unanswered)');
    expect(extUnansweredCh4).not.toMatch(HAN_OR_CJK_RE);

    // 4c. Partial dnsblResults (only 2 rows) while dnsblStats reports 6 succeeded / 3 failed
    const partialStatsReport = makeReport({
      dnsblResults: [
        { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
        { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'error' },
      ],
      dnsblStats: { applicable: 9, succeeded: 6, listed: 0, failed: 3 },
      flags: { ...makeReport().flags, blacklistHitCount: 0, isAbuser: false, isTor: false },
    });
    const partialStatsScan = wrapScan(partialStatsReport);
    const partialStatsDossier = buildFingerprintDossier(null, partialStatsScan);
    const partialStatsEv = buildEnglishEvidenceList(partialStatsDossier, null, partialStatsScan);
    const partialStatsPurity = partialStatsEv.find((item) => item.id === 'ip_purity');
    expect(partialStatsPurity?.detail).toContain('0 listed across 6 replied (3 failed)');
    expect(partialStatsPurity?.detail).not.toContain('1 replied');
    const partialStatsCh4 = buildEnglishChapters(
      partialStatsDossier,
      makeFakeLocalForFp(partialStatsReport.queriedAt),
      partialStatsScan as unknown as Parameters<typeof buildEnglishChapters>[2],
    )[3].segments
      .map((seg) => seg.text)
      .join('');
    expect(partialStatsCh4).toContain('0 listed across 6 replied (3 failed)');
    expect(partialStatsCh4).not.toContain('1 replied');
    expect(partialStatsCh4).not.toMatch(HAN_OR_CJK_RE);

    // 4d. When dnsblStats has total > 0, getLiveDnsblCoverage trusts dnsblStats directly without Math.max mixing stale rows
    const staleRowsReport = makeReport({
      dnsblResults: [
        { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
        { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'clean' },
        { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'clean' },
        { zoneId: 'barracuda', name: 'Barracuda', category: 'mail_policy', status: 'clean' },
        { zoneId: 's5h', name: 'S5H', category: 'mail_policy', status: 'error' },
      ],
      dnsblStats: { applicable: 3, succeeded: 2, listed: 0, failed: 1 },
    });
    expect(getLiveDnsblCoverage(staleRowsReport)).toEqual({ answered: 2, failed: 1 });

    // purity-en-view must also trust dnsblStats (2/1) over stale extra dnsblResults rows (4 clean + 1 error)
    const staleView = buildEnPurityView(wrapScan(staleRowsReport), staleRowsReport, {
      maskIp: true,
    });
    expect(staleView.facts.find((f) => f.key === 'blacklist')?.value).toBe(
      '2 checked · 0 hits (1 failed)',
    );
    expect(staleView.dnsblSummary).toBe('3 applicable · 2 succeeded · 0 listed · 1 failed');

    // purity-en-view without dnsblStats derives consistent actionable + policy counts from dnsblResults
    const noStatsReport = makeReport({
      dnsblStats: undefined,
      dnsblResults: [
        { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'clean' },
        { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'clean' },
        {
          zoneId: 'blocklist_de',
          name: 'Blocklist.de',
          category: 'attack',
          status: 'listed',
          codes: ['127.0.0.2'],
        },
        {
          zoneId: 'spamhaus_zen',
          name: 'Spamhaus ZEN',
          category: 'policy_info',
          status: 'listed',
          codes: ['127.0.0.11'],
        },
      ],
      flags: {
        ...makeReport().flags,
        effectiveDnsblHits: ['Blocklist.de'],
        blacklistHitCount: 1,
      },
    });
    const noStatsScan = wrapScan(noStatsReport);
    const noStatsView = buildEnPurityView(noStatsScan, noStatsReport, { maskIp: true });
    expect(noStatsView.dnsblSummary).toBe(
      '4 applicable · 4 succeeded · 1 listed · 1 policy notice · 0 failed',
    );
    expect(noStatsView.checkedCount).toBe((noStatsReport.signals?.length ?? 0) + 4);
    expect(buildEnMarkdownReport(noStatsView, noStatsScan, noStatsReport)).toContain(
      '| **Blacklists** | 4 applicable · 4 succeeded · 1 listed · 1 policy notice · 0 failed |',
    );
  });

  it('unifies DNSBL exempt vs scored classification and ZEN mixed-code explanations across all surfaces via classifyListedDnsblZone', () => {
    const residentialOffline: OfflineLookupResult = {
      datasetsLoaded: true,
      builtAt: '2026-12-25T00:00:00Z',
      asn: {
        asn: 7922,
        org: 'Comcast Cable Communications, LLC',
        country: 'US',
        category: 'isp',
        networkRole: 'access_provider',
        handle: 'COMCAST-7922',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 50_000_000,
        inAsnDrop: false,
        allocatedDate: null,
        isTier1: false,
      },
      geo: { countryCode: 'US', region: 'California', city: 'San Jose', source: 'DB-IP Lite' },
      geoLite2: null,
      secondaryGeoCountry: 'US',
      registeredCountry: 'US',
      risk: {
        ipsumHits: 0,
        inBitwire: false,
        inBitwireInbound: false,
        isTorExit: false,
        isBotProxy: false,
        inSpamhausDrop: false,
        inBlocklistDe: false,
        avastel1d: null,
      },
      ownLibrary: null,
      neighbor24: { cidr24: '73.158.20.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      cloud: {
        matched: false,
        provider: null,
        isDatacenter: false,
        isCdnEdge: false,
        isRelay: false,
        isVpn: false,
        isWarp: false,
      },
    };

    const datacenterOffline: OfflineLookupResult = {
      ...residentialOffline,
      asn: {
        ...residentialOffline.asn,
        asn: 14061,
        org: 'DigitalOcean, LLC',
        category: 'hosting',
        networkRole: null,
        handle: 'DIGITALOCEAN-14061',
      },
      neighbor24: { cidr24: '165.227.10.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      cloud: {
        matched: true,
        provider: 'DigitalOcean',
        isDatacenter: true,
        isCdnEdge: false,
        isRelay: false,
        isVpn: false,
        isWarp: false,
      },
    };

    const toScan = (ipReport: IpReport): FullScanState => ({
      mode: 'lookup',
      targetIp: ipReport.ip,
      phase: 'complete',
      progress: 100,
      whoami: null,
      ipReport,
      egress: null,
      webrtc: null,
      dns: null,
      environment: null,
      platforms: { claude: null, chatgpt: null, gemini: null },
      suggestions: [],
      headline: '',
      historyDiff: null,
      feedbackToken: null,
      startedAt: ipReport.queriedAt,
      completedAt: ipReport.queriedAt,
    });

    // ① Non-Anycast datacenter + single SpamCop -> scored abuse hit across EVERY surface
    const dcSpamcop = evaluateIpReport({
      parsed: parseIp('165.227.10.5')!,
      offline: datacenterOffline,
      online: {
        source: 'Live DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        dnsblResults: [
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
          { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'clean' },
          {
            zoneId: 'spamcop',
            name: 'SpamCop',
            category: 'mail_policy',
            status: 'listed',
            codes: ['127.0.0.2'],
          },
        ],
        dnsblStats: { applicable: 3, succeeded: 3, listed: 1, failed: 0 },
      },
    });
    expect(dcSpamcop.flags.effectiveDnsblHits).toEqual(['SpamCop']);
    expect(dcSpamcop.score.breakdown.some((b) => b.id === 'realtime_dnsbl')).toBe(true);
    expect(classifyListedDnsblZone(dcSpamcop.dnsblResults![2], dcSpamcop)).toBe('abuse');
    expect(summarizeLists(dcSpamcop, true)).toMatchObject({
      abuseListed: 1,
      policyNoticeCount: 0,
      answered: 3,
    });
    const dcView = buildEnPurityView(toScan(dcSpamcop), dcSpamcop, { maskIp: true });
    expect(dcView.dnsblRows.find((r) => r.zoneId === 'spamcop')).toMatchObject({
      statusLabel: 'Listed',
      tone: 'bad',
    });
    expect(dcView.dnsblSummary).toBe('3 applicable · 3 succeeded · 1 listed · 0 failed');
    const dcMd = buildEnMarkdownReport(dcView, toScan(dcSpamcop), dcSpamcop);
    expect(dcMd).toContain('| **Blacklists** | 3 applicable · 3 succeeded · 1 listed · 0 failed |');
    expect(dcMd).not.toMatch(HAN_OR_CJK_RE);
    const dcFraudHtml = renderToStaticMarkup(
      createElement(FraudScoreView, { report: dcSpamcop, maskIp: true }),
    );
    const dcFraudPre = dcFraudHtml.split('<pre>')[1].split('</pre>')[0];
    expect(dcFraudHtml).toContain('1 live listed · 0 offline · 3 answered');
    expect(dcFraudPre).toContain('Blacklists: 3 live answered, 1 listed, 0 failed, 0 offline listed');
    expect(dcFraudHtml).not.toContain('policy notice');
    expect(dcFraudHtml).not.toMatch(HAN_OR_CJK_RE);
    const dcRepEn = renderToStaticMarkup(
      createElement(Reputation, { report: dcSpamcop, vps: false, en: true }),
    );
    expect(dcRepEn).toContain('Abuse 1 · Mail notice 0');

    // ② Residential broadband + single SpamCop -> exempt policy_notice across EVERY surface
    const resSpamcop = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: residentialOffline,
      online: {
        source: 'Live DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        dnsblResults: [
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
          { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'clean' },
          {
            zoneId: 'spamcop',
            name: 'SpamCop',
            category: 'mail_policy',
            status: 'listed',
            codes: ['127.0.0.2'],
          },
        ],
        dnsblStats: { applicable: 3, succeeded: 3, listed: 1, failed: 0 },
      },
    });
    expect(resSpamcop.flags.effectiveDnsblHits).toEqual([]);
    expect(
      resSpamcop.score.breakdown.some((b) => b.id === 'realtime_dnsbl_residential_notice'),
    ).toBe(true);
    expect(classifyListedDnsblZone(resSpamcop.dnsblResults![2], resSpamcop)).toBe('policy_notice');
    expect(summarizeLists(resSpamcop, true)).toMatchObject({
      abuseListed: 0,
      policyNoticeCount: 1,
      answered: 3,
    });
    const resView = buildEnPurityView(toScan(resSpamcop), resSpamcop, { maskIp: true });
    expect(resView.dnsblRows.find((r) => r.zoneId === 'spamcop')).toMatchObject({
      statusLabel: 'Policy Notice',
      tone: 'neutral',
    });
    expect(resView.dnsblSummary).toBe(
      '3 applicable · 3 succeeded · 0 listed · 1 policy notice · 0 failed',
    );
    const resMd = buildEnMarkdownReport(resView, toScan(resSpamcop), resSpamcop);
    expect(resMd).toContain(
      '| **Blacklists** | 3 applicable · 3 succeeded · 0 listed · 1 policy notice · 0 failed |',
    );
    expect(resMd).not.toContain('1 listed');
    expect(resMd).not.toMatch(HAN_OR_CJK_RE);
    const resFraudHtml = renderToStaticMarkup(
      createElement(FraudScoreView, { report: resSpamcop, maskIp: true }),
    );
    const resFraudPre = resFraudHtml.split('<pre>')[1].split('</pre>')[0];
    expect(resFraudHtml).toContain('0 listed · 1 policy notice · 3 live answered');
    expect(resFraudHtml).toContain('exempt mail-policy notice present (+0 risk penalty)');
    expect(resFraudHtml).not.toContain('Spamhaus PBL dynamic mail-policy notice');
    expect(resFraudPre).toContain(
      'Blacklists: 3 live answered, 0 listed, 1 policy notice, 0 failed, 0 offline listed',
    );
    expect(resFraudHtml).not.toMatch(HAN_OR_CJK_RE);
    const resRepEn = renderToStaticMarkup(
      createElement(Reputation, { report: resSpamcop, vps: false, en: true }),
    );
    expect(resRepEn).toContain('Abuse 0 · Mail notice 1');
    expect(resRepEn).toContain('Mail policy notice only');

    // ③ Residential broadband + double mail policy (SpamCop + UCEPROTECT) -> 2 scored abuse hits
    const resDoubleMail = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: residentialOffline,
      online: {
        source: 'Live DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        dnsblResults: [
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
          {
            zoneId: 'spamcop',
            name: 'SpamCop',
            category: 'mail_policy',
            status: 'listed',
            codes: ['127.0.0.2'],
          },
          {
            zoneId: 'uceprotect',
            name: 'UCEPROTECT L1',
            category: 'mail_policy',
            status: 'listed',
            codes: ['127.0.0.2'],
          },
        ],
        dnsblStats: { applicable: 3, succeeded: 3, listed: 2, failed: 0 },
      },
    });
    expect(resDoubleMail.flags.effectiveDnsblHits).toEqual(['SpamCop', 'UCEPROTECT L1']);
    expect(summarizeLists(resDoubleMail, true)).toMatchObject({
      abuseListed: 2,
      policyNoticeCount: 0,
      answered: 3,
    });
    const doubleView = buildEnPurityView(toScan(resDoubleMail), resDoubleMail, { maskIp: true });
    expect(doubleView.dnsblRows.find((r) => r.zoneId === 'spamcop')?.statusLabel).toBe('Listed');
    expect(doubleView.dnsblRows.find((r) => r.zoneId === 'uceprotect')?.statusLabel).toBe('Listed');
    expect(doubleView.dnsblSummary).toBe('3 applicable · 3 succeeded · 2 listed · 0 failed');
    const doubleMd = buildEnMarkdownReport(doubleView, toScan(resDoubleMail), resDoubleMail);
    expect(doubleMd).toContain('| **Blacklists** | 3 applicable · 3 succeeded · 2 listed · 0 failed |');
    expect(doubleMd).not.toMatch(HAN_OR_CJK_RE);
    const doubleFraudHtml = renderToStaticMarkup(
      createElement(FraudScoreView, { report: resDoubleMail, maskIp: true }),
    );
    const doubleFraudPre = doubleFraudHtml.split('<pre>')[1].split('</pre>')[0];
    expect(doubleFraudHtml).toContain('2 live listed · 0 offline · 3 answered');
    expect(doubleFraudPre).toContain(
      'Blacklists: 3 live answered, 2 listed, 0 failed, 0 offline listed',
    );
    expect(doubleFraudHtml).not.toMatch(HAN_OR_CJK_RE);
    const doubleRepZh = renderToStaticMarkup(
      createElement(Reputation, { report: resDoubleMail, vps: false, en: false }),
    );
    expect(doubleRepZh).toContain('风险 2 · 邮件提示 0');
    const doubleRepEn = renderToStaticMarkup(
      createElement(Reputation, { report: resDoubleMail, vps: false, en: true }),
    );
    expect(doubleRepEn).toContain('Abuse 2 · Mail notice 0');

    // ④ Spamhaus ZEN mixed 127.0.0.4 (XBL) + 127.0.0.11 (PBL) -> 1 scored abuse hit with XBL explanation first
    const zenMixed = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: residentialOffline,
      online: {
        source: 'Live DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        dnsblResults: [
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
          { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'clean' },
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'policy_info',
            status: 'listed',
            codes: ['127.0.0.4', '127.0.0.11'],
          },
        ],
        dnsblStats: { applicable: 3, succeeded: 3, listed: 1, failed: 0 },
      },
    });
    expect(zenMixed.flags.effectiveDnsblHits).toEqual(['Spamhaus ZEN']);
    expect(classifyListedDnsblZone(zenMixed.dnsblResults![2], zenMixed)).toBe('abuse');
    expect(summarizeLists(zenMixed, true)).toMatchObject({
      abuseListed: 1,
      policyNoticeCount: 0,
      answered: 3,
    });
    const zenMeaning = formatDnsblMeaningEn(zenMixed.dnsblResults![2], { scored: true }) ?? '';
    expect(zenMeaning).toMatch(/^Spamhaus XBL/);
    expect(zenMeaning).toContain('127.0.0.4');
    expect(zenMeaning).toContain('scored');
    expect(zenMeaning).toContain('PBL notice also present');
    expect(zenMeaning).not.toContain('zero penalty');

    const zenView = buildEnPurityView(toScan(zenMixed), zenMixed, { maskIp: true });
    const zenRow = zenView.dnsblRows.find((r) => r.zoneId === 'spamhaus_zen');
    expect(zenRow?.statusLabel).toBe('Listed');
    expect(zenRow?.tone).toBe('bad');
    expect(zenRow?.meaning).toMatch(/^Spamhaus XBL/);
    expect(zenRow?.meaning).not.toContain('zero penalty');
    expect(zenView.dnsblSummary).toBe('3 applicable · 3 succeeded · 1 listed · 0 failed');
    const zenMd = buildEnMarkdownReport(zenView, toScan(zenMixed), zenMixed);
    expect(zenMd).toContain('| **Blacklists** | 3 applicable · 3 succeeded · 1 listed · 0 failed |');
    expect(zenMd).not.toContain('0 listed');
    expect(zenMd).not.toMatch(HAN_OR_CJK_RE);
    const zenFraudHtml = renderToStaticMarkup(
      createElement(FraudScoreView, { report: zenMixed, maskIp: true }),
    );
    const zenFraudPre = zenFraudHtml.split('<pre>')[1].split('</pre>')[0];
    expect(zenFraudHtml).toContain('1 live listed · 0 offline · 3 answered');
    expect(zenFraudHtml).not.toContain('Spamhaus PBL dynamic mail-policy notice');
    expect(zenFraudPre).toContain(
      'Blacklists: 3 live answered, 1 listed, 0 failed, 0 offline listed',
    );
    expect(zenFraudHtml).not.toMatch(HAN_OR_CJK_RE);
    const zenRepZh = renderToStaticMarkup(
      createElement(Reputation, { report: zenMixed, vps: false, en: false }),
    );
    expect(zenRepZh).toContain('风险 1 · 邮件提示 0');
    const zenRepEn = renderToStaticMarkup(
      createElement(Reputation, { report: zenMixed, vps: false, en: true }),
    );
    expect(zenRepEn).toContain('Abuse 1 · Mail notice 0');
    expect(zenRepEn).toContain('Spamhaus XBL');
    expect(zenRepEn).not.toContain('zero penalty');

    // ⑤ Anycast ZEN .4 (pure XBL) and .4+.11 (mixed) -> exempt infrastructure notice, NEVER "scored", pure .4 NEVER "PBL"
    const anycastOffline: OfflineLookupResult = {
      ...datacenterOffline,
      asn: {
        ...datacenterOffline.asn,
        asn: 13335,
        org: 'Cloudflare, Inc.',
        category: 'hosting',
        handle: 'CLOUDFLARE-13335',
      },
      cloud: {
        matched: true,
        provider: 'Cloudflare',
        isDatacenter: true,
        isCdnEdge: true,
        isRelay: false,
        isVpn: false,
        isWarp: false,
      },
    };
    for (const zenCodes of [['127.0.0.4'], ['127.0.0.4', '127.0.0.11']] as const) {
      const anycastZen = evaluateIpReport({
        parsed: parseIp('1.1.1.1')!,
        offline: anycastOffline,
        online: {
          source: 'Live DNSBL',
          fetchedAt: '2026-12-25T00:00:00Z',
          dnsblResults: [
            { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
            { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'clean' },
            {
              zoneId: 'spamhaus_zen',
              name: 'Spamhaus ZEN',
              category: 'proxy_abuse',
              status: 'listed',
              codes: [...zenCodes],
            },
          ],
          dnsblStats: { applicable: 3, succeeded: 3, listed: 1, failed: 0 },
        },
      });
      expect(anycastZen.flags.infrastructureKind).toBe('public_dns');
      expect(anycastZen.flags.effectiveDnsblHits).toEqual([]);
      expect(classifyListedDnsblZone(anycastZen.dnsblResults![2], anycastZen)).toBe(
        'policy_notice',
      );
      expect(resolveExemptNoticeKind(anycastZen.dnsblResults![2], anycastZen)).toBe(
        'infrastructure',
      );

      const anyView = buildEnPurityView(toScan(anycastZen), anycastZen, { maskIp: true });
      const anyRow = anyView.dnsblRows.find((r) => r.zoneId === 'spamhaus_zen');
      expect(anyRow?.statusLabel).toBe('Policy Notice');
      expect(anyRow?.meaning).toContain('not scored on Anycast / shared infrastructure');
      expect(anyRow?.meaning).not.toMatch(/;\s*scored\b/i);
      const anyMd = buildEnMarkdownReport(anyView, toScan(anycastZen), anycastZen);
      expect(anyMd).toContain(
        '| **Blacklists** | 3 applicable · 3 succeeded · 0 listed · 1 policy notice · 0 failed |',
      );
      expect(anyMd).not.toMatch(/;\s*scored\b/i);
      expect(anyMd).not.toMatch(HAN_OR_CJK_RE);

      const anyFraud = renderToStaticMarkup(
        createElement(FraudScoreView, { report: anycastZen, maskIp: true }),
      );
      expect(anyFraud).toContain('0 listed · 1 policy notice · 3 live answered');
      expect(anyFraud).toContain('Anycast infrastructure notice');
      expect(anyFraud).not.toMatch(/;\s*scored\b/i);
      expect(anyFraud).not.toMatch(HAN_OR_CJK_RE);

      const anyRepZh = renderToStaticMarkup(
        createElement(Reputation, { report: anycastZen, vps: false, en: false }),
      );
      expect(anyRepZh).toContain('基础设施出口豁免提示');
      expect(anyRepZh).not.toContain('仅邮件策略提示');
      expect(anyRepZh).not.toContain('SMTP');

      const anyRepEn = renderToStaticMarkup(
        createElement(Reputation, { report: anycastZen, vps: false, en: true }),
      );
      expect(anyRepEn).toContain('Anycast / shared infrastructure notice (+0 risk penalty)');
      expect(anyRepEn).not.toMatch(/;\s*scored\b/i);
      expect(anyRepEn).not.toContain('SMTP');
      expect(anyRepEn).not.toMatch(HAN_OR_CJK_RE);

      if (zenCodes.length === 1) {
        expect(anyRow?.meaning).not.toContain('PBL');
        expect(anyMd).not.toContain('PBL');
        expect(anyFraud).not.toContain('PBL');
        expect(anyRepEn).not.toContain('PBL');
        expect(anyRepZh).not.toContain('PBL');
      }
    }

    // ⑥ Mobile CGNAT + DroneBL 127.0.0.8 -> shared_mobile exempt notice, ZERO mail-policy / SMTP copy across all surfaces
    const mobileCgnatOffline: OfflineLookupResult = {
      ...residentialOffline,
      asn: {
        ...residentialOffline.asn,
        asn: 21928,
        org: 'T-Mobile USA, Inc.',
        category: 'isp',
        networkRole: 'cgnat',
        handle: 'TMOBILE-21928',
      },
    };
    const mobileDrone = evaluateIpReport({
      parsed: parseIp('172.58.40.10')!,
      offline: mobileCgnatOffline,
      online: {
        source: 'Live DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        dnsblResults: [
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
          { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'clean' },
          {
            zoneId: 'dronebl',
            name: 'DroneBL',
            category: 'proxy_abuse',
            status: 'listed',
            codes: ['127.0.0.8'],
          },
        ],
        dnsblStats: { applicable: 3, succeeded: 3, listed: 1, failed: 0 },
      },
    });
    expect(mobileDrone.flags.effectiveDnsblHits).toEqual([]);
    expect(
      mobileDrone.score.breakdown.some((b) => b.id === 'realtime_dnsbl_mobile_dronebl_notice'),
    ).toBe(true);
    expect(classifyListedDnsblZone(mobileDrone.dnsblResults![2], mobileDrone)).toBe(
      'policy_notice',
    );
    expect(resolveExemptNoticeKind(mobileDrone.dnsblResults![2], mobileDrone)).toBe(
      'shared_mobile',
    );

    const mobView = buildEnPurityView(toScan(mobileDrone), mobileDrone, { maskIp: true });
    const mobRow = mobView.dnsblRows.find((r) => r.zoneId === 'dronebl');
    expect(mobRow?.statusLabel).toBe('Policy Notice');
    expect(mobRow?.meaning).toContain('not scored on shared mobile / CGNAT exit, +0 penalty');
    expect(mobRow?.meaning).not.toMatch(/mail-policy|SMTP/i);
    const mobMd = buildEnMarkdownReport(mobView, toScan(mobileDrone), mobileDrone);
    expect(mobMd).toContain(
      '| **Blacklists** | 3 applicable · 3 succeeded · 0 listed · 1 policy notice · 0 failed |',
    );
    expect(mobMd).not.toMatch(/exempt mail-policy|SMTP/i);
    expect(mobMd).not.toMatch(HAN_OR_CJK_RE);

    const mobFraud = renderToStaticMarkup(
      createElement(FraudScoreView, { report: mobileDrone, maskIp: true }),
    );
    expect(mobFraud).toContain('Shared mobile / CGNAT exit notice present (+0 risk penalty).');
    expect(mobFraud).not.toMatch(/exempt mail-policy|SMTP|Spamhaus PBL/i);
    expect(mobFraud).not.toMatch(HAN_OR_CJK_RE);

    const mobRepZh = renderToStaticMarkup(
      createElement(Reputation, { report: mobileDrone, vps: false, en: false }),
    );
    expect(mobRepZh).toContain('共享移动/CGNAT 出口豁免提示（不计入扣分）');
    expect(mobRepZh).not.toContain('邮件策略');
    expect(mobRepZh).not.toContain('SMTP');

    const mobRepEn = renderToStaticMarkup(
      createElement(Reputation, { report: mobileDrone, vps: false, en: true }),
    );
    expect(mobRepEn).toContain('Shared mobile / CGNAT exit notice (+0 risk penalty)');
    expect(mobRepEn).not.toMatch(/mail-policy|Mail policy|SMTP/i);
    expect(mobRepEn).not.toMatch(HAN_OR_CJK_RE);

    // ⑦ ZEN mixed unknown code 127.0.0.11 + 127.0.0.99 must NOT be classified as pure PBL
    const zenMixedUnknown = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: residentialOffline,
      online: {
        source: 'Live DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        dnsblResults: [
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'policy_info',
            status: 'listed',
            codes: ['127.0.0.11', '127.0.0.99'],
          },
        ],
        dnsblStats: { applicable: 2, succeeded: 2, listed: 1, failed: 0 },
      },
    });
    expect(resolveExemptNoticeKind(zenMixedUnknown.dnsblResults![1], zenMixedUnknown)).toBe(
      'other',
    );
    const mixedUnknownMeaning =
      formatDnsblMeaningEn(zenMixedUnknown.dnsblResults![1], {
        scored: false,
        exemptKind: 'other',
      }) ?? '';
    expect(mixedUnknownMeaning).toContain('127.0.0.99');
    expect(mixedUnknownMeaning).not.toMatch(/^Spamhaus PBL/);
    expect(mixedUnknownMeaning).not.toContain('zero penalty');
    const mixedUnknownFraud = renderToStaticMarkup(
      createElement(FraudScoreView, { report: zenMixedUnknown, maskIp: true }),
    );
    expect(mixedUnknownFraud).toContain('non-scored DNSBL notice present (+0 risk penalty)');
    expect(mixedUnknownFraud).not.toContain('Spamhaus PBL dynamic mail-policy notice');

    const mixedUnknownRepZh = renderToStaticMarkup(
      createElement(Reputation, { report: zenMixedUnknown, vps: false, en: false }),
    );
    expect(mixedUnknownRepZh).toContain('含未知或混合返回码的未计分记录（不计入扣分）');
    expect(mixedUnknownRepZh).not.toContain('共享');

    const mixedUnknownRepEn = renderToStaticMarkup(
      createElement(Reputation, { report: zenMixedUnknown, vps: false, en: true }),
    );
    expect(mixedUnknownRepEn).toContain(
      'Unrecognized or mixed non-scored DNSBL return code (+0 risk penalty).',
    );
    expect(mixedUnknownRepEn).not.toContain('shared or infrastructure');
    expect(mixedUnknownRepEn).not.toMatch(HAN_OR_CJK_RE);

    // ⑧ Mobile access IP with single SpamCop (and mobile IP with BOTH SpamCop + DroneBL .8):
    // SpamCop must map to residential_mail while DroneBL maps to shared_mobile (per-zone alignment with engine.ts)
    const mobileSingleSpamcop = evaluateIpReport({
      parsed: parseIp('172.58.40.10')!,
      offline: mobileCgnatOffline,
      online: {
        source: 'Live DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        dnsblResults: [
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
          {
            zoneId: 'spamcop',
            name: 'SpamCop',
            category: 'mail_policy',
            status: 'listed',
            codes: ['127.0.0.2'],
          },
        ],
        dnsblStats: { applicable: 2, succeeded: 2, listed: 1, failed: 0 },
      },
    });
    expect(mobileSingleSpamcop.flags.effectiveDnsblHits).toEqual([]);
    expect(
      mobileSingleSpamcop.score.breakdown.some(
        (b) => b.id === 'realtime_dnsbl_residential_notice',
      ),
    ).toBe(true);
    expect(
      resolveExemptNoticeKind(mobileSingleSpamcop.dnsblResults![1], mobileSingleSpamcop),
    ).toBe('residential_mail');

    const mobileBoth = evaluateIpReport({
      parsed: parseIp('172.58.40.10')!,
      offline: mobileCgnatOffline,
      online: {
        source: 'Live DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        dnsblResults: [
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'clean' },
          {
            zoneId: 'spamcop',
            name: 'SpamCop',
            category: 'mail_policy',
            status: 'listed',
            codes: ['127.0.0.2'],
          },
          {
            zoneId: 'dronebl',
            name: 'DroneBL',
            category: 'proxy_abuse',
            status: 'listed',
            codes: ['127.0.0.8'],
          },
        ],
        dnsblStats: { applicable: 3, succeeded: 3, listed: 2, failed: 0 },
      },
    });
    expect(mobileBoth.flags.effectiveDnsblHits).toEqual([]);
    expect(
      mobileBoth.score.breakdown.some((b) => b.id === 'realtime_dnsbl_residential_notice'),
    ).toBe(true);
    expect(
      mobileBoth.score.breakdown.some((b) => b.id === 'realtime_dnsbl_mobile_dronebl_notice'),
    ).toBe(true);
    expect(resolveExemptNoticeKind(mobileBoth.dnsblResults![1], mobileBoth)).toBe(
      'residential_mail',
    );
    expect(resolveExemptNoticeKind(mobileBoth.dnsblResults![2], mobileBoth)).toBe('shared_mobile');

    const mobileBothView = buildEnPurityView(toScan(mobileBoth), mobileBoth, { maskIp: true });
    expect(mobileBothView.dnsblRows.find((r) => r.zoneId === 'spamcop')?.meaning).toContain(
      'exempt single mail-policy notice on ISP access range',
    );
    expect(mobileBothView.dnsblRows.find((r) => r.zoneId === 'dronebl')?.meaning).toContain(
      'not scored on shared mobile / CGNAT exit, +0 penalty',
    );
    const mobileBothRepZh = renderToStaticMarkup(
      createElement(Reputation, { report: mobileBoth, vps: false, en: false }),
    );
    expect(mobileBothRepZh).toContain('邮件提示 · 实时');
    expect(mobileBothRepZh).toContain('共享出口 · 实时');
    const mobileBothRepEn = renderToStaticMarkup(
      createElement(Reputation, { report: mobileBoth, vps: false, en: true }),
    );
    expect(mobileBothRepEn).toContain('Mail notice · Live');
    expect(mobileBothRepEn).toContain('Shared exit · Live');
    expect(mobileBothRepEn).not.toMatch(HAN_OR_CJK_RE);
  });

  it('maps English workbench resolve-target HTTP errors and Chinese scan errors to zero-Han English copy', () => {
    const err404 = formatEnTargetResolveError(
      404,
      '未解析到该域名的公网 A / AAAA 记录',
      'missing.example',
    );
    expect(err404).toContain('No public A or AAAA DNS records');
    expect(err404).toContain('missing.example');
    expect(err404).not.toMatch(HAN_OR_CJK_RE);

    const err429 = formatEnTargetResolveError(
      429,
      '域名解析请求过于频繁（每分钟最多 20 次），请稍后再试',
      'example.com',
    );
    expect(err429).toMatch(/too many/i);
    expect(err429).not.toMatch(HAN_OR_CJK_RE);

    const err502 = formatEnTargetResolveError(
      502,
      '域名 DoH 解析超时或暂时不可用，请稍后重试',
      'example.com',
    );
    expect(err502).toMatch(/timed out|temporarily unavailable/i);
    expect(err502).not.toMatch(HAN_OR_CJK_RE);

    const err504 = formatEnTargetResolveError(504, '上游网关超时', 'example.com');
    expect(err504).toMatch(/timed out|temporarily unavailable/i);
    expect(err504).not.toMatch(HAN_OR_CJK_RE);

    const errPrivate422 = formatEnTargetResolveError(
      422,
      '该域名仅解析到内网或保留地址，已拦截',
      'intranet.example',
    );
    expect(errPrivate422).toMatch(/private or reserved/i);
    expect(errPrivate422).toContain('intranet.example');
    expect(errPrivate422).not.toMatch(HAN_OR_CJK_RE);

    const errPrivate400 = formatEnTargetResolveError(
      400,
      '不支持查询内网地址 192.168.1.1',
      'localhost',
    );
    expect(errPrivate400).toMatch(/private or reserved/i);
    expect(errPrivate400).not.toMatch(HAN_OR_CJK_RE);

    const errHanHost = formatEnTargetResolveError(404, '解析失败', '㐀测试.example');
    expect(errHanHost).not.toMatch(HAN_OR_CJK_RE);

    const scanSelfFail = formatEnScanError(
      '暂时未能识别公网出口 IP，请检查网络连接或直接输入指定 IP 查询。',
    );
    expect(scanSelfFail).toMatch(/public exit IP/i);
    expect(scanSelfFail).not.toMatch(HAN_OR_CJK_RE);

    const scan429 = formatEnScanError('请求过于频繁（HTTP 429），请稍后点击重试。');
    expect(scan429).toContain('HTTP 429');
    expect(scan429).not.toMatch(HAN_OR_CJK_RE);

    const scanTimeout = formatEnScanError('后端 IP 查询接口超时或返回异常，请稍后重试。');
    expect(scanTimeout).toMatch(/timed out|temporary error/i);
    expect(scanTimeout).not.toMatch(HAN_OR_CJK_RE);

    const scanPrivate = formatEnScanError('不支持查询内网保留地址 10.0.0.1');
    expect(scanPrivate).toMatch(/private or reserved/i);
    expect(scanPrivate).not.toMatch(HAN_OR_CJK_RE);

    const scanExtHan = formatEnScanError('㐀 未知内部异常');
    expect(scanExtHan).toMatch(/Network probe request failed/i);
    expect(scanExtHan).not.toMatch(HAN_OR_CJK_RE);
  });

  it('covers EN WebRTC noticeReason branches, EnClaude rejected notice privacy, Claude Code prompt mode sync, and promo client-name cleanup', () => {
    const baseReport = makeReport();
    const baseScan = (webrtc: FullScanState['webrtc']): FullScanState => ({
      mode: 'self',
      targetIp: null,
      phase: 'complete',
      progress: 100,
      whoami: null,
      ipReport: baseReport,
      egress: null,
      webrtc,
      dns: null,
      environment: null,
      platforms: { claude: null, chatgpt: null, gemini: null },
      suggestions: [],
      headline: '',
      historyDiff: null,
      feedbackToken: null,
      startedAt: baseReport.queriedAt,
      completedAt: baseReport.queriedAt,
    });

    const makeRtcProbe = (
      status: NonNullable<FullScanState['webrtc']>['status'],
      data: NonNullable<NonNullable<FullScanState['webrtc']>['data']>,
    ): NonNullable<FullScanState['webrtc']> => ({
      id: 'webrtc',
      name: 'WebRTC',
      status,
      conclusion: '',
      evidence: '',
      source: 'STUN',
      latencyMs: data.latencyMs,
      updatedAt: baseReport.queriedAt,
      data,
    });

    // 1. WebRTC noticeReason 3 branches
    const rtcGlobalMatchScan = baseScan(
      makeRtcProbe('notice', {
        status: 'notice',
        leakedIps: ['203.0.113.9'],
        globalStunIps: ['198.51.100.1'],
        chinaStunIps: ['203.0.113.9'],
        hasDomesticLeak: true,
        hasMdnsOnly: false,
        noticeReason: 'domestic_stun_with_global_match',
        unknownReason: null,
        candidates: [],
        conclusion: '',
        evidence: '',
        latencyMs: 120,
      }),
    );
    const evGlobalMatch = buildEnglishEvidenceList(
      buildFingerprintDossier(null, rtcGlobalMatchScan),
      null,
      rtcGlobalMatchScan,
    ).find((item) => item.id === 'webrtc');
    expect(evGlobalMatch?.value).toBe(
      'Regional STUN returned another public IP; global STUN matched the HTTP exit.',
    );
    expect(evGlobalMatch?.value).not.toContain('No public WebRTC candidate exposed');
    expect(evGlobalMatch?.detail).not.toMatch(HAN_OR_CJK_RE);

    const rtcNoGlobalScan = baseScan(
      makeRtcProbe('notice', {
        status: 'notice',
        leakedIps: ['203.0.113.9'],
        globalStunIps: [],
        chinaStunIps: ['203.0.113.9'],
        hasDomesticLeak: true,
        hasMdnsOnly: false,
        noticeReason: 'domestic_stun_no_global_response',
        unknownReason: null,
        candidates: [],
        conclusion: '',
        evidence: '',
        latencyMs: 120,
      }),
    );
    const evNoGlobal = buildEnglishEvidenceList(
      buildFingerprintDossier(null, rtcNoGlobalScan),
      null,
      rtcNoGlobalScan,
    ).find((item) => item.id === 'webrtc');
    expect(evNoGlobal?.value).toBe(
      'Regional STUN returned another public IP; global STUN did not reply.',
    );
    expect(evNoGlobal?.value).not.toContain('No public WebRTC candidate exposed');

    const rtcMdnsScan = baseScan(
      makeRtcProbe('unknown', {
        status: 'unknown',
        leakedIps: [],
        globalStunIps: [],
        chinaStunIps: [],
        hasDomesticLeak: false,
        hasMdnsOnly: true,
        noticeReason: null,
        unknownReason: 'mdns_only',
        candidates: [],
        conclusion: '',
        evidence: '',
        latencyMs: 80,
      }),
    );
    const evMdns = buildEnglishEvidenceList(
      buildFingerprintDossier(null, rtcMdnsScan),
      null,
      rtcMdnsScan,
    ).find((item) => item.id === 'webrtc');
    expect(evMdns?.value).toBe('No public WebRTC candidate exposed (mDNS or blocked).');

    // 1b. protocol_family_mismatch takes precedence even when paired with critical or hasDomesticLeak
    for (const [status, hasDomesticLeak] of [
      ['critical', false],
      ['notice', true],
    ] as const) {
      const rtcMismatchScan = baseScan(
        makeRtcProbe(status, {
          status,
          leakedIps: ['2606:4700::1'],
          globalStunIps: status === 'critical' ? ['2606:4700::1'] : [],
          chinaStunIps: hasDomesticLeak ? ['240e::1'] : [],
          hasDomesticLeak,
          hasMdnsOnly: false,
          noticeReason: 'protocol_family_mismatch',
          unknownReason: null,
          protocolFamilyMismatch: true,
          candidates: [],
          conclusion: '',
          evidence: '',
          latencyMs: 90,
        }),
      );
      const evMismatch = buildEnglishEvidenceList(
        buildFingerprintDossier(null, rtcMismatchScan),
        null,
        rtcMismatchScan,
      ).find((item) => item.id === 'webrtc');
      expect(evMismatch?.value).toBe(
        'Different IP families (HTTP IPv4 vs WebRTC IPv6); direct comparison is inconclusive.',
      );
      expect(evMismatch?.detail).toBe(
        'Different IP families (HTTP IPv4 vs WebRTC IPv6); direct comparison is inconclusive.',
      );
      expect(evMismatch?.value).not.toContain('same-family');
      expect(evMismatch?.value).not.toContain('another public IP');
      expect(evMismatch?.state).toBe('neu');
    }

    // 2. EnClaude rejected lookup banner: no raw IP, no ?ip= link, no "Inspect unsupported", 0 Han
    const rejectedHtml = renderToStaticMarkup(createElement(RejectedLookupNotice));
    expect(rejectedHtml).toContain('This page checks your current connection only.');
    expect(rejectedHtml).toContain('href="/en"');
    expect(rejectedHtml).toContain('Open IP Purity Lookup →');
    expect(rejectedHtml).not.toContain('?ip=');
    expect(rejectedHtml).not.toContain('unsupported');
    expect(rejectedHtml).not.toMatch(HAN_OR_CJK_RE);

    // 3. EN Claude Code prompt strictly syncs with simple (silent -o /dev/null) / deep(unix) / deep(powershell) / ipqc-cli
    const cmds = buildEnTerminalDeepCommands('https://ipqc.cc', 'tok12345');
    const simplePrompt = buildEnClaudeCodePrompt(cmds, 'simple', 'unix');
    expect(simplePrompt).toContain('-o /dev/null');
    expect(simplePrompt).toContain('https://ipqc.cc/api/cli-text?lang=en&t=tok12345');
    expect(simplePrompt).toContain('IPQC check submitted.');
    expect(simplePrompt).not.toContain('api.anthropic.com');
    expect(simplePrompt).not.toContain('printenv');
    expect(simplePrompt).not.toContain('Invoke-WebRequest');
    expect(simplePrompt).not.toMatch(HAN_OR_CJK_RE);

    const unixPrompt = buildEnClaudeCodePrompt(cmds, 'deep', 'unix');
    expect(unixPrompt).toContain(cmds.unix);
    expect(unixPrompt).not.toContain('Invoke-WebRequest');
    expect(unixPrompt).not.toContain(cmds.simpleCurl);
    expect(unixPrompt).not.toMatch(HAN_OR_CJK_RE);

    const psPrompt = buildEnClaudeCodePrompt(cmds, 'deep', 'powershell');
    expect(psPrompt).toContain(cmds.powershell);
    expect(psPrompt).toContain('Invoke-WebRequest');
    expect(psPrompt).not.toContain('printenv');
    expect(psPrompt).not.toContain(cmds.simpleCurl);
    expect(psPrompt).not.toMatch(HAN_OR_CJK_RE);

    const cliPrompt = buildEnClaudeCodePrompt(cmds, 'ipqc-cli', 'unix');
    expect(cliPrompt).toContain(cmds.ipqcCli);
    expect(cliPrompt).not.toContain('printenv');
    expect(cliPrompt).not.toContain('Invoke-WebRequest');
    expect(cliPrompt).not.toMatch(HAN_OR_CJK_RE);

    // 3b. EN Claude region distinction: US or unknown country + API restricted must NOT say "Exit located in unsupported region" or "Every request is rejected"
    for (const refCountry of ['US', null] as const) {
      const refReport = makeReport({
        geo: {
          primary: {
            source: 'dbip',
            countryCode: refCountry,
            countryName: refCountry === 'US' ? '美国' : '未知',
          },
          sources: [],
          sourceCount: refCountry ? 1 : 0,
          discrepancyLevel: 'none',
          hasDiscrepancy: false,
        },
      });
      const restrictedVerdict = {
        platform: 'claude' as const,
        name: 'Claude' as const,
        status: 'unsupported' as const,
        label: '地区不支持' as const,
        disclaimer: 'test',
        snapshotDate: '2026-04-01',
        seenCountry: refCountry,
        seenIp: refReport.ip,
        inSupportedList: refCountry === 'US' ? true : null,
        evidenceBasis: 'live-api' as const,
        apiProbeStatus: 'restricted' as const,
        apiHttpStatus: 403,
        endpoints: [
          {
            id: 'claude-api',
            label: 'api.anthropic.com',
            host: 'api.anthropic.com',
            role: 'API Endpoint',
            status: 'restricted' as const,
            reachable: true,
            latencyMs: 95,
            httpStatus: 403,
            country: refCountry,
            ip: refReport.ip,
            colo: 'SJC',
            detail: 'HTTP 403 regional restriction',
          },
        ],
        reasons: ['API returned regional restriction'],
        evidence: 'HTTP 403 regional restriction',
        source: 'live-api',
        latencyMs: 95,
      };
      const assessment = evaluateAiEnvironmentRisk({
        platform: 'claude',
        mode: 'self',
        ipReport: refReport,
        verdict: restrictedVerdict,
      });
      const enClaudeVm = buildEnClaudeViewModel(
        {
          assessment,
          report: refReport,
          verdict: restrictedVerdict,
          maskIp: true,
        },
        restrictedVerdict,
        refReport,
        null,
        null,
        null,
        true,
        refReport.queriedAt,
      );
      const vmJson = JSON.stringify(enClaudeVm);
      expect(vmJson).toContain(
        'API returned a regional restriction (reference region not listed as restricted or unknown)',
      );
      expect(vmJson).not.toContain('Exit located in unsupported region');
      expect(vmJson).not.toContain('Every request is rejected');
      expect(vmJson).not.toMatch(HAN_OR_CJK_RE);
    }

    // 4. Promo scenarios contain zero proxy-client software names
    for (const page of [
      'home',
      'claude',
      'dns_leak_test',
      'ip_outbound_test',
      'residential_ip_check',
    ] as const) {
      for (const cleanAngle of ['price', 'dedicated'] as const) {
        const copy = resolveIpsteadyScenarioCopy(
          { page, mode: 'self', report: baseReport },
          { cleanAngle },
        );
        const allText = `${copy.headline} ${copy.body} ${copy.compactBody} ${copy.cta} ${copy.compactCta}`;
        expect(allText).not.toMatch(/小火箭|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box/i);
      }
    }
  });
});
