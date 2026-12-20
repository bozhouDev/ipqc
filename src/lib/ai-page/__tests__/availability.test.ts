import { describe, expect, it } from 'vitest';
import { availabilityKey } from '@/components/ai-page/ClaudeAvailabilityPanel';
import type { DerivedClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';

const incident = { id: 'incident', impact: 'minor', name: null, status: 'investigating',
  shortlink: null, updatedAt: null, startedAt: null };
const view: DerivedClaudeStatusView = {
  autoExpand: true, badgeLabel: '性能下降', headline: '服务状态', tone: 'warn',
  sourceUrl: '', isUnavailable: false, incidents: [incident], maintenances: [],
  displayComponents: ['api', 'web'].map(id => ({
    id, name: id, status: 'degraded_performance', statusLabel: '性能下降', knownStatus: true, tone: 'warn',
  })),
};

describe('Claude availability detail preference', () => {
  it('preserves a manual collapse during refresh, including reordered status rows', () => {
    expect(availabilityKey({ ...view, displayComponents: [...view.displayComponents].reverse(),
      incidents: [{ ...incident, updatedAt: '2026-12-20' }] })).toBe(availabilityKey(view));
  });
  it('discards the previous choice on a new incident, escalation or recovery', () => {
    for (const change of [{ id: 'new' }, { impact: 'critical' }]) {
      expect(availabilityKey({ ...view, incidents: [{ ...incident, ...change }] }))
        .not.toBe(availabilityKey(view));
    }
    expect(availabilityKey({ ...view, autoExpand: false })).not.toBe(availabilityKey(view));
    expect(availabilityKey(undefined)).toBe('normal');
  });
});
