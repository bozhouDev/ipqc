import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildExternalConsensus,
  IntelAdapters,
  mapProxyCheckPayloadToOutcome,
  parseProxyCheckResponsePayload,
  PROXYCHECK_CACHE_SOURCE,
  PROXYCHECK_CACHE_TTL_MS,
} from '../src/adapters';
import { loadEngineConfig } from '../src/config';
import { EngineStorage } from '../src/db';
import { UnboundDnsblService } from '../src/dnsbl';
import { isIpInCidr, isIpInCidrList, parseIp } from '../src/ip-utils';
import { getQuotaDayUtcMinus7, getQuotaHourUtcMinus7 } from '../src/resilience';
import { createEngineServer, extractWhoamiClientIp, runEngineInspect } from '../src/server';

function makeCleanDnsbl(): UnboundDnsblService {
  return new UnboundDnsblService('127.0.0.1', 5335, () => ({
    async resolve4(hostname) {
      if (hostname.startsWith('2.0.0.127.')) return ['127.0.0.2'];
      const err = new Error('ENOTFOUND') as Error & { code: string };
      err.code = 'ENOTFOUND';
      throw err;
    },
  }));
}

function makeFakeReq(
  remoteAddress: string | undefined,
  headers: Record<string, string> = {},
): IncomingMessage {
  return {
    headers,
    socket: { remoteAddress },
  } as unknown as IncomingMessage;
}

