import { describe, expect, it } from 'vitest';
import { clearHistory, readBaseline, setBaseline, type StorageLike } from '@/lib/probes/history';
import { runEgressProbe } from '@/lib/probes/egress';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { checkResidential, countryResult, publicAddress, summarizeLists } from '../address';
import { groupExits } from '../network';
import { compareSnapshots, snapshot } from '../comparison';
import benchmark from '../benchmark.json';

describe('address checks', () => {
  it('rejects private, credential, scoped and port input without extracting an address', () => {
    for (const raw of [
      '127.0.0.1',
      '::1',
      'fc00::1',
      '::ffff:192.168.0.1',
      '1.1.1.1:1234',
      '1.1.1.1%abc',
      '2001:4860::1%eth0',
      'https://1.1.1.1',
      'u:p@1.1.1.1',
    ]) {
      expect(publicAddress(raw), raw).toBeNull();
    }
    expect(publicAddress(' 8.8.8.8 ')).toBe('8.8.8.8');
    expect(publicAddress('2606:4700:4700:0:0:0:0:1111')).toBe('2606:4700:4700::1111');
  });
  it('does not infer household access from a high score, AS or matching countries', () => {
    const report = makeReport({
      ipType: 'residential',
      flags: { ...makeReport().flags, isDatacenter: false },
    });
    report.score.value = 100;
    expect(checkResidential(report).verdict).toBe('无法确认');
    report.ipTypeReasonCode = 'backbone_transit';
    expect(checkResidential(report).verdict).toBe('不是住宅');
    expect(countryResult(report)).toContain('不同');
    report.nativeCheck.status = 'unknown';
    expect(countryResult(report)).toContain('暂时无法');
  });
  it('counts explicit DNSBL responses separately from errors and exclusions', () => {
    const report = makeReport({
      dnsblResults: (['clean', 'listed', 'refused', 'unsupported', 'error'] as const).map(
        (status) => ({ status, name: status, zoneId: status, category: 'mail_policy' }),
      ),
    });
    expect(summarizeLists(report)).toMatchObject({
      answered: 2,
      listed: 1,
      failed: 2,
      offlineHits: 0,
    });
    const enSummary = summarizeLists(report, true);
    expect(enSummary).toMatchObject({
      answered: 2,
      listed: 1,
      failed: 2,
      offlineHits: 0,
      text: 'Live DNSBL replies: 2 (1 listed). Offline threat lists: 0 listed.',
    });
    expect(enSummary.text).not.toMatch(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/);
    expect(summarizeLists(makeReport()).answered).toBe(0);
  });
  it('keeps all benchmark cases accounted for without listing IPs', () => {
    const groups = Object.values(benchmark.groups);
    expect(groups.reduce((n, x) => n + x.total, 0)).toBe(benchmark.total);
    for (const g of groups) {
      expect(g.score).toBeLessThanOrEqual(g.total);
      expect(g.type).toBeLessThanOrEqual(g.total);
    }
    expect(JSON.stringify(groups)).not.toMatch(/(?:\d+\.){3}\d+/);
  });
});

describe('path observations', () => {
  it('separates IP families, optional split routing, and connectivity-only probes', () => {
    const data = makeSplitState(makeReport()).egress!.data!;
    const base = data.endpoints[0];
    data.endpoints = [
      base,
      { ...base, id: 'v6', ip: '2606:4700:4700::1111' },
      { ...base, ip: '8.8.8.8', echoesIp: false },
    ];
    expect(groupExits(data, false)).toMatchObject({
      measured: 2,
      comparable: false,
      different: false,
    });
    data.endpoints.push({ ...base, category: 'china', ip: '1.1.1.1' }, { ...base, id: 'same' });
    expect(groupExits(data, false).different).toBe(true);
    expect(groupExits(data, true)).toMatchObject({
      count: 3,
      different: false,
      comparable: true,
      hasDomestic: true,
    });
  });
  it('stack-only mode never launches unrelated service probes', async () => {
    const { probe } = await runEgressProbe({
      stackOnly: true,
      fetchImpl: async () => new Response('', { status: 503 }),
    });
    expect(probe.data?.endpoints.map((e) => e.id)).toEqual(['ipv4', 'ipv6', 'china']);
    expect(groupExits(probe.data!, false).comparable).toBe(false);
  });
});

describe('pinned comparisons', () => {
  it('does not pin another IP, a partial report or raw resolver addresses', () => {
    const scan = makeSplitState(makeReport());
    expect(snapshot({ ...scan, mode: 'lookup' })).toBeNull();
    expect(snapshot({ ...scan, phase: 'probing' })).toBeNull();
    expect(JSON.stringify(snapshot(scan))).not.toContain('172.253.1.21');
  });
  it('does not count rotation inside a single DNS provider or missing data as changes', () => {
    const scan = makeSplitState(makeReport());
    const first = snapshot(scan)!;
    scan.dns!.data!.resolvers.push({ ...scan.dns!.data!.resolvers[0], ip: '8.8.4.4' });
    const next = snapshot(scan)!;
    next.ip = '203.0.114.16';
    next.modelVersion = 'other';
    next.score = 99;
    const rows = compareSnapshots(first, next);
    expect(rows.filter((r) => r.changed).map((r) => r.label)).toEqual(['公网出口']);
    expect(rows.find((r) => r.label === '纯净度')?.changed).toBeNull();
    expect(rows.find((r) => r.label === 'DNS 服务商')?.changed).toBe(false);
    expect(JSON.stringify(rows)).not.toContain(first.ip);
    expect(
      compareSnapshots({ ...first, homeSignals: undefined }, next).find(
        (r) => r.label === 'DNS 服务商',
      )?.changed,
    ).toBeNull();
  });
  it('clears the pin with local history and handles unavailable storage', () => {
    const map = new Map<string, string>();
    const local: StorageLike = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => map.set(k, v),
      removeItem: (k) => map.delete(k),
    };
    const pin = snapshot(makeSplitState(makeReport()))!;
    expect(setBaseline(pin, local)).toBe(true);
    expect(readBaseline(local)?.ip).toBe(pin.ip);
    clearHistory(local);
    expect(readBaseline(local)).toBeNull();
    expect(setBaseline(pin, null)).toBe(false);
    expect(readBaseline({ ...local, getItem: () => '{broken' })).toBeNull();
  });
});
