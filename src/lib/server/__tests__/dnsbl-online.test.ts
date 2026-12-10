import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseIp } from '@/lib/datasets/ip-utils';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import { evaluateAiEnvironmentRisk, evaluateIpReport } from '@/lib/scoring';
import {
  DNSBL_RULES_TABLE,
  DNSBL_ZONES_META,
  resolveDnsblZoneRules,
} from '@/lib/scoring/rules-metadata';
import {
  DNSBL_PARSER_VERSION,
  DNSBL_ZONES,
  fetchCompliantOnlineSignals,
  queryDnsblViaDoh,
  resetDnsblBackoffState,
} from '@/lib/server/online-sources';

function makeOffline(overrides: Partial<OfflineLookupResult> = {}): OfflineLookupResult {
  return {
    datasetsLoaded: true,
    builtAt: '2026-12-10T00:00:00Z',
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
      ...overrides.asn,
    },
    geo: {
      countryCode: 'US',
      region: 'California',
      city: 'San Jose',
      source: 'DB-IP Lite',
      ...overrides.geo,
    },
    secondaryGeoCountry:
      'secondaryGeoCountry' in overrides ? overrides.secondaryGeoCountry! : 'US',
    registeredCountry:
      'registeredCountry' in overrides ? overrides.registeredCountry! : 'US',
    risk: {
      ipsumHits: 0,
      inBitwire: false,
      inBitwireInbound: false,
      isTorExit: false,
      isBotProxy: false,
      inSpamhausDrop: false,
      ...overrides.risk,
    },
    neighbor24: {
      cidr24: '73.158.20.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ...overrides.neighbor24,
    },
    cloud: {
      matched: false,
      provider: null,
      isDatacenter: false,
      isCdnEdge: false,
      isRelay: false,
      isVpn: false,
      ...overrides.cloud,
    },
  };
}

interface DohMockReply {
  ok?: boolean;
  status?: number;
  body?: unknown;
  throwErr?: Error;
}

function mockDohFetch(handler: (zone: string, url: string) => DohMockReply) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsedUrl = new URL(url);
    const qname = parsedUrl.searchParams.get('name') ?? '';
    const matchedZone =
      DNSBL_ZONES.find((z) => qname.endsWith(`.${z.zone}`))?.zone ?? qname;
    const reply = handler(matchedZone, url);
    if (reply.throwErr) {
      throw reply.throwErr;
    }
    const status = reply.status ?? 200;
    const ok = reply.ok ?? (status >= 200 && status < 300);
    return {
      ok,
      status,
      json: async () => reply.body,
    } as Response;
  });
}

