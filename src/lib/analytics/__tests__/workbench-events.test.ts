import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as postCliSession } from '@/app/api/cli-session/route';
import { POST as postCliSessionReport } from '@/app/api/cli-session/[token]/route';
import * as umamiServer from '../umami-server';
import {
  bucketFirstPaintMs,
  bucketRevisitDays,
  bucketScanLatencyMs,
  bucketScanTotalMs,
  resolveAnalyticsPage,
} from '../client';
import { cleanData, cleanUmamiBody, containsIpLiteral } from '../payload';
import {
  bucketWatchBeats,
  buildCliSessionSyncPayload,
  buildErrorMatcherPayload,
  buildExitWatchPayload,
  normalizeWorkbenchTab,
  resolvePathsShell,
  shouldEmitScanTiming,
} from '../workbench-events';
import type { CliSession } from '@/types/ipqc';

describe('workbench analytics helpers, privacy guardrails & dedup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes tabs, paths shells, and watch beat buckets deterministically', () => {
    expect(normalizeWorkbenchTab('checklist')).toBe('check');
    expect(normalizeWorkbenchTab('sync')).toBe('paths');
    expect(normalizeWorkbenchTab('errors')).toBe('err');
    expect(normalizeWorkbenchTab('watch')).toBe('watch');
    expect(normalizeWorkbenchTab('check')).toBe('check');
    expect(normalizeWorkbenchTab('paths')).toBe('paths');
    expect(normalizeWorkbenchTab('err')).toBe('err');

    expect(resolvePathsShell('ipqc-cli', 'unix')).toBe('npx');
    expect(resolvePathsShell('ipqc-cli', 'powershell')).toBe('npx');
    expect(resolvePathsShell('simple', 'unix')).toBe('curl');
    expect(resolvePathsShell('deep', 'unix')).toBe('posix');
    expect(resolvePathsShell('deep', 'powershell')).toBe('powershell');

    expect(bucketWatchBeats(-1)).toBe('0');
    expect(bucketWatchBeats(0)).toBe('0');
    expect(bucketWatchBeats(1)).toBe('1-3');
    expect(bucketWatchBeats(3)).toBe('1-3');
    expect(bucketWatchBeats(4)).toBe('4-10');
    expect(bucketWatchBeats(10)).toBe('4-10');
    expect(bucketWatchBeats(11)).toBe('10+');
  });

  it('guarantees error_matcher_run never leaks raw text, emails, or IP literals', () => {
    const matched = buildErrorMatcherPayload({
      page: 'en_claude',
      lang: 'en',
      matchedRuleIds: ['region403', 'captcha'],
      preset: '403',
    });
    expect(matched).toEqual({
      page: 'en_claude',
      lang: 'en',
      rule_id: 'region403,captcha',
      preset: '403',
      has_match: true,
    });
    expect(cleanData(matched)).toEqual(matched);

    // Malicious / accidental raw pasted strings, emails, IPv4, IPv6 are dropped cleanly
    const hostile = buildErrorMatcherPayload({
      page: 'claude',
      lang: 'zh',
      matchedRuleIds: [
        'Error 403 for user@example.com org_12345 from 73.158.20.5',
        '2001:4860:4860::8888',
        'region403',
      ],
      preset: 'raw pasted text with 1.1.1.1',
    });
    expect(hostile).toEqual({
      page: 'claude',
      lang: 'zh',
      rule_id: 'region403',
      has_match: true,
    });
    expect(JSON.stringify(hostile)).not.toContain('example.com');
    expect(JSON.stringify(hostile)).not.toContain('73.158.20.5');
    expect(JSON.stringify(hostile)).not.toContain('2001:4860');
    expect(JSON.stringify(hostile)).not.toContain('1.1.1.1');

    const unmatched = buildErrorMatcherPayload({
      page: 'claude',
      lang: 'zh',
      matchedRuleIds: [],
      preset: null,
    });
    expect(unmatched).toEqual({
      page: 'claude',
      lang: 'zh',
      rule_id: 'none',
      has_match: false,
    });
    expect(cleanData(unmatched)).toEqual(unmatched);
  });

  it('prevents scan_timing from firing on 10-min cache restore or duplicate renders', () => {
    const startedA = '2026-12-13T10:00:00.000Z';
    const startedB = '2026-12-13T10:05:00.000Z';

    // 1. Restored from 10-min cache: phase jumped straight to complete without live initializing/probing
    expect(
      shouldEmitScanTiming({
        isSelfMode: true,
        isComplete: true,
        hasReport: true,
        startedAt: startedA,
        hasScanTiming: true,
        sawLiveScanStartedAt: null,
        lastTrackedStartedAt: null,
      }),
    ).toBe(false);

    // 2. Real live self-scan completes for the first time -> emit
    expect(
      shouldEmitScanTiming({
        isSelfMode: true,
        isComplete: true,
        hasReport: true,
        startedAt: startedA,
        hasScanTiming: true,
        sawLiveScanStartedAt: startedA,
        lastTrackedStartedAt: null,
      }),
    ).toBe(true);

    // 3. Re-render after already emitting for startedA -> deduplicated
    expect(
      shouldEmitScanTiming({
        isSelfMode: true,
        isComplete: true,
        hasReport: true,
        startedAt: startedA,
        hasScanTiming: true,
        sawLiveScanStartedAt: startedA,
        lastTrackedStartedAt: startedA,
      }),
    ).toBe(false);

    // 4. Subsequent manual re-test with a new startedAt -> emit once again
    expect(
      shouldEmitScanTiming({
        isSelfMode: true,
        isComplete: true,
        hasReport: true,
        startedAt: startedB,
        hasScanTiming: true,
        sawLiveScanStartedAt: startedB,
        lastTrackedStartedAt: startedA,
      }),
    ).toBe(true);

    // 5. Lookup mode never emits scan_timing
    expect(
      shouldEmitScanTiming({
        isSelfMode: false,
        isComplete: true,
        hasReport: true,
        startedAt: startedB,
        hasScanTiming: true,
        sawLiveScanStartedAt: startedB,
        lastTrackedStartedAt: null,
      }),
    ).toBe(false);
  });

  it('passes cleanData & containsIpLiteral with zero stripped keys across all new P0/P1 event schemas', () => {
    const events: Array<{ name: string; data: Record<string, string | number | boolean> }> = [
      {
        name: 'scan_first_paint',
        data: {
          page: 'en_home',
          lang: 'en',
          mode: 'self',
          first_paint_bucket: bucketFirstPaintMs(640),
        },
      },
      {
        name: 'scan_completed',
        data: {
          page: 'en_home',
          lang: 'en',
          mode: 'self',
          score_grade: 'clean',
          ip_type: 'residential',
          ip_type_reason: 'known_residential_whitelist',
          ptr_status: 'found',
          has_split_egress: false,
          latency_bucket: bucketScanLatencyMs(2400),
          revisit_bucket: bucketRevisitDays(3),
        },
      },
      {
        name: 'scan_completed',
        data: {
          page: 'en_claude',
          lang: 'en',
          mode: 'self',
          score_grade: 'clean',
          ip_type: 'residential',
          ip_type_reason: 'known_residential_whitelist',
          ptr_status: 'found',
          has_split_egress: true,
          has_unavailable: false,
          latency_bucket: bucketScanLatencyMs(3200),
          revisit_bucket: bucketRevisitDays(null),
        },
      },
      {
        name: 'scan_timing',
        data: {
          page: 'en_claude',
          lang: 'en',
          probe_set: 'all_ai',
          total_bucket: bucketScanTotalMs(4100),
          report_bucket: bucketFirstPaintMs(510),
          last_unit: 'dns',
          outcome: 'full',
        },
      },
      {
        name: 'scan_error',
        data: { page: 'en_claude', lang: 'en', mode: 'self', stage: 'ip_report' },
      },
      {
        name: 'ip_lookup_submit',
        data: { page: 'en_home', lang: 'en', source: 'search_bar' },
      },
      {
        name: 'retest_click',
        data: { page: 'en_home', lang: 'en', mode: 'back_to_self' },
      },
      {
        name: 'hide_ip_toggle',
        data: { page: 'en_claude', lang: 'en', enabled: true },
      },
      {
        name: 'share_export',
        data: { page: 'en_claude', lang: 'en', format: 'markdown_copy', mask_ip: true },
      },
      {
        name: 'cli_cmd_copy',
        data: { page: 'en_claude', lang: 'en', source: 'workbench', kind: 'ipqc_cli' },
      },
      {
        name: 'cli_linkage_result',
        data: {
          page: 'en_claude',
          lang: 'en',
          source: 'workbench',
          kind: 'deep',
          same_egress: true,
        },
      },
      {
        name: 'triage_open',
        data: {
          page: 'en_claude',
          lang: 'en',
          symptom: '403',
          source: 'chip',
          scan_state: 'ready',
          official: 'ok',
          signal_warn: 2,
        },
      },
      {
        name: 'lang_switch',
        data: { from_page: resolveAnalyticsPage('/en/claude'), to_lang: 'zh' },
      },
      {
        name: 'lang_switch',
        data: { from_page: resolveAnalyticsPage('/claude'), to_lang: 'en' },
      },
      {
        name: 'workbench_tab_switch',
        data: { page: 'en_claude', lang: 'en', tab: 'paths', source: 'jump' },
      },
      {
        name: 'paths_cmd_copy',
        data: { page: 'claude', lang: 'zh', shell: 'powershell' },
      },
      {
        name: 'mobile_sync_view',
        data: { page: 'en_claude', lang: 'en' },
      },
      {
        name: 'manual_check_toggle',
        data: {
          page: 'claude',
          lang: 'zh',
          item_id: 'kill_switch',
          checked: true,
          done_count: 1,
        },
      },
      {
        name: 'error_matcher_run',
        data: buildErrorMatcherPayload({
          page: 'en_claude',
          lang: 'en',
          matchedRuleIds: ['captcha'],
          preset: 'captcha',
        }),
      },
      {
        name: 'exit_watch_action',
        data: buildExitWatchPayload({
          page: 'en_claude',
          lang: 'en',
          action: 'export_json',
          driftDetected: true,
          beats: 6,
        }),
      },
      {
        name: 'cli_session_sync',
        data: buildCliSessionSyncPayload({
          channel: 'cli_deep',
          egressRelation: 'exact',
        }),
      },
    ];

    for (const ev of events) {
      const cleaned = cleanData(ev.data);
      expect(cleaned, `event ${ev.name} lost keys in cleanData`).toEqual(ev.data);
      for (const [k, v] of Object.entries(ev.data)) {
        expect(k).not.toMatch(/^(ip|token|ptr|asn|ua|user_agent|email)$/i);
        if (typeof v === 'string') {
          expect(containsIpLiteral(v)).toBe(false);
        }
      }
      const body = cleanUmamiBody(
        { type: 'event', url: '/en/claude', name: ev.name, data: ev.data },
        'site-uuid',
      );
      expect(body?.payload.data).toEqual(ev.data);
    }
  });

  it('builds cli_session_sync payload cleanly with optional egress_relation enum', () => {
    expect(buildCliSessionSyncPayload({ channel: 'mobile', egressRelation: 'exact' })).toEqual({
      channel: 'mobile',
      ok: true,
      egress_relation: 'exact',
    });
    expect(
      buildCliSessionSyncPayload({ channel: 'cli_deep', egressRelation: 'dual_stack_same_asn' }),
    ).toEqual({
      channel: 'cli_deep',
      ok: true,
      egress_relation: 'dual_stack_same_asn',
    });
    expect(buildCliSessionSyncPayload({ channel: 'mobile', egressRelation: 'unknown' })).toEqual({
      channel: 'mobile',
      ok: true,
    });
    expect(buildCliSessionSyncPayload({ channel: 'cli_deep', egressRelation: null })).toEqual({
      channel: 'cli_deep',
      ok: true,
    });
  });
});