describe('proxycheck v2 full-chain mapping, 4-state votes & replay variants', () => {
  it('maps all structural variants (labeled VPN, generic VPN/66, SOCKS/HTTP/Compromised/Open Proxy, TOR, WireGuard/OpenVPN/unknown, proxy=no) and never leaks risk', () => {
    const observedAt = '2026-12-10T12:00:00.000Z';
    const expectedExpiresAt = '2026-12-13T12:00:00.000Z';

    // 1. VPN + operator.name（100 份真实样本结构变体之一）
    const labeledVpnRaw = {
      status: 'ok',
      '198.51.100.10': {
        asn: 'AS9009',
        provider: 'Example Provider',
        proxy: 'yes',
        type: 'VPN',
        risk: 73,
        operator: {
          name: 'TunnelBear',
          url: 'https://www.tunnelbear.com/',
          anonymity: 'medium',
          popularity: 'high',
          protocols: ['WireGuard', 'OpenVPN'],
        },
      },
    };
    const labeledParsed = parseProxyCheckResponsePayload(labeledVpnRaw, '198.51.100.10', observedAt);
    expect(labeledParsed.ok).toBe(true);
    if (labeledParsed.ok) {
      expect('risk' in (labeledParsed.payload as unknown as Record<string, unknown>)).toBe(false);
      const out = mapProxyCheckPayloadToOutcome(labeledParsed.payload, { cached: false });
      expect(out.isVpn).toBe(true);
      expect(out.isTor).toBeNull();
      expect(out.vpnService).toBe('TunnelBear');
      expect(out.vpnServiceSource).toBe('proxycheck');
      expect(out.vpnRole).toBe('external_labeled');
      expect(out.proxyHint).toBeNull();
      expect(out.upstreamObservedAt).toBe(observedAt);
      expect(out.cacheExpiresAt).toBe(expectedExpiresAt);
      expect(out.vote).toMatchObject({
        id: 'proxycheck',
        status: 'hit',
        flags: ['vpn'],
        vpnService: 'TunnelBear',
        vpnRole: 'external_labeled',
        detail: 'proxycheck 标为 VPN（TunnelBear）',
        cached: false,
        cachedAt: null,
      });
      const cons = buildExternalConsensus([out.vote]);
      expect(cons.vpnVotes).toBe(1);
      expect(cons.proxyVotes).toBe(0);
      expect(cons.hostingVotes).toBe(0);
      expect(cons.abuserVotes).toBe(0);
      expect(cons.torVotes).toBe(0);
    }

    // 2. 泛标 VPN/66（无 operator.name 或空白 name）：绝不打任何标记、不并入布尔值
    for (const genericVariant of [
      { status: 'ok', '198.51.100.11': { proxy: 'yes', type: 'VPN', risk: 66 } },
      { status: 'ok', '198.51.100.11': { proxy: 'yes', type: 'VPN', risk: 66, operator: { name: '   ' } } },
    ]) {
      const parsed = parseProxyCheckResponsePayload(genericVariant, '198.51.100.11', observedAt);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        const out = mapProxyCheckPayloadToOutcome(parsed.payload, { cached: false });
        expect(out.isVpn).toBeNull();
        expect(out.isTor).toBeNull();
        expect(out.vpnService).toBeNull();
        expect(out.vpnServiceSource).toBeNull();
        expect(out.vpnRole).toBeNull();
        expect(out.proxyHint).toBeNull();
        expect(out.vote).toMatchObject({
          status: 'clean',
          flags: [],
          detail: 'proxycheck：VPN/机房类泛标',
          rawType: 'VPN',
        });
        const cons = buildExternalConsensus([out.vote]);
        expect(cons.vpnVotes).toBe(0);
        expect(cons.proxyVotes).toBe(0);
        expect(cons.hostingVotes).toBe(0);
        expect(cons.abuserVotes).toBe(0);
      }
    }

    // 3. 代理类型（SOCKS / SOCKS4 / SOCKS5 含 operator / HTTP / HTTPS / Compromised Server / Open Proxy）
    for (const proxyType of ['SOCKS', 'SOCKS4', 'SOCKS5', 'HTTP', 'HTTPS', 'Compromised Server', 'Open Proxy']) {
      const raw = {
        status: 'ok',
        '198.51.100.12': {
          proxy: 'yes',
          type: proxyType,
          risk: 66,
          ...(proxyType === 'SOCKS5' ? { operator: { name: 'ExampleProxyNet' } } : {}),
        },
      };
      const parsed = parseProxyCheckResponsePayload(raw, '198.51.100.12', observedAt);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        const out = mapProxyCheckPayloadToOutcome(parsed.payload, { cached: false });
        expect(out.isVpn).toBeNull();
        expect(out.isTor).toBeNull();
        expect(out.vpnService).toBeNull();
        expect(out.proxyHint).toEqual({
          source: 'proxycheck',
          type: proxyType,
          observedAt,
        });
        expect(out.vote).toMatchObject({
          status: 'hit',
          flags: [],
          proxyHintType: proxyType,
          detail: `proxycheck 标为代理（${proxyType}）`,
          rawType: proxyType,
        });
        const cons = buildExternalConsensus([out.vote]);
        expect(cons.proxyVotes).toBe(0);
        expect(cons.vpnVotes).toBe(0);
        expect(cons.abuserVotes).toBe(0);
      }
    }

    // 4. TOR（不区分大小写）
    for (const torType of ['TOR', 'tor', 'Tor']) {
      const raw = {
        status: 'ok',
        '198.51.100.13': { proxy: 'yes', type: torType, risk: 100, operator: { name: 'TOR' } },
      };
      const parsed = parseProxyCheckResponsePayload(raw, '198.51.100.13', observedAt);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        const out = mapProxyCheckPayloadToOutcome(parsed.payload, { cached: false });
        expect(out.isTor).toBe(true);
        expect(out.isVpn).toBeNull();
        expect(out.vote).toMatchObject({
          status: 'hit',
          flags: ['tor'],
          detail: 'proxycheck 标为 Tor 出口',
        });
        const cons = buildExternalConsensus([out.vote]);
        expect(cons.torVotes).toBe(1);
        expect(cons.proxyVotes).toBe(0);
        expect(cons.vpnVotes).toBe(0);
      }
    }

    // 5. WireGuard / OpenVPN / 未知 type：不打任何标记，rawType 与 detail 原文保留
    for (const rawType of ['WireGuard', 'OpenVPN', 'CustomRelayXYZ']) {
      const raw = {
        status: 'ok',
        '198.51.100.14': { proxy: 'yes', type: rawType, risk: 66 },
      };
      const parsed = parseProxyCheckResponsePayload(raw, '198.51.100.14', observedAt);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        const out = mapProxyCheckPayloadToOutcome(parsed.payload, { cached: false });
        expect(out.isVpn).toBeNull();
        expect(out.isTor).toBeNull();
        expect(out.proxyHint).toBeNull();
        expect(out.vote).toMatchObject({
          status: 'clean',
          flags: [],
          rawType,
          detail: `proxycheck：${rawType}`,
        });
      }
    }

    // 6. proxy: "no"（含 Residential / Wireless / Business）
    for (const cleanType of ['Residential', 'Wireless', 'Business']) {
      const raw = {
        status: 'ok',
        '198.51.100.15': { proxy: 'no', type: cleanType, risk: 0 },
      };
      const parsed = parseProxyCheckResponsePayload(raw, '198.51.100.15', observedAt);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        const out = mapProxyCheckPayloadToOutcome(parsed.payload, { cached: false });
        expect(out.isVpn).toBeNull();
        expect(out.isTor).toBeNull();
        expect(out.proxyHint).toBeNull();
        expect(out.vote.status).toBe('clean');
        expect(out.vote.flags).toEqual([]);
        expect(out.vote.detail).toBeUndefined();
      }
    }

    // 7. 无效响应与拒绝响应精确区分 unavailableReason
    expect(parseProxyCheckResponsePayload(null, '198.51.100.16', observedAt)).toMatchObject({
      ok: false,
      reason: 'invalid_response',
    });
    expect(
      parseProxyCheckResponsePayload({ status: 'error', message: 'Invalid IP' }, '198.51.100.16', observedAt),
    ).toMatchObject({
      ok: false,
      reason: 'invalid_response',
    });
    expect(
      parseProxyCheckResponsePayload(
        { status: 'denied', message: 'Your daily query limit has been reached.' },
        '198.51.100.16',
        observedAt,
      ),
    ).toMatchObject({
      ok: false,
      reason: 'quota_exhausted',
    });
    expect(
      parseProxyCheckResponsePayload(
        { status: 'denied', message: 'Invalid API key provided.' },
        '198.51.100.16',
        observedAt,
      ),
    ).toMatchObject({
      ok: false,
      reason: 'http_error',
    });
    expect(
      parseProxyCheckResponsePayload(
        { status: 'ok', '198.51.100.16': { type: 'VPN' } },
        '198.51.100.16',
        observedAt,
      ),
    ).toMatchObject({
      ok: false,
      reason: 'invalid_response',
    });
  });

  it('merges proxycheck into runEngineInspect end-to-end (VPN+operator, generic VPN/66, SOCKS5 hint, TOR + Anycast guard, Apple relay ownListConcluded skip, other-source single-hit, ipapi.is zero calls & stale cache ignored)', async () => {
    const cfg = loadEngineConfig({
      ENGINE_SHARED_SECRET: 'test-secret',
      PROXYCHECK_API_KEY: 'pc-test-key',
      ABUSEIPDB_API_KEY: 'abuse-test-key',
      PROXYCHECK_SHADOW_MODE: 'false',
    });

    const storage = new EngineStorage('');
    // 预写入 ipapi.is 旧缓存，验证引擎绝不读取它
    await storage.setIntelCache(
      'ipapi_is',
      'ip',
      '45.78.72.10',
      {
        isVpn: true,
        vpnService: 'StaleIpapiVpn',
        org: 'StaleIpapiOrg',
        geo: { source: 'ipapi.is', countryCode: 'ZZ', countryName: 'Stale' },
      },
      24 * 60 * 60 * 1000,
    );

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('api.ipquery.io/45.78.72.10')) {
        return new Response(
          JSON.stringify({
            ip: '45.78.72.10',
            isp: { asn: 'AS25820', org: 'IT7 Networks' },
            location: { country_code: 'US', country: 'United States' },
            risk: { is_mobile: false, is_vpn: false, is_tor: false, is_proxy: false, is_datacenter: false, risk_score: 5 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.ipquery.io/45.78.72.11')) {
        return new Response(
          JSON.stringify({
            ip: '45.78.72.11',
            isp: { asn: 'AS25820', org: 'IT7 Networks' },
            location: { country_code: 'US', country: 'United States' },
            risk: { is_mobile: false, is_vpn: false, is_tor: false, is_proxy: false, is_datacenter: false, risk_score: 0 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.ipquery.io/45.78.72.12')) {
        return new Response(
          JSON.stringify({
            ip: '45.78.72.12',
            isp: { asn: 'AS7922', org: 'Comcast' },
            location: { country_code: 'US', country: 'United States' },
            risk: { is_mobile: false, is_vpn: false, is_tor: false, is_proxy: false, is_datacenter: false, risk_score: 0 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.ipquery.io/45.78.72.13')) {
        return new Response(
          JSON.stringify({
            ip: '45.78.72.13',
            isp: { asn: 'AS25820', org: 'IT7 Networks' },
            location: { country_code: 'US', country: 'United States' },
            risk: { is_mobile: false, is_vpn: false, is_tor: false, is_proxy: false, is_datacenter: false, risk_score: 0 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.ipquery.io/45.78.72.14')) {
        // 其他源（ipquery）单中 is_proxy=true，proxycheck 为干净
        return new Response(
          JSON.stringify({
            ip: '45.78.72.14',
            isp: { asn: 'AS396319', org: 'Oxylabs' },
            location: { country_code: 'US', country: 'United States' },
            risk: { is_mobile: false, is_vpn: false, is_tor: false, is_proxy: true, is_datacenter: true, risk_score: 30 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.ipquery.io/1.1.1.1')) {
        return new Response(
          JSON.stringify({
            ip: '1.1.1.1',
            isp: { asn: 'AS13335', org: 'Cloudflare' },
            location: { country_code: 'AU', country: 'Australia' },
            risk: { is_mobile: false, is_vpn: false, is_tor: false, is_proxy: false, is_datacenter: true, risk_score: 0 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.abuseipdb.com')) {
        const isSingleHit = url.includes('45.78.72.14');
        return new Response(
          JSON.stringify({
            data: { abuseConfidenceScore: isSingleHit ? 85 : 0, usageType: 'Commercial', isTor: false },
          }),
          { status: 200 },
        );
      }
      if (url.includes('proxycheck.io/v2/45.78.72.10')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            '45.78.72.10': { proxy: 'yes', type: 'VPN', risk: 73, operator: { name: 'IPVanish' } },
          }),
          { status: 200 },
        );
      }
      if (url.includes('proxycheck.io/v2/45.78.72.11')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            '45.78.72.11': { proxy: 'yes', type: 'VPN', risk: 66 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('proxycheck.io/v2/45.78.72.12')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            '45.78.72.12': { proxy: 'yes', type: 'SOCKS5', risk: 66, operator: { name: 'DemoProxy' } },
          }),
          { status: 200 },
        );
      }
      if (url.includes('proxycheck.io/v2/45.78.72.13')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            '45.78.72.13': { proxy: 'yes', type: 'TOR', risk: 100, operator: { name: 'TOR' } },
          }),
          { status: 200 },
        );
      }
      if (url.includes('proxycheck.io/v2/45.78.72.14')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            '45.78.72.14': { proxy: 'no', type: 'Business', risk: 0 },
          }),
          { status: 200 },
        );
      }
      if (url.includes('proxycheck.io/v2/1.1.1.1')) {
        // 即使上游误标 Anycast DNS 为 TOR，引擎也必须保护 isTor 不置 true
        return new Response(
          JSON.stringify({
            status: 'ok',
            '1.1.1.1': { proxy: 'yes', type: 'TOR', risk: 100 },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const dnsbl = makeCleanDnsbl();
    await dnsbl.runRfc5782SelfCheck();
    const adapters = new IntelAdapters(cfg, fetchMock);

    // Case 1: VPN + operator.name（同时验证 ipapi.is 缓存未被读取）
    const rVpn = await runEngineInspect(
      { ip: '45.78.72.10', needRegistry: false },
      { config: cfg, storage, dnsbl, adapters },
    );
    expect('ok' in rVpn && rVpn.ok).toBe(true);
    if ('ok' in rVpn) {
      expect(rVpn.isVpn).toBe(true);
      expect(rVpn.vpnService).toBe('IPVanish');
      expect(rVpn.vpnServiceSource).toBe('proxycheck');
      expect(rVpn.vpnRole).toBe('external_labeled');
      expect(rVpn.isProxy).toBe(false);
      expect(rVpn.isDatacenter).toBe(false);
      expect(rVpn.isAbuser).toBeNull();
      expect(rVpn.riskScore).toBe(5); // 仅来自 ipquery，绝非 proxycheck 的 73
      expect(rVpn.org).toBe('IT7 Networks');
      expect(rVpn.upstreamObservedAt).toBeTruthy();
      expect(rVpn.cacheExpiresAt).toBeTruthy();
      expect(Date.parse(rVpn.cacheExpiresAt!) - Date.parse(rVpn.upstreamObservedAt!)).toBe(PROXYCHECK_CACHE_TTL_MS);
      expect(rVpn.externalConsensus?.vpnVotes).toBe(1);
      expect(rVpn.externalConsensus?.proxyVotes).toBe(0);
    }

    // Case 2: 泛标 VPN/66 -> 绝不污染任何布尔值或投票
    const rGeneric = await runEngineInspect(
      { ip: '45.78.72.11', needRegistry: false },
      { config: cfg, storage, dnsbl, adapters },
    );
    expect('ok' in rGeneric && rGeneric.ok).toBe(true);
    if ('ok' in rGeneric) {
      expect(rGeneric.isVpn).toBe(false);
      expect(rGeneric.isProxy).toBe(false);
      expect(rGeneric.isDatacenter).toBe(false);
      expect(rGeneric.isAbuser).toBeNull();
      expect(rGeneric.vpnService).toBeNull();
      expect(rGeneric.vpnServiceSource).toBeNull();
      expect(rGeneric.vpnRole).toBeNull();
      expect(rGeneric.proxyHint).toBeNull();
      expect(rGeneric.riskScore).toBe(0);
      expect(rGeneric.externalConsensus?.vpnVotes).toBe(0);
      expect(rGeneric.externalConsensus?.proxyVotes).toBe(0);
      expect(rGeneric.externalConsensus?.hostingVotes).toBe(0);
      expect(rGeneric.externalConsensus?.abuserVotes).toBe(0);
      const pcVote = rGeneric.externalConsensus?.sources.find((s) => s.id === 'proxycheck');
      expect(pcVote?.status).toBe('clean');
      expect(pcVote?.detail).toBe('proxycheck：VPN/机房类泛标');
    }

    // Case 3: SOCKS5 -> 写独立 proxyHint，绝不进 isProxy 或 proxyVotes
    const rSocks = await runEngineInspect(
      { ip: '45.78.72.12', needRegistry: false },
      { config: cfg, storage, dnsbl, adapters },
    );
    expect('ok' in rSocks && rSocks.ok).toBe(true);
    if ('ok' in rSocks) {
      expect(rSocks.isProxy).toBe(false);
      expect(rSocks.isVpn).toBe(false);
      expect(rSocks.proxyHint?.source).toBe('proxycheck');
      expect(rSocks.proxyHint?.type).toBe('SOCKS5');
      expect(rSocks.externalConsensus?.proxyVotes).toBe(0);
      const pcVote = rSocks.externalConsensus?.sources.find((s) => s.id === 'proxycheck');
      expect(pcVote?.flags).toEqual([]);
      expect(pcVote?.proxyHintType).toBe('SOCKS5');
      expect(pcVote?.detail).toBe('proxycheck 标为代理（SOCKS5）');
    }

    // Case 4: TOR -> 打通 isTor=true + torVotes=1
    const rTor = await runEngineInspect(
      { ip: '45.78.72.13', needRegistry: false },
      { config: cfg, storage, dnsbl, adapters },
    );
    expect('ok' in rTor && rTor.ok).toBe(true);
    if ('ok' in rTor) {
      expect(rTor.isTor).toBe(true);
      expect(rTor.externalConsensus?.torVotes).toBe(1);
      const pcVote = rTor.externalConsensus?.sources.find((s) => s.id === 'proxycheck');
      expect(pcVote?.flags).toEqual(['tor']);
      expect(pcVote?.detail).toBe('proxycheck 标为 Tor 出口');
    }

    // Case 5: 公共 Anycast DNS 1.1.1.1 保护逻辑：不因 proxycheck 单源 TOR 置 isTor=true
    const rAnycast = await runEngineInspect(
      { ip: '1.1.1.1', needRegistry: false },
      { config: cfg, storage, dnsbl, adapters },
    );
    expect('ok' in rAnycast && rAnycast.ok).toBe(true);
    if ('ok' in rAnycast) {
      expect(rAnycast.isTor).toBe(false);
      expect(rAnycast.isVpn).toBe(false);
    }

    // Case 6: 其他源单中（ipquery 判 proxy+hosting, AbuseIPDB 判 abuser）照常生效
    const rOtherSingle = await runEngineInspect(
      { ip: '45.78.72.14', needRegistry: false },
      { config: cfg, storage, dnsbl, adapters },
    );
    expect('ok' in rOtherSingle && rOtherSingle.ok).toBe(true);
    if ('ok' in rOtherSingle) {
      expect(rOtherSingle.isProxy).toBe(true);
      expect(rOtherSingle.isDatacenter).toBe(true);
      expect(rOtherSingle.isAbuser).toBe(true);
      expect(rOtherSingle.externalConsensus?.proxyVotes).toBe(1);
      expect(rOtherSingle.externalConsensus?.hostingVotes).toBe(1);
      expect(rOtherSingle.externalConsensus?.abuserVotes).toBe(1);
    }

    // Case 7: Apple 中继 / 自有名单已下结论（ownListConcluded: true）-> 跳过 proxycheck，不发上游请求
    const proxyCallsBeforeSkip = fetchMock.mock.calls.filter(([u]) => String(u).includes('proxycheck.io')).length;
    const rRelaySkip = await runEngineInspect(
      { ip: '45.78.72.15', needRegistry: false, ownListConcluded: true },
      { config: cfg, storage, dnsbl, adapters },
    );
    const proxyCallsAfterSkip = fetchMock.mock.calls.filter(([u]) => String(u).includes('proxycheck.io')).length;
    expect(proxyCallsAfterSkip).toBe(proxyCallsBeforeSkip);
    expect('ok' in rRelaySkip && rRelaySkip.ok).toBe(true);
    if ('ok' in rRelaySkip) {
      const pcVote = rRelaySkip.externalConsensus?.sources.find((s) => s.id === 'proxycheck');
      expect(pcVote?.status).toBe('skipped');
      expect(pcVote?.skipReason).toBe('own_list_concluded');
      expect(rRelaySkip.externalConsensus?.skippedSources).toBe(1);
      expect(rRelaySkip.source).not.toContain('proxycheck.io');
    }

    // 整条流程绝不请求 ipapi.is
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('ipapi.is'))).toBe(false);
  });

  it('invalidates legacy proxycheck caches without operator/schemaVersion=2 and enforces strict 72h TTL from upstream observedAt', async () => {
    const cfg = loadEngineConfig({
      PROXYCHECK_API_KEY: 'pc-cache-key',
      PROXYCHECK_SHADOW_MODE: 'false',
    });
    const storage = new EngineStorage('');
    const ip = parseIp('45.78.72.20')!;
    const t0 = Date.parse('2026-12-10T10:00:00.000Z');

    // 1. 预写入旧命名空间缓存（proxycheck:ip:...，无 operator）
    await storage.setIntelCache(
      'proxycheck',
      'ip',
      ip.normalized,
      { isProxy: true, type: 'VPN', risk: 73, observedAt: new Date(t0).toISOString() },
      24 * 60 * 60 * 1000,
      new Date(t0).toISOString(),
      new Date(t0 + 24 * 60 * 60 * 1000).toISOString(),
      t0,
    );
    // 2. 再往 v2 命名空间写入缺少 schemaVersion=2 的脏旧缓存
    await storage.setIntelCache(
      PROXYCHECK_CACHE_SOURCE,
      'ip',
      ip.normalized,
      { isProxy: true, type: 'VPN', risk: 73, observedAt: new Date(t0).toISOString() },
      24 * 60 * 60 * 1000,
      new Date(t0).toISOString(),
      new Date(t0 + 24 * 60 * 60 * 1000).toISOString(),
      t0,
    );

    let fetchCount = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      fetchCount += 1;
      return new Response(
        JSON.stringify({
          status: 'ok',
          '45.78.72.20': { proxy: 'yes', type: 'VPN', risk: 73, operator: { name: 'Hide.me' } },
        }),
        { status: 200 },
      );
    });
    const adapters = new IntelAdapters(cfg, fetchMock);

    // 首次查询：旧缓存必须失效，发 1 次新请求
    const first = await adapters.queryProxyCheck(ip, storage, { nowMs: t0 });
    expect(fetchCount).toBe(1);
    expect(first.isVpn).toBe(true);
    expect(first.vpnService).toBe('Hide.me');
    expect(first.vote.cached).toBe(false);
    expect(first.vote.cachedAt).toBeNull();
    expect(first.upstreamObservedAt).toBe('2026-12-10T10:00:00.000Z');
    expect(first.cacheExpiresAt).toBe('2026-12-13T10:00:00.000Z');

    // +30h 再次查询：命中 v2 缓存，不发请求，且 cacheExpiresAt 严格保持 T0+72h（绝不续期）
    const tPlus30h = t0 + 30 * 60 * 60 * 1000;
    const second = await adapters.queryProxyCheck(ip, storage, { nowMs: tPlus30h });
    expect(fetchCount).toBe(1);
    expect(second.vote.cached).toBe(true);
    expect(second.vote.cachedAt).toBe('2026-12-10T10:00:00.000Z');
    expect(second.upstreamObservedAt).toBe('2026-12-10T10:00:00.000Z');
    expect(second.cacheExpiresAt).toBe('2026-12-13T10:00:00.000Z');

    // +72h + 1s：缓存严格过期，重新请求上游并刷新到期时间
    const tExpired = t0 + PROXYCHECK_CACHE_TTL_MS + 1000;
    const third = await adapters.queryProxyCheck(ip, storage, { nowMs: tExpired });
    expect(fetchCount).toBe(2);
    expect(third.vote.cached).toBe(false);
    expect(third.upstreamObservedAt).toBe(new Date(tExpired).toISOString());
    expect(third.cacheExpiresAt).toBe(new Date(tExpired + PROXYCHECK_CACHE_TTL_MS).toISOString());
  });

  it('distinguishes timeout, invalid_response (bad JSON), http_error, circuit_open, not_configured, and private_ip skip', async () => {
    const storage = new EngineStorage('');

    // private / RFC 5737 address skipped directly
    const privCfg = loadEngineConfig({ PROXYCHECK_API_KEY: 'k', PROXYCHECK_SHADOW_MODE: 'false' });
    const privAdapters = new IntelAdapters(privCfg, vi.fn<typeof fetch>());
    const privRes = await privAdapters.queryProxyCheck(parseIp('198.51.100.1')!, storage);
    expect(privRes.vote.status).toBe('skipped');
    expect(privRes.vote.skipReason).toBe('private_ip');

    // not_configured when shadow disabled & no key
    const noKeyCfg = loadEngineConfig({ PROXYCHECK_SHADOW_MODE: 'false' });
    const noKeyAdapters = new IntelAdapters(noKeyCfg, vi.fn<typeof fetch>());
    const noKeyRes = await noKeyAdapters.queryProxyCheck(parseIp('45.78.72.30')!, storage);
    expect(noKeyRes.vote.status).toBe('unavailable');
    expect(noKeyRes.vote.unavailableReason).toBe('not_configured');

    // invalid JSON -> invalid_response (绝不当成干净)
    const badJsonFetch = vi.fn<typeof fetch>(async () => new Response('<html>502 Bad Gateway</html>', { status: 200 }));
    const badJsonAdapters = new IntelAdapters(privCfg, badJsonFetch);
    const badJsonRes = await badJsonAdapters.queryProxyCheck(parseIp('45.78.72.31')!, storage);
    expect(badJsonRes.vote.status).toBe('unavailable');
    expect(badJsonRes.vote.unavailableReason).toBe('invalid_response');

    // AbortError -> timeout
    const timeoutFetch = vi.fn<typeof fetch>(async () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    });
    const timeoutAdapters = new IntelAdapters(privCfg, timeoutFetch);
    const timeoutRes = await timeoutAdapters.queryProxyCheck(parseIp('45.78.72.32')!, storage);
    expect(timeoutRes.vote.status).toBe('unavailable');
    expect(timeoutRes.vote.unavailableReason).toBe('timeout');

    // HTTP 500 -> http_error; HTTP 429 -> quota_exhausted + circuit_open on next call
    const errFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('45.78.72.33')) return new Response('err', { status: 500 });
      return new Response('rate limit', { status: 429, headers: { 'retry-after': '120' } });
    });
    const errAdapters = new IntelAdapters(privCfg, errFetch);
    const r500 = await errAdapters.queryProxyCheck(parseIp('45.78.72.33')!, storage);
    expect(r500.vote.status).toBe('unavailable');
    expect(r500.vote.unavailableReason).toBe('http_error');

    const r429 = await errAdapters.queryProxyCheck(parseIp('45.78.72.34')!, storage);
    expect(r429.vote.status).toBe('unavailable');
    expect(r429.vote.unavailableReason).toBe('quota_exhausted');

    const rOpen = await errAdapters.queryProxyCheck(parseIp('45.78.72.35')!, storage);
    expect(rOpen.vote.status).toBe('unavailable');
    expect(rOpen.vote.unavailableReason).toBe('circuit_open');
  });
});

describe('UTC-7 persistent quota, callClass priority, shadow mode, /health & /v1/whoami trust boundary', () => {
  it('rolls quota day strictly at 12:00 AM UTC-07:00 and persists across EngineStorage restarts', async () => {
    // 边界验证：06:59:59.999Z 仍属于前一日 UTC-7；07:00:00.000Z 切入当日 UTC-7
    const beforeBoundary = Date.parse('2026-12-10T06:59:59.999Z');
    const afterBoundary = Date.parse('2026-12-10T07:00:00.000Z');
    const utcMidnight = Date.parse('2026-12-10T00:00:01.000Z');
    expect(getQuotaDayUtcMinus7(utcMidnight)).toBe('2026-12-09');
    expect(getQuotaDayUtcMinus7(beforeBoundary)).toBe('2026-12-09');
    expect(getQuotaHourUtcMinus7(beforeBoundary)).toBe('2026-12-09T23');
    expect(getQuotaDayUtcMinus7(afterBoundary)).toBe('2026-12-10');
    expect(getQuotaHourUtcMinus7(afterBoundary)).toBe('2026-12-10T00');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-quota-test-'));
    const quotaFile = path.join(tmpDir, 'quota.json');
    try {
      const cfg = loadEngineConfig({
        PROXYCHECK_API_KEY: 'pc-key',
        PROXYCHECK_SHADOW_MODE: 'false',
        PROXYCHECK_API_DAILY_LIMIT: '2',
        ENGINE_QUOTA_STATE_FILE: quotaFile,
      });
      const okFetch = vi.fn<typeof fetch>(async (input) => {
        const ip = decodeURIComponent(String(input).split('/v2/')[1].split('?')[0]);
        return new Response(JSON.stringify({ status: 'ok', [ip]: { proxy: 'no', type: 'Residential' } }), {
          status: 200,
        });
      });

      // 实例 1 在 2026-12-09 (UTC-7) 消耗全部 2 次额度
      const storage1 = new EngineStorage('', quotaFile);
      const adapters1 = new IntelAdapters(cfg, okFetch);
      const a1 = await adapters1.queryProxyCheck(parseIp('45.78.72.40')!, storage1, { nowMs: utcMidnight });
      const a2 = await adapters1.queryProxyCheck(parseIp('45.78.72.41')!, storage1, { nowMs: beforeBoundary });
      expect(a1.vote.status).toBe('clean');
      expect(a2.vote.status).toBe('clean');

      // 模拟引擎重启：新建实例 2 读同一 quotaFile，仍在 2026-12-09 (UTC-7) 必须拒绝第 3 次（绝不重启清零！）
      const storage2 = new EngineStorage('', quotaFile);
      const adapters2 = new IntelAdapters(cfg, okFetch);
      const a3 = await adapters2.queryProxyCheck(parseIp('45.78.72.42')!, storage2, { nowMs: beforeBoundary });
      expect(a3.vote.status).toBe('unavailable');
      expect(a3.vote.unavailableReason).toBe('quota_exhausted');
      expect(okFetch).toHaveBeenCalledTimes(2);

      // 跨越 UTC-7 零点（07:00:00Z -> 2026-12-10），新额度日放行
      const a4 = await adapters2.queryProxyCheck(parseIp('45.78.72.42')!, storage2, { nowMs: afterBoundary });
      expect(a4.vote.status).toBe('clean');
      expect(okFetch).toHaveBeenCalledTimes(3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces callClass priority thresholds (self_check > ip_lookup > tools_api)', async () => {
    const cfg = loadEngineConfig({
      PROXYCHECK_API_KEY: 'pc-key',
      PROXYCHECK_SHADOW_MODE: 'false',
      PROXYCHECK_API_DAILY_LIMIT: '10',
      // 默认 tools_api=0.6(6), ip_lookup=0.85(8), self_check=1.0(10)
    });
    const storage = new EngineStorage('');
    const okFetch = vi.fn<typeof fetch>(async (input) => {
      const ip = decodeURIComponent(String(input).split('/v2/')[1].split('?')[0]);
      return new Response(JSON.stringify({ status: 'ok', [ip]: { proxy: 'no', type: 'Business' } }), {
        status: 200,
      });
    });
    const adapters = new IntelAdapters(cfg, okFetch);
    const nowMs = Date.parse('2026-12-10T15:00:00.000Z');

    // tools_api 可用到 6 次（60%），第 7 次被限流
    for (let i = 1; i <= 6; i += 1) {
      const r = await adapters.queryProxyCheck(parseIp(`45.78.73.${i}`)!, storage, {
        callClass: 'tools_api',
        nowMs,
      });
      expect(r.vote.status).toBe('clean');
    }
    const toolsBlocked = await adapters.queryProxyCheck(parseIp('45.78.73.7')!, storage, {
      callClass: 'tools_api',
      nowMs,
    });
    expect(toolsBlocked.vote.status).toBe('unavailable');
    expect(toolsBlocked.vote.unavailableReason).toBe('quota_exhausted');
    expect(toolsBlocked.vote.detail).toContain('tools_api');

    // ip_lookup 仍可用到 8 次（85% -> floor(8.5)=8），第 9 次被限流
    for (let i = 7; i <= 8; i += 1) {
      const r = await adapters.queryProxyCheck(parseIp(`45.78.73.${i}`)!, storage, {
        callClass: 'ip_lookup',
        nowMs,
      });
      expect(r.vote.status).toBe('clean');
    }
    const lookupBlocked = await adapters.queryProxyCheck(parseIp('45.78.73.9')!, storage, {
      callClass: 'ip_lookup',
      nowMs,
    });
    expect(lookupBlocked.vote.status).toBe('unavailable');
    expect(lookupBlocked.vote.unavailableReason).toBe('quota_exhausted');
    expect(lookupBlocked.vote.detail).toContain('ip_lookup');

    // self_check 仍可用到 10 次（100%），第 11 次才耗尽
    for (let i = 9; i <= 10; i += 1) {
      const r = await adapters.queryProxyCheck(parseIp(`45.78.73.${i}`)!, storage, {
        callClass: 'self_check',
        nowMs,
      });
      expect(r.vote.status).toBe('clean');
    }
    const selfBlocked = await adapters.queryProxyCheck(parseIp('45.78.73.11')!, storage, {
      callClass: 'self_check',
      nowMs,
    });
    expect(selfBlocked.vote.status).toBe('unavailable');
    expect(selfBlocked.vote.unavailableReason).toBe('quota_exhausted');
    expect(selfBlocked.vote.detail).toContain('今日额度已用完');
    expect(okFetch).toHaveBeenCalledTimes(10);
  });

  it('tracks shadow mode demand, peak hour, own-list skips & quota skips without calling upstream, and exposes them in /health without leaking secrets', async () => {
    const cfg = loadEngineConfig({
      ENGINE_SHARED_SECRET: 'secret-never-leak',
      PROXYCHECK_API_KEY: 'pc-key-never-leak',
      PROXYCHECK_SHADOW_MODE: 'true',
      PROXYCHECK_API_DAILY_LIMIT: '3',
    });
    expect(cfg.proxyCheckShadowMode).toBe(true);

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('shadow mode must never call upstream proxycheck');
    });
    const storage = new EngineStorage('');
    const dnsbl = makeCleanDnsbl();
    await dnsbl.runRfc5782SelfCheck();
    const adapters = new IntelAdapters(cfg, fetchMock);

    const nowMs = Date.now();
    const quotaDay = getQuotaDayUtcMinus7(nowMs);
    const curHour = getQuotaHourUtcMinus7(nowMs);

    // 1. 自有名单跳过 2 次
    await adapters.queryProxyCheck(parseIp('45.78.74.1')!, storage, { ownListConcluded: true, nowMs });
    await adapters.queryProxyCheck(parseIp('45.78.74.2')!, storage, { ownListConcluded: true, nowMs });

    // 2. 4 个不同 IP 触发 shadow 需求（前 3 个在限额内，第 4 个触发模拟额度跳过）+ 重复 IP 72h 去重
    await adapters.queryProxyCheck(parseIp('45.78.74.10')!, storage, { callClass: 'self_check', nowMs });
    await adapters.queryProxyCheck(parseIp('45.78.74.10')!, storage, { callClass: 'self_check', nowMs }); // 72h 去重不重复计
    await adapters.queryProxyCheck(parseIp('45.78.74.11')!, storage, { callClass: 'self_check', nowMs });
    await adapters.queryProxyCheck(parseIp('45.78.74.12')!, storage, { callClass: 'self_check', nowMs });
    await adapters.queryProxyCheck(parseIp('45.78.74.13')!, storage, { callClass: 'self_check', nowMs }); // 超限

    expect(fetchMock).not.toHaveBeenCalled();

    const server = createEngineServer({ config: cfg, storage, dnsbl, adapters });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        proxycheck: {
          quotaDay: string;
          quotaTimezone: string;
          used: number;
          limit: number;
          remaining: number;
          shadowMode: boolean;
          shadow: {
            totalDemand: number;
            peakHourlyDemand: number;
            peakHour: string | null;
            skippedOwnList: number;
            skippedQuota: number;
          };
          effectiveLimits: { self_check: number; ip_lookup: number; tools_api: number };
        };
        env: {
          proxyCheckApiKeyConfigured: boolean;
          proxyCheckDailyLimit: number;
          proxyCheckDailyLimitFromEnv: boolean;
          proxyCheckShadowMode: boolean;
          proxyCheckShadowModeFromEnv: boolean;
        };
      };

      expect(body.ok).toBe(true);
      expect(body.proxycheck.quotaDay).toBe(quotaDay);
      expect(body.proxycheck.quotaTimezone).toBe('UTC-07:00');
      expect(body.proxycheck.used).toBe(0);
      expect(body.proxycheck.limit).toBe(3);
      expect(body.proxycheck.shadowMode).toBe(true);
      expect(body.proxycheck.shadow.totalDemand).toBe(4);
      expect(body.proxycheck.shadow.peakHourlyDemand).toBe(4);
      expect(body.proxycheck.shadow.peakHour).toBe(curHour);
      expect(body.proxycheck.shadow.skippedOwnList).toBe(2);
      expect(body.proxycheck.shadow.skippedQuota).toBe(1);
      expect(body.env.proxyCheckApiKeyConfigured).toBe(true);
      expect(body.env.proxyCheckDailyLimit).toBe(3);
      expect(body.env.proxyCheckDailyLimitFromEnv).toBe(true);
      expect(body.env.proxyCheckShadowMode).toBe(true);
      expect(body.env.proxyCheckShadowModeFromEnv).toBe(true);

      const raw = JSON.stringify(body);
      expect(raw).not.toContain('secret-never-leak');
      expect(raw).not.toContain('pc-key-never-leak');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('hardens /v1/whoami forwarded header trust boundary against spoofed headers from untrusted direct peers', async () => {
    expect(isIpInCidr(parseIp('172.18.0.5')!, '172.16.0.0/12')).toBe(true);
    expect(isIpInCidr(parseIp('45.78.72.10')!, '172.16.0.0/12')).toBe(false);
    expect(isIpInCidrList(parseIp('::ffff:127.0.0.1')!, ['127.0.0.1/8'])).toBe(true);

    // 1. 公网直连伪造 CF-Connecting-IP / X-Forwarded-For / X-Real-IP -> 全部忽略，回退 socket
    const spoofed = extractWhoamiClientIp(
      makeFakeReq('45.78.72.55', {
        'cf-connecting-ip': '8.8.8.8',
        'x-forwarded-for': '1.1.1.1',
        'x-real-ip': '9.9.9.9',
      }),
    );
    expect(spoofed.parsed.normalized).toBe('45.78.72.55');
    expect(spoofed.detectedVia).toBe('socket');
    expect(spoofed.trustedProxy).toBe(false);
    expect(spoofed.forwardedHeadersTrusted).toBe(false);
    expect(spoofed.ignoredUntrustedForwardHeaders).toBe(true);

    // 2. 受信任容器代理（172.18.0.2）转发 CF-Connecting-IP -> 采信并标明受信任
    const trustedCf = extractWhoamiClientIp(
      makeFakeReq('172.18.0.2', { 'cf-connecting-ip': '45.78.72.88' }),
    );
    expect(trustedCf.parsed.normalized).toBe('45.78.72.88');
    expect(trustedCf.detectedVia).toBe('cf-connecting-ip');
    expect(trustedCf.trustedProxy).toBe(true);
    expect(trustedCf.forwardedHeadersTrusted).toBe(true);
    expect(trustedCf.ignoredUntrustedForwardHeaders).toBe(false);

    // 3. 受信任代理收到客户端前置伪造 XFF：自右向左剥离受信任代理，拒绝伪造最左 IP
    const trustedXff = extractWhoamiClientIp(
      makeFakeReq('10.0.0.5', { 'x-forwarded-for': '198.51.100.1, 45.78.72.99, 172.18.0.3' }),
    );
    expect(trustedXff.parsed.normalized).toBe('45.78.72.99');
    expect(trustedXff.detectedVia).toBe('x-forwarded-for');
    expect(trustedXff.trustedProxy).toBe(true);
    expect(trustedXff.forwardedHeadersTrusted).toBe(true);

    // 4. TRUSTED_PROXIES=none 通过真实 HTTP 服务验证：即使本机 127.0.0.1 发 X-Forwarded-For 也被忽略
    const strictCfg = loadEngineConfig({ TRUSTED_PROXIES: 'none' });
    const storage = new EngineStorage('');
    const dnsbl = makeCleanDnsbl();
    const adapters = new IntelAdapters(strictCfg);
    const server = createEngineServer({ config: strictCfg, storage, dnsbl, adapters });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const res = await fetch(`http://127.0.0.1:${port}/v1/whoami`, {
        headers: {
          'cf-connecting-ip': '8.8.8.8',
          'x-forwarded-for': '1.1.1.1',
          'x-real-ip': '9.9.9.9',
        },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ip: string;
        detectedVia: string;
        trustedProxy: boolean;
        forwardedHeadersTrusted: boolean;
        ignoredUntrustedForwardHeaders: boolean;
      };
      expect(body.ip).toBe('127.0.0.1');
      expect(body.detectedVia).toBe('socket');
      expect(body.trustedProxy).toBe(false);
      expect(body.forwardedHeadersTrusted).toBe(false);
      expect(body.ignoredUntrustedForwardHeaders).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
