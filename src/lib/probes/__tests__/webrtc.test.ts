import { describe, expect, it } from 'vitest';
import type { WebRtcCandidateResult } from '@/types/ipqc';
import { evaluateWebRtcCandidates, parseIceCandidateLine } from '../webrtc';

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
  });
});
