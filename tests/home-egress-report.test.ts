import { expect, it } from 'vitest';
import { formatProbeReport, formatReportWaits, summarizeProbes } from '../scripts/home-egress-report.mjs';

function event(fields: Record<string, string> = {}) {
  return {
    urlPath: '/', sessionKey: 'not-for-display', eventId: 'never-print-me',
    props: {
      queue_mode: 'pooled', scan_tail: 'egress', scan_bucket: '8-12s',
      probe_id: 'ipv4', probe_wait: '<250ms', probe_run: '4-5s', probe_end: 'ok_t2',
      tail_id: 'paypal', tail_wait: '4-5s', tail_run: '4-5s', tail_end: 'missing_t1',
      tail_gap: '1-2s', ...fields,
    },
  };
}

it('keeps random samples, final tasks, policy and slow scan attribution separate', () => {
  const rows = summarizeProbes([
    event(), event({ scan_tail: 'other' }), event({ scan_bucket: '5-8s' }),
    event({ tail_gap: '500ms-1s' }), event({ queue_mode: 'conservative' }),
    event({ probe_id: 'paypal', probe_end: 'missing_t1', probe_wait: '4-5s' }),
  ], 'pooled');
  expect(rows.map(row => row.id)).toEqual(['paypal', 'ipv4']);
  expect(rows[0]).toMatchObject({
    wait: ['4-5s'], run: ['4-5s'], deadlines: 1, timedOut: 1, missing: 1,
    last: 5, isolated: 2, slowWait: ['4-5s', '4-5s', '4-5s'],
  });
  expect(rows[1]).toMatchObject({ deadlines: 8, timedOut: 4, missing: 0, last: 0 });
});

it('reports binned quantiles and timeout attempts, without raw IDs, fabricated zeros or malformed rows', () => {
  const rows = Array.from({ length: 10 }, (_, i) => event({
    probe_end: i < 5 ? 'ok_t2' : 'ok', probe_run: i < 9 ? '500ms-1s' : '12s+',
  }));
  const report = formatProbeReport(rows);
  expect(report).toContain('| ipv4 | 10 | <250ms | 500ms-1s | 50.0% | 10 | 0.0% |');
  expect(report).toContain('| paypal | 0 | — | — | — | — | — | 10 | 10 | 10 | 4-5s | 4-5s |');
  expect(report).not.toMatch(/never-print|not-for-display/);
  expect(formatProbeReport(rows.slice(0, 4))).not.toContain('ipv4');
  expect(formatProbeReport([])).toContain('没有收到');
  expect(() => formatProbeReport([event({ probe_id: 'arbitrary' })])).toThrow('Unexpected timing schema');
});

it('keeps interrupted waits apart from completed waits and rejects lookup, cache or missing fields', () => {
  const scan = (extra: Record<string, string>) => ({ props: {
    page: 'home', mode: 'self', source: 'live', after_report_bucket: '2-3s', result: 'complete', ...extra,
  } });
  const report = formatReportWaits([
    ...Array.from({ length: 6 }, () => scan({})), scan({ result: 'pagehide' }),
    scan({ page: 'claude' }), scan({ source: 'cache' }), scan({ mode: 'lookup' }),
    scan({ after_report_bucket: '' }), scan({ result: 'private' }),
  ]);
  expect(report).toContain('| complete | 6 | 2-3s | 2-3s |');
  expect(report).toContain('| pagehide | <5 | — | — |');
  expect(report).not.toContain('private');
});