describe('DNSBL 9-zone metadata & DoH strict parser (v2)', () => {
  beforeEach(() => {
    resetDnsblBackoffState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    resetDnsblBackoffState();
  });

  it('exposes DNSBL_PARSER_VERSION=2 and 9 compliant free zones without prohibited lists', () => {
    expect(DNSBL_PARSER_VERSION).toBe(2);
    expect(DNSBL_ZONES).toHaveLength(9);
    expect(DNSBL_ZONES_META).toHaveLength(9);

    const zonesText = DNSBL_ZONES.map((z) => `${z.id}:${z.zone}`).join(' ');
    expect(zonesText).toContain('bl.spamcop.net');
    expect(zonesText).toContain('b.barracudacentral.org');
    expect(zonesText).toContain('bl.blocklist.de');
    expect(zonesText).toContain('dnsbl-1.uceprotect.net');
    expect(zonesText).toContain('all.s5h.net');
    expect(zonesText).toContain('dnsbl.dronebl.org');
    expect(zonesText).toContain('bl.0spam.org');
    expect(zonesText).toContain('torexit.dan.me.uk');
    expect(zonesText).toContain('dnsbl.justspam.org');

    // 红线：严禁加入禁公共解析器或条款不合规列表
    for (const forbidden of [
      'spamhaus',
      'cbl',
      'spamrats',
      'wpbl',
      'manitu',
      'sorbs',
      'tornevall',
      'psbl',
      'mailspike',
    ]) {
      expect(zonesText.toLowerCase()).not.toContain(forbidden);
    }

    // 所有规则表项均不展示恶意代码分类
    expect(DNSBL_RULES_TABLE.every((r) => r.category !== ('malware' as string))).toBe(true);
  });

  it('parses NXDOMAIN (Status=3) as clean and multi-A records as listed with codes/meaning', async () => {
    const fetchMock = mockDohFetch((zone) => {
      if (zone === 'dnsbl.dronebl.org') {
        return {
          body: {
            Status: 0,
            Answer: [
              { type: 1, data: '127.0.0.8' },
              { type: 1, data: '127.0.0.3' },
            ],
          },
        };
      }
      if (zone === 'bl.blocklist.de') {
        return {
          body: {
            Status: 0,
            Answer: [
              { type: 1, data: '127.0.0.3' },
              { type: 1, data: '127.0.0.5' },
            ],
          },
        };
      }
      return { body: { Status: 3 } };
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await queryDnsblViaDoh('198.51.100.42');
    expect(res.parserVersion).toBe(2);
    expect(res.stats).toEqual({
      applicable: 9,
      succeeded: 9,
      listed: 2,
      failed: 0,
    });
    expect(res.checked).toBe(9);
    expect(res.hits).toEqual(['Blocklist.de', 'DroneBL']);

    const drone = res.results.find((r) => r.zoneId === 'dronebl');
    expect(drone?.status).toBe('listed');
    expect(drone?.codes).toEqual(['127.0.0.8', '127.0.0.3']);
    expect(drone?.code).toBe('127.0.0.8');
    expect(drone?.category).toBe('attack');
    expect(drone?.meaning).toContain('开放 SOCKS 代理');
    expect(drone?.meaning).toContain('IRC 僵尸肉鸡');

    const blocklist = res.results.find((r) => r.zoneId === 'blocklist_de');
    expect(blocklist?.status).toBe('listed');
    expect(blocklist?.codes).toEqual(['127.0.0.3', '127.0.0.5']);
    expect(blocklist?.category).toBe('attack');
  });

  it('strictly treats NODATA, SERVFAIL, REFUSED, 127.255.255.*, timeout, HTTP 429, and unknown 127.0.0.99 as non-clean failures', async () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';

    const fetchMock = mockDohFetch((zone) => {
      switch (zone) {
        case 'bl.spamcop.net':
          // NODATA: Status=0 无 A 记录
          return { body: { Status: 0, Answer: [] } };
        case 'b.barracudacentral.org':
          // SERVFAIL
          return { body: { Status: 2 } };
        case 'bl.blocklist.de':
          // DNS REFUSED
          return { body: { Status: 5 } };
        case 'dnsbl-1.uceprotect.net':
          // 127.255.255.* 查询受限码
          return { body: { Status: 0, Answer: [{ type: 1, data: '127.255.255.254' }] } };
        case 'all.s5h.net':
          // 未知返回码 127.0.0.99 — 绝不算干净！
          return { body: { Status: 0, Answer: [{ type: 1, data: '127.0.0.99' }] } };
        case 'dnsbl.dronebl.org':
          // HTTP 429
          return { ok: false, status: 429 };
        case 'bl.0spam.org':
          // 超时 AbortError
          return { throwErr: abortErr };
        case 'torexit.dan.me.uk':
          // 仅含非 127.x A 记录 -> error
          return { body: { Status: 0, Answer: [{ type: 1, data: '192.0.2.1' }] } };
        case 'dnsbl.justspam.org':
          // 正常 NXDOMAIN
          return { body: { Status: 3 } };
        default:
          return { body: { Status: 3 } };
      }
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await queryDnsblViaDoh('198.51.100.99');
    expect(res.stats).toEqual({
      applicable: 9,
      succeeded: 1,
      listed: 0,
      failed: 8,
    });
    expect(res.checked).toBe(1);
    expect(res.hits).toEqual([]);

    expect(res.results.find((r) => r.zoneId === 'spamcop')?.status).toBe('error');
    expect(res.results.find((r) => r.zoneId === 'barracuda')?.status).toBe('error');
    expect(res.results.find((r) => r.zoneId === 'blocklist_de')?.status).toBe('refused');
    expect(res.results.find((r) => r.zoneId === 'uceprotect')?.status).toBe('refused');
    const s5h = res.results.find((r) => r.zoneId === 's5h');
    expect(s5h?.status).toBe('error');
    expect(s5h?.code).toBe('127.0.0.99');
    expect(res.results.find((r) => r.zoneId === 'dronebl')?.status).toBe('error');
    expect(res.results.find((r) => r.zoneId === 'zerospam')?.status).toBe('error');
    expect(res.results.find((r) => r.zoneId === 'dan_torexit')?.status).toBe('error');
    expect(res.results.find((r) => r.zoneId === 'justspam')?.status).toBe('clean');
    expect(DNSBL_ZONES.find((z) => z.id === 'dan_torexit')?.ttlMs).toBe(30 * 60 * 1000);
    expect(DNSBL_ZONES.find((z) => z.id === 'spamcop')?.ttlMs).toBe(36 * 60 * 60 * 1000);
  });

  it('handles network rejection errors without marking zone clean', async () => {
    vi.stubGlobal(
      'fetch',
      mockDohFetch((zone) =>
        zone === 'bl.spamcop.net'
          ? { throwErr: new TypeError('fetch failed') }
          : { body: { Status: 3 } },
      ),
    );
    const res = await queryDnsblViaDoh('73.158.20.5');
    expect(res.results.find((r) => r.zoneId === 'spamcop')?.status).toBe('error');
    expect(res.stats).toEqual({ applicable: 9, succeeded: 8, listed: 0, failed: 1 });
    expect(res.checked).toBe(8);
  });

  it('applies 30s in-process backoff after consecutive HTTP 429 or zone refused responses', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));

    // 1. 连续 HTTP 429 触发 30 秒退避
    const fetch429 = mockDohFetch(() => ({ ok: false, status: 429 }));
    vi.stubGlobal('fetch', fetch429);

    await queryDnsblViaDoh('198.51.100.1');
    expect(fetch429).toHaveBeenCalledTimes(9);

    const duringBackoff = await queryDnsblViaDoh('198.51.100.2');
    // 30s 退避期间直接短路，不发 fetch
    expect(fetch429).toHaveBeenCalledTimes(9);
    expect(duringBackoff.stats.failed).toBe(9);
    expect(duringBackoff.checked).toBe(0);

    // 推进 31 秒后恢复查询
    vi.advanceTimersByTime(31_000);
    const fetchRecovered = mockDohFetch(() => ({ body: { Status: 3 } }));
    vi.stubGlobal('fetch', fetchRecovered);

    const afterBackoff = await queryDnsblViaDoh('198.51.100.3');
    expect(fetchRecovered).toHaveBeenCalledTimes(9);
    expect(afterBackoff.stats.succeeded).toBe(9);

    // 2. 单 zone 连续 127.255.255.* 拒绝仅对该 zone 退避 30 秒，其余 8 家正常查询
    resetDnsblBackoffState();
    const fetchZoneRefused = mockDohFetch((zone) =>
      zone === 'b.barracudacentral.org'
        ? { body: { Status: 0, Answer: [{ type: 1, data: '127.255.255.252' }] } }
        : { body: { Status: 3 } },
    );
    vi.stubGlobal('fetch', fetchZoneRefused);

    await queryDnsblViaDoh('198.51.100.4');
    await queryDnsblViaDoh('198.51.100.5');
    expect(fetchZoneRefused).toHaveBeenCalledTimes(18);

    const thirdCall = await queryDnsblViaDoh('198.51.100.6');
    // 仅查了其余 8 家，Barracuda 退避跳过
    expect(fetchZoneRefused).toHaveBeenCalledTimes(26);
    expect(thirdCall.results.find((r) => r.zoneId === 'barracuda')?.status).toBe('refused');
    expect(thirdCall.stats.succeeded).toBe(8);
  });

  it('marks all 9 zones unsupported for IPv6 without issuing DoH fetches', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const outcome = await fetchCompliantOnlineSignals('2606:4700:4700::1111', 6, {
      needGeo: false,
      needRisk: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(outcome.dnsblParserVersion).toBe(2);
    expect(outcome.dnsblHits).toEqual([]);
    expect(outcome.dnsblChecked).toBe(0);
    expect(outcome.dnsblStats).toEqual({
      applicable: 0,
      succeeded: 0,
      listed: 0,
      failed: 0,
    });
    expect(outcome.dnsblResults).toHaveLength(9);
    expect(outcome.dnsblResults.every((r) => r.status === 'unsupported')).toBe(true);
  });
});

describe('5.0 end-to-end replayable DNSBL + scoring + AI-risk scenarios', () => {
  beforeEach(() => {
    resetDnsblBackoffState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetDnsblBackoffState();
  });

  it('exempts single mail_policy hit (including new 0spam & JustSpam) on residential access network across engine & AI risk', async () => {
    for (const hitZone of ['bl.0spam.org', 'dnsbl.justspam.org'] as const) {
      resetDnsblBackoffState();
      vi.stubGlobal(
        'fetch',
        mockDohFetch((zone) =>
          zone === hitZone
            ? { body: { Status: 0, Answer: [{ type: 1, data: '127.0.0.2' }] } }
            : { body: { Status: 3 } },
        ),
      );

      const onlineSignals = await fetchCompliantOnlineSignals('73.158.20.5', 4, {
        needGeo: false,
        needRisk: true,
      });

      const report = evaluateIpReport({
        parsed: parseIp('73.158.20.5')!,
        offline: makeOffline(),
        online: {
          source: 'Cloudflare DoH DNSBL',
          fetchedAt: '2026-12-10T00:00:00Z',
          dnsblHits: onlineSignals.dnsblHits,
          dnsblChecked: onlineSignals.dnsblChecked,
          dnsblResults: onlineSignals.dnsblResults,
          dnsblStats: onlineSignals.dnsblStats,
          dnsblParserVersion: onlineSignals.dnsblParserVersion,
        },
      });

      expect(report.score.value).toBe(100);
      expect(report.score.appliedCap).toBeNull();
      expect(report.flags.isAbuser).toBe(false);
      expect(report.flags.effectiveDnsblHits).toEqual([]);
      expect(report.dnsblStats?.listed).toBe(1);
      expect(report.dnsblResults).toHaveLength(9);

      const aiRisk = evaluateAiEnvironmentRisk({
        platform: 'claude',
        mode: 'lookup',
        ipReport: report,
      });
      expect(aiRisk.factors.some((f) => f.id === 'blacklist_active')).toBe(false);
      expect(aiRisk.score).toBe(100);
    }
  });

  it('penalizes double mail_policy hits and mail_policy + attack hits without exemption', async () => {
    // 1. 双邮件策略命中 (0spam + JustSpam)
    vi.stubGlobal(
      'fetch',
      mockDohFetch((zone) =>
        zone === 'bl.0spam.org' || zone === 'dnsbl.justspam.org'
          ? { body: { Status: 0, Answer: [{ type: 1, data: '127.0.0.2' }] } }
          : { body: { Status: 3 } },
      ),
    );
    const doubleMailOnline = await fetchCompliantOnlineSignals('73.158.20.5', 4, {
      needGeo: false,
      needRisk: true,
    });
    const doubleMailReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblHits: doubleMailOnline.dnsblHits,
        dnsblChecked: doubleMailOnline.dnsblChecked,
        dnsblResults: doubleMailOnline.dnsblResults,
        dnsblStats: doubleMailOnline.dnsblStats,
      },
    });
    expect(doubleMailReport.flags.isAbuser).toBe(true);
    expect(doubleMailReport.flags.effectiveDnsblHits).toEqual(['0spam', 'JustSpam']);
    expect(doubleMailReport.score.value).toBe(48);
    expect(doubleMailReport.score.appliedCap?.cap).toBe(48);

    // 2. 邮件 + 攻击 (0spam + Blocklist.de)
    resetDnsblBackoffState();
    vi.stubGlobal(
      'fetch',
      mockDohFetch((zone) => {
        if (zone === 'bl.0spam.org') {
          return { body: { Status: 0, Answer: [{ type: 1, data: '127.0.0.2' }] } };
        }
        if (zone === 'bl.blocklist.de') {
          return { body: { Status: 0, Answer: [{ type: 1, data: '127.0.0.3' }] } };
        }
        return { body: { Status: 3 } };
      }),
    );
    const mailAttackOnline = await fetchCompliantOnlineSignals('73.158.20.5', 4, {
      needGeo: false,
      needRisk: true,
    });
    const mailAttackReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblHits: mailAttackOnline.dnsblHits,
        dnsblChecked: mailAttackOnline.dnsblChecked,
        dnsblResults: mailAttackOnline.dnsblResults,
        dnsblStats: mailAttackOnline.dnsblStats,
      },
    });
    expect(mailAttackReport.flags.isAbuser).toBe(true);
    expect(mailAttackReport.flags.effectiveDnsblHits).toEqual(['Blocklist.de', '0spam']);
    expect(mailAttackReport.score.value).toBe(48);

    const aiRisk = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: mailAttackReport,
    });
    expect(aiRisk.factors.some((f) => f.id === 'blacklist_active')).toBe(true);
    expect(aiRisk.score).toBeLessThanOrEqual(34);
  });

  it('deduplicates dan.me.uk Tor Exit with offline Tor list and never double-deducts', async () => {
    vi.stubGlobal(
      'fetch',
      mockDohFetch((zone) =>
        zone === 'torexit.dan.me.uk'
          ? { body: { Status: 0, Answer: [{ type: 1, data: '127.0.0.100' }] } }
          : { body: { Status: 3 } },
      ),
    );

    const onlineSignals = await fetchCompliantOnlineSignals('204.8.96.141', 4, {
      needGeo: false,
      needRisk: true,
    });

    // 1. 仅在线 dan_torexit 命中（离线名单未收录）
    const onlineOnlyTor = evaluateIpReport({
      parsed: parseIp('204.8.96.141')!,
      offline: makeOffline({ risk: { ipsumHits: 0, inBitwire: false, inBitwireInbound: false, isTorExit: false, isBotProxy: false, inSpamhausDrop: false } }),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblHits: onlineSignals.dnsblHits,
        dnsblChecked: onlineSignals.dnsblChecked,
        dnsblResults: onlineSignals.dnsblResults,
        dnsblStats: onlineSignals.dnsblStats,
      },
    });
    expect(onlineOnlyTor.flags.isTor).toBe(true);
    expect(onlineOnlyTor.score.value).toBe(30);
    expect(onlineOnlyTor.score.breakdown.filter((b) => b.id === 'tor_exit')).toHaveLength(1);
    expect(onlineOnlyTor.score.breakdown.some((b) => b.id === 'realtime_dnsbl')).toBe(false);
    expect(onlineOnlyTor.score.breakdown.find((b) => b.id === 'tor_exit')?.source).toContain(
      'dan.me.uk',
    );

    // 2. 离线与在线同时命中 Tor：严格去重，仅扣 1 次 -70 且仅 1 次 AI tor_exit
    const bothTor = evaluateIpReport({
      parsed: parseIp('204.8.96.141')!,
      offline: makeOffline({
        risk: {
          ipsumHits: 0,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: true,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
      }),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblHits: onlineSignals.dnsblHits,
        dnsblChecked: onlineSignals.dnsblChecked,
        dnsblResults: onlineSignals.dnsblResults,
        dnsblStats: onlineSignals.dnsblStats,
      },
    });
    expect(bothTor.score.value).toBe(30);
    expect(bothTor.score.breakdown.filter((b) => b.id === 'tor_exit')).toHaveLength(1);
    expect(bothTor.score.breakdown.some((b) => b.id === 'realtime_dnsbl')).toBe(false);
    expect(bothTor.score.breakdown.find((b) => b.id === 'tor_exit')?.source).toContain('SecOps');
    expect(bothTor.score.breakdown.find((b) => b.id === 'tor_exit')?.source).toContain('dan.me.uk');

    const aiRisk = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: bothTor,
    });
    expect(aiRisk.factors.some((f) => f.id === 'tor_exit')).toBe(true);
    expect(aiRisk.factors.some((f) => f.id === 'blacklist_active')).toBe(false);
  });

  it('differentiates DroneBL codes (proxy_abuse vs attack vs non-capping 12/15/17) and exempts mobile/CGNAT', async () => {
    // 1. 开放解析器 127.0.0.12 / 受损网关 127.0.0.15 / 实验性 botnet 127.0.0.17 不触发重度封顶
    for (const code of ['127.0.0.12', '127.0.0.15', '127.0.0.17'] as const) {
      resetDnsblBackoffState();
      vi.stubGlobal(
        'fetch',
        mockDohFetch((zone) =>
          zone === 'dnsbl.dronebl.org'
            ? { body: { Status: 0, Answer: [{ type: 1, data: code }] } }
            : { body: { Status: 3 } },
        ),
      );

      const onlineSignals = await fetchCompliantOnlineSignals('73.158.20.5', 4, {
        needGeo: false,
        needRisk: true,
      });
      const report = evaluateIpReport({
        parsed: parseIp('73.158.20.5')!,
        offline: makeOffline(),
        online: {
          source: 'Cloudflare DoH DNSBL',
          fetchedAt: '2026-12-10T00:00:00Z',
          dnsblHits: onlineSignals.dnsblHits,
          dnsblChecked: onlineSignals.dnsblChecked,
          dnsblResults: onlineSignals.dnsblResults,
          dnsblStats: onlineSignals.dnsblStats,
        },
      });

      expect(report.score.appliedCap).toBeNull();
      expect(report.score.value!).toBeGreaterThanOrEqual(95);
      expect(report.flags.isAbuser).toBe(false);
      const rule = resolveDnsblZoneRules('dronebl', [code]);
      expect(rule.canCap).toBe(false);
      expect(rule.includeInAiActiveBlacklist).toBe(false);

      const aiRisk = evaluateAiEnvironmentRisk({
        platform: 'claude',
        mode: 'lookup',
        ipReport: report,
      });
      expect(aiRisk.factors.some((f) => f.id === 'blacklist_active')).toBe(false);
    }

    // 2. 移动蜂窝/CGNAT 共享出口命中 DroneBL 127.0.0.8（开放代理）-> 0 分提示，不归责当前用户
    resetDnsblBackoffState();
    vi.stubGlobal(
      'fetch',
      mockDohFetch((zone) =>
        zone === 'dnsbl.dronebl.org'
          ? { body: { Status: 0, Answer: [{ type: 1, data: '127.0.0.8' }] } }
          : { body: { Status: 3 } },
      ),
    );
    const mobileOnline = await fetchCompliantOnlineSignals('172.58.100.50', 4, {
      needGeo: false,
      needRisk: true,
    });
    const mobileReport = evaluateIpReport({
      parsed: parseIp('172.58.100.50')!,
      offline: makeOffline({
        asn: {
          asn: 21928,
          org: 'T-Mobile USA, Inc.',
          country: 'US',
          category: 'isp',
          networkRole: 'cgnat',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 5_000_000,
          inAsnDrop: false,
        },
      }),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblHits: mobileOnline.dnsblHits,
        dnsblChecked: mobileOnline.dnsblChecked,
        dnsblResults: mobileOnline.dnsblResults,
        dnsblStats: mobileOnline.dnsblStats,
      },
    });
    expect(mobileReport.ipType).toBe('mobile');
    expect(mobileReport.score.value).toBe(94);
    expect(mobileReport.flags.isAbuser).toBe(false);
    expect(mobileReport.flags.effectiveDnsblHits).toEqual([]);
    expect(
      mobileReport.score.breakdown.some(
        (b) => b.id === 'realtime_dnsbl_mobile_dronebl_notice' && b.delta === 0,
      ),
    ).toBe(true);

    // 3. 非移动网段命中 DroneBL 127.0.0.8 (proxy_abuse) 或 127.0.0.3 (attack) -> 正常扣分封顶并进入 AI 活跃黑名单
    for (const [code, expectedCat] of [
      ['127.0.0.8', 'proxy_abuse'],
      ['127.0.0.3', 'attack'],
    ] as const) {
      resetDnsblBackoffState();
      vi.stubGlobal(
        'fetch',
        mockDohFetch((zone) =>
          zone === 'dnsbl.dronebl.org'
            ? { body: { Status: 0, Answer: [{ type: 1, data: code }] } }
            : { body: { Status: 3 } },
        ),
      );
      const onlineHit = await fetchCompliantOnlineSignals('73.158.20.5', 4, {
        needGeo: false,
        needRisk: true,
      });
      const droneZone = onlineHit.dnsblResults.find((r) => r.zoneId === 'dronebl');
      expect(droneZone?.category).toBe(expectedCat);

      const rep = evaluateIpReport({
        parsed: parseIp('73.158.20.5')!,
        offline: makeOffline(),
        online: {
          source: 'Cloudflare DoH DNSBL',
          fetchedAt: '2026-12-10T00:00:00Z',
          dnsblHits: onlineHit.dnsblHits,
          dnsblChecked: onlineHit.dnsblChecked,
          dnsblResults: onlineHit.dnsblResults,
          dnsblStats: onlineHit.dnsblStats,
        },
      });
      expect(rep.flags.isAbuser).toBe(true);
      expect(rep.flags.effectiveDnsblHits).toEqual(['DroneBL']);
      expect(rep.score.value).toBeLessThanOrEqual(65);

      const aiRisk = evaluateAiEnvironmentRisk({
        platform: 'claude',
        mode: 'lookup',
        ipReport: rep,
      });
      expect(aiRisk.factors.some((f) => f.id === 'blacklist_active')).toBe(true);
    }
  });
});
