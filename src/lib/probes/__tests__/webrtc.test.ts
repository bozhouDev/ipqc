import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DetailsSection } from '@/components/inspector/DetailsSection';
import { UiProvider } from '@/components/layout/ToastProvider';
import { generateMarkdownCard } from '@/lib/probes/export';
import { buildPurityView } from '@/lib/purity/view-model';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import type { FullScanState, WebRtcCandidateResult, WebRtcReport } from '@/types/ipqc';
import {
  evaluateWebRtcCandidates,
  parseIceCandidateLine,
  runWebRtcProbe,
  wrapWebRtcProbeResult,
} from '../webrtc';

describe('webrtc', () => {
  it('parses srflx, host, mDNS and filters private IP ranges accurately', () => {
    const pub = parseIceCandidateLine(
      'candidate:842163049 1 udp 1677729535 198.51.100.7 54321 typ srflx raddr 192.168.1.2 rport 54321 generation 0',
    );
    expect(pub).toEqual({
      address: '198.51.100.7',
      type: 'srflx',
      isMdns: false,
      isPublic: true,
    });

    const mdns = parseIceCandidateLine(
      'candidate:1 1 udp 2122260223 a1b2c3d4-e5f6.local 50000 typ host generation 0',
    );
    expect(mdns.isMdns).toBe(true);
    expect(mdns.isPublic).toBe(false);

    const priv = parseIceCandidateLine(
      'candidate:2 1 udp 2122260223 192.168.1.10 50001 typ host generation 0',
    );
    expect(priv.isPublic).toBe(false);

    const cgnat = parseIceCandidateLine(
      'candidate:3 1 udp 1677729535 100.64.0.12 50002 typ srflx generation 0',
    );
    expect(cgnat.isPublic).toBe(false);
  });

  it('returns unknown (never ok or leaked) when only mDNS/private candidates exist', () => {
    const candidates: WebRtcCandidateResult[] = [
      {
        stunServer: 'stun:stun.l.google.com:19302',
        region: 'global',
        ips: [],
        status: 'mdns_only',
        latencyMs: 420,
      },
      {
        stunServer: 'stun:stun.chat.bilibili.com:3478',
        region: 'china',
        ips: [],
        status: 'private_only',
        latencyMs: 390,
      },
    ];

    const report = evaluateWebRtcCandidates(candidates, {
      httpExitIps: ['203.0.113.42'],
      primaryCountry: 'US',
      supported: true,
      latencyMs: 450,
    });

    expect(report.status).toBe('unknown');
    expect(report.hasMdnsOnly).toBe(true);
    expect(report.leakedIps).toEqual([]);
    expect(report.conclusion).toContain('无法判定');
  });

  it('downgrades domestic-STUN-only extra IP to calm notice, names observer, and avoids fearmongering wording', () => {
    const candidates: WebRtcCandidateResult[] = [
      {
        stunServer: 'stun:stun.l.google.com:19302',
        region: 'global',
        ips: ['203.0.113.42'],
        status: 'ok',
        latencyMs: 510,
      },
      {
        stunServer: 'stun:stun.chat.bilibili.com:3478',
        region: 'china',
        ips: ['114.80.10.22'],
        status: 'ok',
        latencyMs: 120,
      },
    ];

    const report = evaluateWebRtcCandidates(candidates, {
      httpExitIps: ['203.0.113.42'],
      primaryCountry: 'US',
      chinaIp: '114.80.10.22',
      supported: true,
      latencyMs: 520,
    });

    expect(report.status).toBe('notice');
    expect(report.hasDomesticLeak).toBe(true);
    expect(report.leakedIps).toEqual(['114.80.10.22']);
    expect(report.conclusion).toContain('Bilibili 国内 STUN');
    expect(report.evidence).toContain('若属于预期网络分流可保留现状');
    expect(report.evidence).not.toContain('真实出口');
    expect(report.evidence).not.toContain('露馅');
  });

  it('marks critical when global STUN observes a non-exit public IP', () => {
    const candidates: WebRtcCandidateResult[] = [
      {
        stunServer: 'stun:stun.cloudflare.com:3478',
        region: 'global',
        ips: ['198.51.100.88'],
        status: 'ok',
        latencyMs: 400,
      },
      {
        stunServer: 'stun:stun.miwifi.com:3478',
        region: 'china',
        ips: ['114.80.10.22'],
        status: 'ok',
        latencyMs: 150,
      },
    ];

    const report = evaluateWebRtcCandidates(candidates, {
      httpExitIps: ['203.0.113.42'],
      primaryCountry: 'US',
      supported: true,
      latencyMs: 410,
    });

    expect(report.status).toBe('critical');
    expect(report.leakedIps).toEqual(['198.51.100.88', '114.80.10.22']);
  });

  it('reports ok when all STUN public srflx IPs match the HTTP exit', () => {
    const candidates: WebRtcCandidateResult[] = [
      {
        stunServer: 'stun:stun.l.google.com:19302',
        region: 'global',
        ips: ['203.0.113.42'],
        status: 'ok',
        latencyMs: 320,
      },
      {
        stunServer: 'stun:stun.chat.bilibili.com:3478',
        region: 'china',
        ips: ['203.0.113.42'],
        status: 'ok',
        latencyMs: 360,
      },
    ];

    const report = evaluateWebRtcCandidates(candidates, {
      httpExitIps: ['203.0.113.42'],
      primaryCountry: 'US',
      supported: true,
      latencyMs: 360,
    });

    expect(report.status).toBe('ok');
    expect(report.leakedIps).toEqual([]);
    expect(report.hasDomesticLeak).toBe(false);
    expect(report.noticeReason).toBeNull();
    expect(report.unknownReason).toBeNull();
    expect(report.protocolFamilyMismatch).toBe(false);
  });

  describe('Plan A 2.3: all 6 WebRTC granular reasons across webrtc, export, view-model, and DetailsSection', () => {
    function buildStateForWebRtc(
      rtcReport: WebRtcReport,
      overrides: { mainIp?: string; countryCode?: string; includeReport?: boolean } = {},
    ): FullScanState {
      const baseReport = makeReport({
        ip: overrides.mainIp ?? '203.0.113.16',
        geo: {
          ...makeReport().geo,
          primary: {
            source: 'dbip',
            countryCode: overrides.countryCode ?? 'US',
            countryName: overrides.countryCode === 'CN' ? '中国' : '美国',
          },
        },
      });
      const base = makeSplitState(baseReport);
      return {
        ...base,
        ipReport: overrides.includeReport === false ? null : baseReport,
        egress: overrides.includeReport === false ? null : base.egress,
        webrtc: wrapWebRtcProbeResult(rtcReport),
      };
    }

    function renderDetails(state: FullScanState): string {
      return renderToStaticMarkup(
        React.createElement(
          UiProvider,
          null,
          React.createElement(DetailsSection, {
            scanState: state,
            maskIp: false,
            initialMounted: true,
          }),
        ),
      );
    }

    it('Case 1: exit known, global STUN matches exit, domestic STUN sees another IP -> domestic_stun_with_global_match without overclaiming', () => {
      const rtc = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.l.google.com:19302',
            region: 'global',
            ips: ['203.0.113.16'],
            status: 'ok',
            latencyMs: 300,
          },
          {
            stunServer: 'stun:stun.cloudflare.com:3478',
            region: 'global',
            ips: ['203.0.113.16'],
            status: 'ok',
            latencyMs: 280,
          },
          {
            stunServer: 'stun:stun.chat.bilibili.com:3478',
            region: 'china',
            ips: ['198.51.100.240'],
            status: 'ok',
            latencyMs: 90,
          },
        ],
        {
          httpExitIps: ['203.0.113.16'],
          primaryCountry: 'US',
          chinaIp: '198.51.100.240',
          supported: true,
        },
      );

      expect(rtc.status).toBe('notice');
      expect(rtc.noticeReason).toBe('domestic_stun_with_global_match');
      expect(rtc.evidence).toContain('Google STUN');
      expect(rtc.evidence).toContain('Cloudflare STUN');
      expect(rtc.evidence).toContain('网站可以自己选择 STUN 服务器');
      expect(rtc.evidence).toContain('有的检测工具把它报为泄露');
      expect(rtc.evidence).not.toContain('不影响海外站点视图');
      expect(rtc.conclusion).not.toContain('不影响海外站点视图');

      const state = buildStateForWebRtc(rtc);
      const md = generateMarkdownCard(state, { includeEnvironment: true });
      expect(md).toContain('Bilibili 国内 STUN');
      expect(md).not.toContain('不影响海外站点视图');

      const view = buildPurityView(state, state.ipReport);
      const rtcCell = view.env.find((c) => c.key === 'webrtc');
      expect(rtcCell?.text).toContain('本次测的国外节点');
      expect(rtcCell?.text).toContain('符合分流');
      expect(rtcCell?.text).not.toContain('不影响海外站点视图');

      const detailsHtml = renderDetails(state);
      expect(detailsHtml).toContain('有的检测工具把它报为泄露');
      expect(detailsHtml).not.toContain('不影响海外站点视图');
    });

    it('Case 2: exit known, domestic STUN sees another IP, global STUN has no response -> domestic_stun_no_global_response (never self-contradictory)', () => {
      const rtc = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.l.google.com:19302',
            region: 'global',
            ips: [],
            status: 'timeout',
            latencyMs: 3800,
          },
          {
            stunServer: 'stun:stun.chat.bilibili.com:3478',
            region: 'china',
            ips: ['198.51.100.240'],
            status: 'ok',
            latencyMs: 110,
          },
        ],
        {
          httpExitIps: ['203.0.113.16'],
          primaryCountry: 'US',
          chinaIp: '198.51.100.240',
          supported: true,
        },
      );

      expect(rtc.status).toBe('notice');
      expect(rtc.noticeReason).toBe('domestic_stun_no_global_response');
      expect(rtc.conclusion).toContain('缺少国外对照');
      expect(rtc.evidence).toContain('国外节点无返回，无法对照');
      expect(rtc.evidence).not.toContain('与主出口一致');
      expect(rtc.evidence).not.toContain('与网页主出口一致');

      const state = buildStateForWebRtc(rtc);
      const md = generateMarkdownCard(state, { includeEnvironment: true });
      expect(md).toContain('缺少国外对照');

      const view = buildPurityView(state, state.ipReport);
      const rtcCell = view.env.find((c) => c.key === 'webrtc');
      expect(rtcCell?.tone).toBe('warn');
      expect(rtcCell?.text).toContain('国外节点无返回，无法对照');

      const detailsHtml = renderDetails(state);
      expect(detailsHtml).toContain('缺少国外对照');
      expect(detailsHtml).toContain('国外节点无返回，无法对照');
    });

    it('Case 3: empty HTTP exit list (even when chinaIp equals global STUN) -> empty_http_exit_list and never mentions 国内 STUN 直连', () => {
      const rtc = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.l.google.com:19302',
            region: 'global',
            ips: ['198.51.100.240'],
            status: 'ok',
            latencyMs: 250,
          },
        ],
        {
          httpExitIps: [],
          primaryCountry: null,
          chinaIp: '198.51.100.240',
          supported: true,
        },
      );

      expect(rtc.status).toBe('notice');
      expect(rtc.hasDomesticLeak).toBe(false);
      expect(rtc.noticeReason).toBe('empty_http_exit_list');
      expect(rtc.conclusion).toBe('本次尚无可比对的 HTTP 出口地址');
      expect(rtc.conclusion).not.toContain('国内 STUN 直连');
      expect(rtc.evidence).not.toContain('国内 STUN 直连');

      const state = buildStateForWebRtc(rtc, { includeReport: false });
      const md = generateMarkdownCard(state, { includeEnvironment: true });
      expect(md).toContain('本次尚无可比对的 HTTP 出口地址');
      expect(md).not.toContain('国内 STUN 直连');

      const view = buildPurityView(state, null);
      const rtcCell = view.env.find((c) => c.key === 'webrtc');
      expect(rtcCell?.text).toBe('本次尚无可比对的 HTTP 出口地址');
      expect(rtcCell?.text).not.toContain('国内 STUN 直连');

      const detailsHtml = renderDetails(state);
      expect(detailsHtml).toContain('本次尚无可比对的 HTTP 出口地址');
      expect(detailsHtml).not.toContain('国内 STUN 直连');
    });

    it('Case 4: exit in CN and domestic STUN sees another IP -> ok + exit_in_cn_no_split_compare and never writes 一致', () => {
      const rtc = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.chat.bilibili.com:3478',
            region: 'china',
            ips: ['114.80.10.22'],
            status: 'ok',
            latencyMs: 70,
          },
        ],
        {
          httpExitIps: ['114.80.10.1'],
          primaryCountry: 'CN',
          supported: true,
        },
      );

      expect(rtc.status).toBe('ok');
      expect(rtc.hasDomesticLeak).toBe(false);
      expect(rtc.noticeReason).toBe('exit_in_cn_no_split_compare');
      expect(rtc.conclusion).toBe('出口在中国大陆，不做国内外分流比对');
      expect(rtc.conclusion).not.toContain('一致');
      expect(rtc.evidence).not.toContain('一致');

      const state = buildStateForWebRtc(rtc, { mainIp: '114.80.10.1', countryCode: 'CN' });
      const md = generateMarkdownCard(state, { includeEnvironment: true });
      expect(md).toContain('出口在中国大陆，不做国内外分流比对');

      const view = buildPurityView(state, state.ipReport);
      const rtcCell = view.env.find((c) => c.key === 'webrtc');
      expect(rtcCell?.text).toBe('出口在中国大陆，不做国内外分流比对');
      expect(rtcCell?.text).not.toContain('一致');

      const detailsHtml = renderDetails(state);
      expect(detailsHtml).toContain('不做分流比对');
      expect(detailsHtml).toContain('出口在中国大陆，不做国内外分流比对');
    });

    it('Case 5: protocol family mismatch (IPv4 exit, STUN returns IPv6) preserves judgment and flags 协议族不同，未直接比对', () => {
      // Domestic IPv6 mismatch -> notice
      const domesticV6 = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.l.google.com:19302',
            region: 'global',
            ips: ['203.0.113.16'],
            status: 'ok',
            latencyMs: 240,
          },
          {
            stunServer: 'stun:stun.chat.bilibili.com:3478',
            region: 'china',
            ips: ['2408:8000:abc:d4f1::1'],
            status: 'ok',
            latencyMs: 90,
          },
        ],
        {
          httpExitIps: ['203.0.113.16'],
          primaryCountry: 'US',
          supported: true,
        },
      );
      expect(domesticV6.status).toBe('notice');
      expect(domesticV6.protocolFamilyMismatch).toBe(true);
      expect(domesticV6.noticeReason).toBe('protocol_family_mismatch');
      expect(domesticV6.conclusion).toContain('协议族不同，未直接比对');
      expect(domesticV6.evidence).toContain('协议族不同，未直接比对');

      const stateNotice = buildStateForWebRtc(domesticV6);
      expect(generateMarkdownCard(stateNotice, { includeEnvironment: true })).toContain(
        '协议族不同，未直接比对',
      );
      expect(
        buildPurityView(stateNotice, stateNotice.ipReport).env.find((c) => c.key === 'webrtc')
          ?.text,
      ).toContain('协议族不同，未直接比对');
      expect(renderDetails(stateNotice)).toContain('协议族不同，未直接比对');

      // Global IPv6 mismatch -> maintains critical
      const globalV6 = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.cloudflare.com:3478',
            region: 'global',
            ips: ['2606:4700:4700::1111'],
            status: 'ok',
            latencyMs: 210,
          },
        ],
        {
          httpExitIps: ['203.0.113.16'],
          primaryCountry: 'US',
          supported: true,
        },
      );
      expect(globalV6.status).toBe('critical');
      expect(globalV6.protocolFamilyMismatch).toBe(true);
      expect(globalV6.conclusion).toContain('协议族不同，未直接比对');
    });

    it('Case 6: separates unknown reasons (webrtc_disabled / mdns_only / private_only / all_timeout) instead of merging into one sentence', () => {
      const disabled = evaluateWebRtcCandidates([], {
        httpExitIps: ['203.0.113.16'],
        primaryCountry: 'US',
        supported: false,
      });
      const mdnsOnly = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.l.google.com:19302',
            region: 'global',
            ips: [],
            status: 'mdns_only',
            latencyMs: 120,
          },
        ],
        { httpExitIps: ['203.0.113.16'], primaryCountry: 'US', supported: true },
      );
      const privateOnly = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.l.google.com:19302',
            region: 'global',
            ips: [],
            status: 'private_only',
            latencyMs: 120,
          },
        ],
        { httpExitIps: ['203.0.113.16'], primaryCountry: 'US', supported: true },
      );
      const allTimeout = evaluateWebRtcCandidates(
        [
          {
            stunServer: 'stun:stun.l.google.com:19302',
            region: 'global',
            ips: [],
            status: 'timeout',
            latencyMs: 3800,
          },
        ],
        { httpExitIps: ['203.0.113.16'], primaryCountry: 'US', supported: true },
      );

      expect(disabled.unknownReason).toBe('webrtc_disabled');
      expect(mdnsOnly.unknownReason).toBe('mdns_only');
      expect(privateOnly.unknownReason).toBe('private_only');
      expect(allTimeout.unknownReason).toBe('all_timeout');

      const conclusions = new Set([
        disabled.conclusion,
        mdnsOnly.conclusion,
        privateOnly.conclusion,
        allTimeout.conclusion,
      ]);
      expect(conclusions.size).toBe(4);

      const viewTexts = new Set(
        [disabled, mdnsOnly, privateOnly, allTimeout].map((r) => {
          const st = buildStateForWebRtc(r);
          return buildPurityView(st, st.ipReport).env.find((c) => c.key === 'webrtc')?.text;
        }),
      );
      expect(viewTexts.size).toBe(4);

      const timeoutDetailsHtml = renderDetails(buildStateForWebRtc(allTimeout));
      expect(timeoutDetailsHtml).toContain('STUN 探测全部超时');
      expect(timeoutDetailsHtml).not.toContain('未暴露额外公网 IP');

      const md = generateMarkdownCard(buildStateForWebRtc(disabled), {
        includeEnvironment: true,
      });
      expect(md).toContain('禁用或不支持 WebRTC');
    });

    it('closes all RTCPeerConnection instances immediately when AbortSignal fires', async () => {
      const originalWindow = globalThis.window;
      let closedCount = 0;
      let createdCount = 0;
      class HangingPeerConnection {
        onicecandidate: ((e: { candidate: null }) => void) | null = null;
        onicegatheringstatechange: (() => void) | null = null;
        iceGatheringState = 'gathering';
        constructor() {
          createdCount += 1;
        }
        createDataChannel() {
          return {};
        }
        async createOffer() {
          return { type: 'offer', sdp: '' };
        }
        async setLocalDescription() {}
        close() {
          closedCount += 1;
        }
      }
      try {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: { RTCPeerConnection: HangingPeerConnection },
        });
        const controller = new AbortController();
        const started = Date.now();
        const probePromise = runWebRtcProbe({
          timeoutMs: 5000,
          signal: controller.signal,
        });
        setTimeout(() => controller.abort(), 15);
        const result = await probePromise;
        expect(Date.now() - started).toBeLessThan(1000);
        expect(createdCount).toBe(5);
        expect(closedCount).toBeGreaterThanOrEqual(5);
        expect(result.status).toBe('unknown');
      } finally {
        if (originalWindow === undefined) {
          // @ts-expect-error test cleanup
          delete globalThis.window;
        } else {
          globalThis.window = originalWindow;
        }
      }
    });
  });
});
