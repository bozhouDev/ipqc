import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CheckInvite, CheckReply } from '../CheckInvite';
import {
  buildCheckInvite, buildCheckReply, CHECK_TOPICS, isCheckInvite,
  type CheckObservation,
} from '@/lib/tools/check-invite';

describe('peer checks', () => {
  it('uses four fixed public paths, with no user or session data in the URL', () => {
    expect(CHECK_TOPICS.map((topic) => buildCheckInvite(topic).url)).toEqual([
      'https://ipqc.cc/#self-check',
      'https://ipqc.cc/residential-ip-check#self-check',
      'https://ipqc.cc/ip-outbound-test#self-check',
      'https://ipqc.cc/claude#self-check',
    ]);
    for (const topic of CHECK_TOPICS) {
      const invitation = buildCheckInvite(topic);
      const url = new URL(invitation.url);
      expect(invitation.message).toBe(invitation.request + '\n' + invitation.url);
      expect(isCheckInvite(topic, url)).toBe(true);
      url.search = '?ip=203.0.113.16&t=demo-secret';
      expect(isCheckInvite(topic, url)).toBe(false);
      expect(buildCheckInvite(topic).message).not.toMatch(/203\.0|demo-secret|\?|\d+ 分/);
    }
    expect(isCheckInvite('claude', new URL('https://ipqc.cc/#self-check'))).toBe(false);
  });

  it('never includes raw addresses, scores, synced links or diagnostics in a short reply', () => {
    const input = { topic: 'residential', unknown: 1, conflicts: 1, ip: '203.0.113.9',
      asn: 'AS000', score: 93, token: 'demo-secret', report: 'full text' } as const;
    expect(buildCheckReply(input)).toBe('IPQC 家宽核验：2 项支持，1 项冲突，1 项未确认。');
    const html = renderToStaticMarkup(React.createElement(CheckReply, { observation: input }));
    expect(html).toContain('data-replay-block');
    expect(html).toContain('复制简短回复');
    expect(html).not.toMatch(/203\.0|demo-secret|AS000|93|full text/);
  });

  it('refuses invalid numbers and preserves unknown and separate terminal status', () => {
    for (const unknown of [-1, 2.5, 5, Infinity, NaN, '203.0.113.9']) {
      expect(buildCheckReply({ topic: 'residential', unknown, conflicts: 0 } as CheckObservation)).toBeNull();
    }
    expect(buildCheckReply({ topic: 'residential', conflicts: 3, unknown: 2 })).toBeNull();
    expect(buildCheckReply({ topic: 'claude', reachable: 3, total: 2 })).toBeNull();
    expect(buildCheckReply({ topic: 'claude', reachable: 4, total: 4 })).toContain('终端连接需另行核对');
    expect(buildCheckReply({ topic: 'outbound', different: null })).toContain('无法判断');
    expect(buildCheckReply({ topic: 'purity', different: true })).toContain('不同出口');
  });

  it('renders a closed invitation without prompting for credentials or personal inputs', () => {
    const html = renderToStaticMarkup(React.createElement(CheckInvite, { topic: 'residential' }));
    expect(html).toContain('让对方也测一下');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('<input');
  });
});
