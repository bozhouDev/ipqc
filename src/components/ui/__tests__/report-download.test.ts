import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { triggerReportDownload } from '../report-download';

const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('@/lib/analytics/client', () => ({ trackEvent }));
const click = vi.fn();
const remove = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', {
    createElement: () => ({ click, remove }),
    body: { appendChild: vi.fn() },
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(['markdown_download', 'png_download'] as const)('records %s only after triggering the browser', format => {
  const event = { page: 'home', mode: 'lookup', format, mask_ip: false } as const;
  triggerReportDownload(new Blob(['private']), '203.0.113.44.md', event);
  expect(click).toHaveBeenCalledBefore(trackEvent);
  expect(trackEvent.mock.calls).toEqual([['share_export', event]]);
  expect(remove).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local');
});

it('does not count a failed download and still releases resources', () => {
  click.mockImplementationOnce(() => { throw new Error('blocked'); });
  expect(() => triggerReportDownload(new Blob(), 'test', {
    page: 'home', mode: 'self', format: 'png_download', mask_ip: true,
  })).toThrow('blocked');
  expect(trackEvent).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local');
});
