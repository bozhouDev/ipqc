import { describe, expect, it } from 'vitest';
import { buildFacts, buildMrz, buildPurityView, buildVerdict, compactIpv6, shortOrg } from '../view-model';
import type { FullScanState, ProbeResult, WebRtcReport } from '@/types/ipqc';
import { V6, makeReport, makeSplitState, probe } from './fixtures';

describe('purity view model', () => {
  it('explains shared infrastructure before location and preserves unscored list hits', () => {
    const report = makeReport();
    report.flags.infrastructureKind = 'public_dns';
    expect(buildFacts(report)[0].value).toContain('公共 DNS');
    expect(buildVerdict(report)).toContain('不同节点');
    delete report.flags.infrastructureKind;
    report.dnsblStats = { applicable: 9, succeeded: 8, failed: 1, listed: 1 };
    expect(buildVerdict(report)).toContain('未计入扣分');
    expect(buildFacts(report)[2].value).not.toContain('0 命中');
    report.dnsblStats = undefined;
    expect(buildVerdict(report)).toContain('实时名单暂未核实');
  });
  it('builds an IP-only verdict for the real split sample', () => {
    expect(buildVerdict(makeReport())).toBe('美国机房 IP（IT7 Networks 公共 VPS 段），黑名单干净，登记在加拿大、定位在美国。');
  });

  it('keeps six facts in a fixed order with coverage counts, and never paints a single-source "not found" green', () => {
    const facts = buildFacts(makeReport());
    expect(facts.map((f) => f.key)).toEqual(['network', 'native', 'blacklist', 'geo', 'anonymizer', 'neighbor']);
    expect(facts[0]).toMatchObject({ value: '机房 · 公共 VPS 段', tone: 'warn' });
    expect(facts[1]).toMatchObject({ value: '广播 · CA → US', tone: 'warn' });
    expect(facts[2]).toMatchObject({ value: '11 家 · 0 命中', tone: 'ok' });
    expect(facts[3]).toMatchObject({ value: '3 库一致', tone: 'ok' });
    expect(facts[4]).toMatchObject({ value: '1 源 · 未发现', tone: 'neutral' });
    expect(facts[5]).toMatchObject({ value: '0 / 256 被标记', tone: 'ok' });
  });

  it('marks Tor / blacklist / polluted neighbors as bad and says so in the verdict', () => {
    const report = makeReport({
      flags: { ...makeReport().flags, isTor: true, blacklistHitCount: 3 },
      neighbor: { ...makeReport().neighbor, flaggedCount: 41, level: 'heavy' },
      nativeCheck: { status: 'native', label: '疑似原生', registeredCountry: 'DE', locatedCountry: 'DE', note: '', source: 'nro' },
      geo: { ...makeReport().geo, primary: { source: 'dbip', countryCode: 'DE', countryName: '德国' } },
      score: { ...makeReport().score, value: 18 },
    });
    const facts = buildFacts(report);
    expect(facts.find((f) => f.key === 'blacklist')?.tone).toBe('bad');
    expect(facts.find((f) => f.key === 'anonymizer')?.value).toContain('Tor 出口');
    expect(facts.find((f) => f.key === 'neighbor')?.tone).toBe('bad');
    const verdict = buildVerdict(report) ?? '';
    expect(verdict).toContain('命中公开 Tor 出口名单和 3 类黑名单');
    expect(verdict).toContain('同网段污染较重');
    expect(verdict).toContain('风险极高');
  });

  it('shows the three exits and calm environment cells for expected split routing', () => {
    const report = makeReport();
    const view = buildPurityView(makeSplitState(report), report, { now: new Date(2026, 11, 10) });
    expect(view.exits.map((e) => [e.label, e.ip, e.note])).toEqual([
      ['国外网站', '203.0.113.16', '本页评分'],
      ['国内网站', '198.51.100.240', '国内直连'],
      ['IPv6', V6, '仅国内站'],
    ]);
    const tones = Object.fromEntries(view.env.map((c) => [c.key, c.tone]));
    expect(tones).toMatchObject({ webrtc: 'ok', dns: 'ok', ipv6: 'ok', locale: 'neutral' });
    expect(view.envSummary?.tone).not.toBe('bad');
    expect(view.mrz).toBe('IPQC<<203.0.113.16<<US<<AS25820<<DC<BCAST<CA<<BL0/11<<072<<<<<<20261210');
  });

  it('puts the bill rows in order and skips info-only items', () => {
    const view = buildPurityView(makeSplitState(makeReport()), makeReport());
    expect(view.bill?.rows.map((r) => r.value)).toEqual(['100', '−15', '−8 · 封顶 78', '−5']);
    expect(view.bill?.total).toBe(72);
  });

  it('shows no exits or environment when looking up another IP', () => {
    const report = makeReport();
    const state = { ...makeSplitState(report), mode: 'lookup' as const };
    const view = buildPurityView(state, report);
    expect(view.exits).toEqual([]);
    expect(view.env).toEqual([]);
    expect(view.envSummary).toBeNull();
  });

  it('keeps pending cells while probes are still running (never reports "no leak" early)', () => {
    const report = makeReport();
    const state = { ...makeSplitState(report), phase: 'probing' as const, webrtc: { ...probe<WebRtcReport | undefined>(undefined), status: 'running' as const } as ProbeResult<WebRtcReport>, dns: null, environment: null };
    const view = buildPurityView(state, report);
    expect(view.env.find((c) => c.key === 'webrtc')?.tone).toBe('pending');
    expect(view.envSummary?.tone).toBe('pending');
  });

  it('masks every address when the page is masked (exits, env text, MRZ)', () => {
    const report = makeReport();
    const state = makeSplitState(report);
    const view = buildPurityView(state, report, { maskIp: true, now: new Date(2026, 11, 10) });
    const shown = [
      ...view.exits.map((e) => e.display ?? ''),
      ...view.env.map((c) => c.text),
      view.mrz ?? '',
    ].join(' | ');
    expect(shown).not.toContain('203.0.113.16');
    expect(shown).not.toContain('198.51.100.240');
    expect(shown).not.toContain('75d0');
    expect(view.mrz).toBe('IPQC<<203.0.XXX.16<<US<<AS25820<<DC<BCAST<CA<<BL0/11<<072<<<<<<20261210');
    // 原始地址仍保留给复制 / 查这个地址
    expect(view.exits[1]?.ip).toBe('198.51.100.240');
  });

  it('uses the scan completion date for the MRZ instead of the render time', () => {
    const report = makeReport();
    const state = { ...makeSplitState(report), completedAt: '2026-11-03T08:00:00Z' };
    const view = buildPurityView(state, report, { now: new Date(2026, 11, 10) });
    expect(view.mrz?.endsWith('20261103')).toBe(true);
  });

  it('never falls back to whoami for the main exit (private / loopback guard upstream)', () => {
    const state = { ...makeSplitState(makeReport()), whoami: { ip: '127.0.0.1' } } as unknown as FullScanState;
    const view = buildPurityView(state, null);
    expect(view.exits).toEqual([]);
    expect(view.env.map((c) => c.text).join(' ')).not.toContain('127.0.0.1');
  });

  it('formats helpers', () => {
    expect(shortOrg('IT7 Networks Inc')).toBe('IT7 Networks');
    expect(shortOrg('Google LLC')).toBe('Google');
    expect(compactIpv6(V6)).toBe('2408:8000:…:4444');
    expect(buildMrz(makeReport({ score: { ...makeReport().score, value: null } }), '1.1.1.1', new Date())).toBeNull();
  });
});
