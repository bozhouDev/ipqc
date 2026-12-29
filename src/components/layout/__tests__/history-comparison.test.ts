import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { isFreshPair, snapshot } from '@/lib/tools/comparison';
import { historyReview, historyRound, type LocalHistory } from '@/lib/tools/history-review';
import type { HistoryEntry } from '@/types/ipqc';
import { ChangeLink } from '../HistoryChangeLink';
import { HistoryComparison } from '../HistoryComparison';

const first: HistoryEntry = {
  ...snapshot(makeSplitState(makeReport()))!,
  id: 'first', timestamp: '2026-12-26T03:00:00Z',
  homeSignals: { split: true, ipv6: true, rtcExtra: '同出口' },
};
const last: HistoryEntry = {
  ...first, id: 'last', timestamp: '2026-12-26T03:05:00Z', ip: '198.51.100.28', asn: 64500,
};
const receipt = { kind: 'saved', id: last.id, timestamp: last.timestamp } as const;
const data: LocalHistory = {
  status: 'enabled', entries: [last, first], baseline: { kind: 'none', entry: null }, damagedPin: false,
};

function render(local = data) {
  const review = historyReview(local, receipt);
  return {
    review,
    link: renderToStaticMarkup(createElement(ChangeLink, { review, onOpen() {} })),
    dialog: renderToStaticMarkup(createElement(HistoryComparison, { review, round: receipt, onPin() {}, onSelect() {} })),
  };
}