describe('POST /api/cli-session/[token] zero-privacy cli_session_sync telemetry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fires cli_session_sync asynchronously for both mobile and cli_deep without leaking token or IP', async () => {
    const serverEventSpy = vi
      .spyOn(umamiServer, 'sendUmamiServerEvent')
      .mockResolvedValue(true);

    // 1. Create a session bound to public browser IP 73.158.20.5
    const createRes = await postCliSession(
      new Request('https://ipqc.cc/api/cli-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: 'ipqc.cc',
          'cf-connecting-ip': '73.158.20.5',
        },
        body: JSON.stringify({ browserIp: '73.158.20.5', browserCountry: 'US' }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CliSession;

    // 2. Mobile sync writeback (different public IP -> egress_relation: 'different')
    const mobileRes = await postCliSessionReport(
      new Request(`https://ipqc.cc/api/cli-session/${created.token}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '1.1.1.1',
          'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
        },
        body: JSON.stringify({
          channel: 'mobile',
          claudeIp: '1.1.1.1',
          claudeCountry: 'US',
          claudeColo: 'SJC',
        }),
      }),
      { params: Promise.resolve({ token: created.token }) },
    );
    expect(mobileRes.status).toBe(200);
    expect(serverEventSpy).toHaveBeenCalledTimes(1);

    const mobileCall = serverEventSpy.mock.calls[0][0];
    expect(mobileCall.name).toBe('cli_session_sync');
    expect(mobileCall.url).toBe('/api/cli-session');
    expect(mobileCall.url).not.toContain(created.token);
    expect(mobileCall.data).toEqual({
      channel: 'mobile',
      ok: true,
      egress_relation: 'different',
    });
    expect(cleanData(mobileCall.data)).toEqual(mobileCall.data);

    // 3. CLI deep writeback (exact same IP -> egress_relation: 'exact')
    const cliRes = await postCliSessionReport(
      new Request(`https://ipqc.cc/api/cli-session/${created.token}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '73.158.20.5',
          'user-agent': 'curl/8.7.1',
        },
        body: JSON.stringify({
          a: 'ip=73.158.20.5&loc=US&colo=SJC',
          d: 'HTTPS_PROXY,NO_PROXY',
          e1: '1',
          e2: '1',
        }),
      }),
      { params: Promise.resolve({ token: created.token }) },
    );
    expect(cliRes.status).toBe(200);
    expect(serverEventSpy).toHaveBeenCalledTimes(2);

    const cliCall = serverEventSpy.mock.calls[1][0];
    expect(cliCall.name).toBe('cli_session_sync');
    expect(cliCall.url).toBe('/api/cli-session');
    expect(cliCall.url).not.toContain(created.token);
    expect(cliCall.data).toEqual({
      channel: 'cli_deep',
      ok: true,
      egress_relation: 'exact',
    });
    expect(cleanData(cliCall.data)).toEqual(cliCall.data);
  });

  it('does not emit cli_session_sync when the session token is missing or expired', async () => {
    const serverEventSpy = vi
      .spyOn(umamiServer, 'sendUmamiServerEvent')
      .mockResolvedValue(true);

    const res = await postCliSessionReport(
      new Request('https://ipqc.cc/api/cli-session/zzzz9999', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '8.8.8.8',
        },
        body: JSON.stringify({ channel: 'mobile' }),
      }),
      { params: Promise.resolve({ token: 'zzzz9999' }) },
    );
    expect(res.status).toBe(404);
    expect(serverEventSpy).not.toHaveBeenCalled();
  });
});
