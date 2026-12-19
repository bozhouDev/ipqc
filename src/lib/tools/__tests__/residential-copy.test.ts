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
  report.score.value = 94;
  return report;
}

describe('residential evidence and redacted summary', () => {
  it('explains each missing clue without inferring residential status or sharing raw data', () => {
    const report = backbone();
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));
    const summary = html.split('<pre>')[1].split('</pre>')[0];
    expect(html).toContain('94 / 100');
    for (const text of ['运营商骨干网，缺少家庭接入证据', '下级分配待核实', '未注明接入用途', '未查到 PTR 记录']) {
      expect(summary).toContain(text);
      expect(html.split(text).length).toBeGreaterThanOrEqual(3);
    }
    expect(summary).not.toContain(report.ip);
    expect(summary).not.toMatch(/NTT|SAMPLE-NET|四项证据均支持/);
    const en = renderToStaticMarkup(createElement(Residential, { report, en: true }));
    expect(en).toContain('Carrier backbone without verified home access');
    expect(en).toContain('No PTR record found');
  });

  it('keeps conflicting hosting evidence visible and distinguishes failed lookups', () => {
    const report = backbone();
    report.registry!.keywordTags.hosting = ['DATACENTER'];
    report.ptr!.status = 'error';
    const html = renderToStaticMarkup(createElement(Residential, { report, en: false }));
    expect(html).toContain('现有证据不支持家宽承诺');
    expect(html).toContain('反向查询失败');
    expect(html).not.toContain('未查到 PTR 记录');
  });
});
