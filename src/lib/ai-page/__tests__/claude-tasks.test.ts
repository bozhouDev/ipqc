import { expect, describe, it } from 'vitest';
import { helpText } from '@/components/ai-page/ClaudeTasks';
import type { PlatformVerdict } from '@/types/ipqc';

describe('Claude 求助单', () => {
  it('only shares aggregate observations, never arbitrary details or addresses', () => {
    const result = helpText(
      {
        seenIp: '203.0.113.1',
        diagnostics: { routingConsistent: false, uniqueIps: ['203.0.113.2'] },
        endpoints: [
          { ip: '203.0.113.1', reachable: true, detail: 'customer@example.com' },
          { ip: '203.0.113.2', reachable: false, detail: 'secret' },
        ],
      } as PlatformVerdict,
      false,
    );
    expect(result).toContain('1 / 2');
    expect(result).toContain('有差异');
    expect(result).not.toMatch(/203\.0|secret|customer|@/);
  });
  it('keeps missing probes inconclusive', () => {
    const result = helpText(null, false);
    expect(result).toContain('可达性未确认');
    expect(result).toContain('一致性未确认');
    expect(result).toContain('尚未核对');
  });
});
