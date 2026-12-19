import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Residential } from '@/components/tools/AddressTool';
import { makeReport } from '@/lib/purity/__tests__/fixtures';

function backbone() {
  const report = makeReport({
    ipType: 'business', ipTypeReasonCode: 'backbone_transit', ipTypeLabel: '骨干网',
    asn: { asn: 2914, org: 'NTT America Inc.', source: 'test' },
    flags: { ...makeReport().flags, isDatacenter: false, cloudProvider: null },
    registry: {
      registry: 'arin', status: 'ok', handle: null, name: 'SAMPLE-NET', rawType: 'DIRECT ALLOCATION',
      rdapStatus: [], range: null, directRegistrant: null, curatedMatch: null,
      keywordTags: { hosting: [], access: [], static: [] }, rwhoisHint: true, officialUrl: '',
    },
    ptr: { status: 'nxdomain', hostname: null, forwardConfirmed: false, ownershipVerified: false },
  });
  report.score = {
    ...report.score, value: 94, grade: 'extremely_clean', label: '极度纯净', verdict: '干净',
  };
  return report;
}

describe('residential evidence and redacted summary', () => {
  it('explains each missing clue without inferring residential status or sharing raw data', () => {
    const report = backbone();
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));
    const summary = html.split('<pre>')[1].split('</pre>')[0];
    expect(html).toContain('role="status"');
    expect(html).not.toContain('data-tone="warn"');
    expect(html).toContain('data-grade="extremely_clean"');
    for (const text of ['运营商骨干网 · 住宅接入待核实', 'IP 纯净度 94 / 100 · 极度纯净', '已查到上级网段', '接入用途未明确', '未查到 PTR 记录']) {
      expect(summary).toContain(text);
      expect(html.split(text).length).toBeGreaterThanOrEqual(3);
    }
    expect(summary).not.toContain(report.ip);
    expect(summary).not.toMatch(/NTT|SAMPLE-NET|四项证据均支持/);
    const en = renderToStaticMarkup(createElement(Residential, { report, en: true }));
    expect(en).toContain('Carrier backbone · Residential access unverified');
    expect(en).toContain('IP reputation 94 / 100 · Extremely Clean');
    expect(en).toContain('No PTR record found');
  });

  it('distinguishes a pending registry lookup from a hostname with no verified access match', () => {
    const report = backbone();
    report.registry = null;
    report.ptr = { status: 'found', hostname: 'edge.example.net', forwardConfirmed: true, ownershipVerified: false };
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));
    const summary = html.split('<pre>')[1].split('</pre>')[0];
    expect(summary).toContain('网段归属 · 待补查注册局');
    expect(summary).toContain('登记内容 · 待补查注册局');
    expect(summary).toContain('反向解析 · 未匹配到家宽域名');
    expect(summary).not.toContain('edge.example.net');
    expect(summary).not.toContain('未查到 PTR 记录');
  });

  it('uses the actual grade for risky and unscored backbone addresses', () => {
    const report = backbone();
    report.score = { ...report.score, value: 31, grade: 'risky', label: '风险偏高' };
    const risky = renderToStaticMarkup(createElement(Residential, { report, en: false }));
    expect(risky).toContain('IP 纯净度 31 / 100 · 风险偏高');
    expect(risky).not.toContain('极度纯净');
    report.score = { ...report.score, value: null, grade: 'insufficient', label: '证据不足' };
    const missing = renderToStaticMarkup(createElement(Residential, { report, en: false }));
    expect(missing).toContain('IP 纯净度 证据不足');
    expect(missing).not.toContain('/ 100');
  });

  it('keeps conflicting hosting evidence visible and distinguishes failed lookups', () => {
    const report = backbone();
    report.registry!.keywordTags.hosting = ['DATACENTER'];
    report.ptr!.status = 'error';
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));
    expect(html).toContain('现有证据不支持家宽承诺');
    expect(html).toContain('data-tone="warn"');
    expect(html).toContain('反向查询失败');
    expect(html).not.toContain('未查到 PTR 记录');
  });
});
