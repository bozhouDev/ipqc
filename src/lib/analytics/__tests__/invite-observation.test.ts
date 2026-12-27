import { describe, expect, it, vi } from 'vitest';
import { CHECK_TOPICS, buildCheckInvite } from '@/lib/tools/check-invite';
import { createInviteObservation } from '../invite-observation';
import { cleanUmamiBody } from '../payload';

describe('same-topic invitation measurement', () => {
  it.each(CHECK_TOPICS)('%s measures initial arrival before results and never counts another topic', topic => {
    const send = vi.fn();
    const observation = createInviteObservation(send);
    const target = new URL(buildCheckInvite(topic).url);
    const other = topic === 'claude' ? 'outbound' : 'claude';
    observation.complete(topic, target);
    observation.visit(target);
    observation.visit(target);
    observation.complete(other, target);
    observation.complete(topic, new URL(buildCheckInvite(other).url));
    expect(send.mock.calls).toEqual([['check_invite_action', { topic, action: 'landing' }]]);
    observation.complete(topic, target);
    observation.complete(topic, target);
    observation.visit(target);
    expect(send.mock.calls[1]).toEqual(['check_invite_action', { topic, action: 'complete' }]);
    expect(send).toHaveBeenCalledTimes(2);
    observation.visit(new URL('https://ipqc.cc/'));
    observation.visit(target);
    expect(send).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(send.mock.calls)).not.toContain('self-check');
  });

  it('ignores ordinary and parameterized visits, including stale completions', () => {
    const send = vi.fn();
    const session = createInviteObservation(send);
    for (const route of ['/', '/claude', '/?ip=203.0.113.29#self-check', '/claude?t=private#self-check', '/#other']) {
      const address = new URL(route, 'https://ipqc.cc');
      session.visit(address);
      session.complete('purity', address);
      session.complete('claude', address);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('accepts copy outcomes but rejects URL, clipboard text and report data', () => {
    const clean = (data: unknown) => cleanUmamiBody({ name: 'check_invite_action', data }, 'test');
    for (const action of ['copy_invite', 'copy_link', 'copy_reply', 'copy_fallback', 'open']) {
      const data = { action, topic: 'outbound' };
      expect(clean(data)?.payload.data).toEqual(data);
      for (const attr of ['reply', 'url', 'token', 'score', 'ip', 'report', 'text']) {
        expect(clean({ ...data, [attr]: 'sensitive' })).toBeNull();
      }
    }
    expect(clean({ action: 'copy_reply', topic: 'raw text' })).toBeNull();
  });
});