describe('unified history comparison', () => {
  it('shows only the change count in the workbench and all nine masked signals in the dialog', () => {
    const { review, link, dialog } = render();
    expect(review).toMatchObject({ changed: 2, unchanged: 6, unknown: 1 });
    expect(link).toContain('与上次相比，2 项变化');
    expect(link).toContain('aria-haspopup="dialog"');
    expect(link).not.toMatch(/未变|不可比|固定本次|管理|<table/);
    expect(dialog).toContain('2</strong> 项发生变化');
    expect(dialog).toContain('6 项未变 · 1 项不可比');
    expect(dialog).toContain('固定本次');
    expect(dialog.match(/scope="row"/g)).toHaveLength(9);
    expect(dialog).toContain('data-replay-block');
    expect(dialog).toContain('203.0.***.16');
    for (const value of [first.ip, last.ip]) expect(dialog + link).not.toContain(value);
  });

  it('shows a calm unchanged count in the status row when comparable items match', () => {
    const matched = [{ ...first, id: last.id, timestamp: last.timestamp }, first];
    const { link, dialog } = render({ ...data, entries: matched });
    expect(link).toContain('与上次相比，已核对 8 项未变');
    expect(link).toContain('qc-history-link is-unchanged');
    expect(link).toContain('aria-haspopup="dialog"');
    expect(link).toContain('data-replay-block=""');
    expect(link).not.toContain('网络稳定');
    for (const value of [first.ip, last.ip]) expect(dialog + link).not.toContain(value);
    expect(dialog).toContain('8 项未变');
    expect(dialog).toContain('1 项不可比');
    expect(dialog).toContain('DNS 服务商');

    const fixedMatch = render({
      ...data,
      entries: matched,
      baseline: { kind: 'manual', entry: { ...first, id: 'old-pin', timestamp: '2026-12-25T00:00:00Z' } },
    });
    expect(fixedMatch.link).toContain('与固定对照相比，已核对 8 项未变');
    expect(fixedMatch.link).toContain('qc-history-link is-unchanged');
  });

  it('ignores a version-only score change and still reports a masked IP change', () => {
    const next = { ...first, id: last.id, timestamp: last.timestamp, score: 88, modelVersion: 'future' };
    const same = render({ ...data, entries: [next, first] });
    expect(same.link).toContain('与上次相比，已核对 7 项未变');
    expect(same.link).not.toContain('9 项未变');
    expect(same.dialog).toContain('7 项未变');
    expect(same.dialog).toContain('2 项不可比');
    expect(same.dialog).not.toContain('+16');
    expect(same.dialog).toContain('评分规则不同');
    const { link } = render({ ...data, entries: [{ ...next, ip: '203.0.112.16' }, first] });
    expect(link).toContain('1 项变化');
  });

  it('does not resurrect deleted entries or compare the same round, a future tab or incompatible profiles', () => {
    expect(isFreshPair(first, { ...first, id: 'rebuilt' })).toBe(false);
    expect(isFreshPair(last, first)).toBe(false);
    expect(isFreshPair(first, { ...last, timestamp: 'invalid' })).toBe(false);
    for (const entries of [[], [last], [first], [{ ...first, timestamp: last.timestamp }, last],
      [{ ...first, timestamp: '2026-12-27T00:00:00Z' }, last],
      [last, { ...first, comparisonProfile: 'ai' as const }]]) {
      const { link, dialog } = render({ ...data, entries });
      expect(link).toBe('');
      expect(dialog).not.toContain('<table');
      expect(dialog).not.toContain('未发现变化');
    }
    expect(render({ ...data, entries: [first] }).dialog).not.toContain('固定本次');
  });

  it('allows pinning the first completed self check from the dialog', () => {
    const { link, dialog } = render({ ...data, entries: [last] });
    expect(link).toBe('');
    expect(dialog).toContain('已保存在本机');
    expect(dialog).toContain('固定本次');
  });

  it('resolves manual pins outside rolling history and lets the user override them for this comparison', () => {
    const old = { ...first, id: 'old', timestamp: '2026-12-25T00:00:00Z', score: 80 };
    const local: LocalHistory = { ...data, baseline: { kind: 'manual', entry: old } };
    expect(render(local).link).toContain('与固定对照相比，3 项变化');
    const review = historyReview(local, receipt, first.id);
    expect(review).toMatchObject({ temporary: true, changed: 2, before: first, fixed: old });
    expect(historyReview(local, receipt, 'deleted').before).toEqual(old);
    expect(historyReview({ ...local, status: 'paused' }, receipt).before).toEqual(old);
  });

  it('hides stale changes on pause or read failure and distinguishes an unsaved live result', () => {
    const paused = { ...data, status: 'paused' as const };
    expect(render(paused).link).toBe('');
    expect(render({ ...data, damagedPin: true }).link).toBe('');
    expect(render({ ...data, status: 'unavailable' }).link).toBe('');
    const scan = makeSplitState(makeReport());
    scan.localRecord = { status: 'paused' };
    scan.completedAt = last.timestamp;
    const round = historyRound(scan, false, 'home');
    expect(historyReview(paused, round).current?.ip).toBe(scan.ipReport?.ip);
    expect(historyReview(paused, round).before).toBeNull();
    expect(historyReview(paused, round, first.id).before).toBe(first);
    expect(historyReview(paused, round, first.id).temporary).toBe(true);
    expect(historyReview(paused, round).canPinCurrent).toBe(true);
    expect(historyReview(data, round).canPinCurrent).toBe(false);
  });

  it('does not borrow the newest row from another tab or an incompatible fixed check', () => {
    const newer = { ...first, id: 'newer', timestamp: '2026-12-26T03:10:00Z' };
    const ai = { ...first, id: 'ai', comparisonProfile: 'ai' as const };
    const local: LocalHistory = {
      ...data, entries: [newer, last, ai, first], baseline: { kind: 'manual', entry: ai },
    };
    const review = historyReview(local, receipt);
    expect(review.current).toBe(last);
    expect(review.choices).toEqual([first]);
    expect(review.before).toBe(first);
    expect(review.source).toBe('上次');
    expect(historyReview(local, null).current).toBe(newer);
    expect(historyReview(local, 'cached').current).toBeNull();
  });

  it('keeps a one-off comparison separate from the automatic comparison, including DNS-only changes', () => {
    const previous = { ...last, id: 'previous', timestamp: '2026-12-26T03:02:00Z',
      homeSignals: { ...last.homeSignals, dnsProviders: 'Google Public DNS' } };
    const latest = { ...last, homeSignals: { ...last.homeSignals, dnsProviders: 'Cloudflare' } };
    const local = { ...data, entries: [latest, previous, first] };
    const { link, review } = render(local);
    expect(link).toContain('与上次相比，1 项变化');
    expect(review.rows.filter((row) => row.changed).map((row) => row.label)).toEqual(['DNS 服务商']);
    expect(historyReview(local, receipt, first.id)).toMatchObject({ source: '所选记录', temporary: true });
    expect(historyReview(local, receipt).before).toBe(previous);
  });

  it('requires a matching save receipt for the live result, never guesses it from storage order', () => {
    const scan = makeSplitState(makeReport());
    scan.completedAt = last.timestamp;
    scan.localRecord = { status: 'saved', id: last.id };
    expect(historyRound(scan, false, 'home')).toEqual(receipt);
    for (const round of [
      historyRound(scan, true, 'home'),
      historyRound({ ...scan, mode: 'lookup' }, false, 'home'),
      historyRound({ ...scan, phase: 'error' }, false, 'home'),
      historyRound({ ...scan, localRecord: undefined }, false, 'home'),
      historyRound({ ...scan, localRecord: { status: 'unavailable' } }, false, 'home'),
      historyRound({ ...scan, phase: 'probing' }, false, 'home'),
      historyRound({ ...scan, reportFailure: 'network' }, false, 'home'),
      historyRound({ ...scan, ipReport: makeReport({ isPrivate: true }) }, false, 'home'),
    ]) {
      expect(historyReview(data, round).current).toBeNull();
    }
  });
});
