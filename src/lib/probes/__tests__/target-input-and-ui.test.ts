import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import ChatGptPage, { generateMetadata as generateChatGptMetadata } from '@/app/chatgpt/page';
import ClaudePage, { generateMetadata as generateClaudeMetadata } from '@/app/claude/page';
import GeminiPage, { generateMetadata as generateGeminiMetadata } from '@/app/gemini/page';
import HomePage, { generateMetadata as generateHomeMetadata } from '@/app/page';
import { DetailsSection } from '@/components/inspector/DetailsSection';
import { UiProvider } from '@/components/layout/ToastProvider';
import {
  extractIpFromUserInput,
  parseUserTargetInput,
} from '@/components/ui/theme-tokens';
import type { FullScanState } from '@/types/ipqc';
import { evaluateEgressEndpoints, resolveSecondaryStackFromEgress } from '../egress';
import type { ExtendedIpReport } from '../orchestrator';

function toB64(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64');
}

describe('parseUserTargetInput & credential-leak protection', () => {
  it('parses pure IPv4/IPv6, bracketed IPv6, port, and CIDR accurately', () => {
    expect(parseUserTargetInput('73.158.20.5')).toEqual({
      kind: 'ip',
      ip: '73.158.20.5',
      cleaned: false,
    });
    expect(parseUserTargetInput('45.76.1.1:8080')).toEqual({
      kind: 'ip',
      ip: '45.76.1.1',
      cleaned: true,
    });
    expect(parseUserTargetInput('[2606:4700:4700::1111]:443')).toEqual({
      kind: 'ip',
      ip: '2606:4700:4700::1111',
      cleaned: true,
    });
    expect(parseUserTargetInput('2606:4700:4700:0000:0000:0000:0000:1111')).toEqual({
      kind: 'ip',
      ip: '2606:4700:4700::1111',
      cleaned: true,
    });
    expect(parseUserTargetInput('45.76.1.0/24')).toEqual({
      kind: 'ip',
      ip: '45.76.1.0',
      cleaned: true,
    });
    expect(parseUserTargetInput('45.76.1.0/99').kind).toBe('invalid');
  });

  it('extracts pure hostname from domains, domain:port, and http(s) URLs while discarding credentials and params', () => {
    expect(parseUserTargetInput('example.com')).toEqual({
      kind: 'domain',
      hostname: 'example.com',
      cleaned: false,
    });
    expect(parseUserTargetInput('node.example.com:8443')).toEqual({
      kind: 'domain',
      hostname: 'node.example.com',
      cleaned: true,
    });
    expect(
      parseUserTargetInput('https://user:secret@sub.example.com:8443/path?ip=1.2.3.4#frag'),
    ).toEqual({
      kind: 'domain',
      hostname: 'sub.example.com',
      cleaned: true,
      sourceProtocol: 'https',
    });

    // 拒绝本地域名后缀、纯数字伪域名与邮箱
    expect(parseUserTargetInput('localhost').kind).toBe('invalid');
    expect(parseUserTargetInput('router.local').kind).toBe('invalid');
    expect(parseUserTargetInput('db.internal').kind).toBe('invalid');
    expect(parseUserTargetInput('nas.home.arpa').kind).toBe('invalid');
    expect(parseUserTargetInput('999.999.999.999').kind).toBe('invalid');
    expect(parseUserTargetInput('alice@example.com').kind).toBe('invalid');
  });

  it('parses vless/trojan/socks5/ss/vmess/hysteria2 share URIs in memory and NEVER guesses IPv4 when URI parsing fails', () => {
    const vlessDomain = parseUserTargetInput(
      'vless://secret-uuid-999@example.com:443?security=tls&sni=8.8.8.8#my-node',
    );
    expect(vlessDomain).toEqual({
      kind: 'domain',
      hostname: 'example.com',
      cleaned: true,
      sourceProtocol: 'vless',
    });
    expect(JSON.stringify(vlessDomain)).not.toContain('secret-uuid-999');
    expect(JSON.stringify(vlessDomain)).not.toContain('8.8.8.8');
    expect(extractIpFromUserInput('vless://secret-uuid-999@example.com:443?sni=8.8.8.8')).toBeNull();

    expect(
      parseUserTargetInput('vless://secret-uuid@45.76.1.1:443?sni=8.8.8.8#tag'),
    ).toEqual({
      kind: 'ip',
      ip: '45.76.1.1',
      cleaned: true,
      sourceProtocol: 'vless',
    });

    expect(
      parseUserTargetInput('trojan://top-secret-pass@jp.example.net:443?allowInsecure=1#jp'),
    ).toEqual({
      kind: 'domain',
      hostname: 'jp.example.net',
      cleaned: true,
      sourceProtocol: 'trojan',
    });

    expect(parseUserTargetInput('socks5://alice:bobpass@73.158.20.5:1080')).toEqual({
      kind: 'ip',
      ip: '73.158.20.5',
      cleaned: true,
      sourceProtocol: 'socks5',
    });

    expect(
      parseUserTargetInput('hysteria2://hy-secret@hy2.example.org:443/?obfs=salamander#tag'),
    ).toEqual({
      kind: 'domain',
      hostname: 'hy2.example.org',
      cleaned: true,
      sourceProtocol: 'hysteria2',
    });

    // SIP002 ss:// & legacy base64 ss://
    expect(
      parseUserTargetInput(`ss://${toB64('aes-256-gcm:secret-pass')}@hk.example.com:8388#hk`),
    ).toEqual({
      kind: 'domain',
      hostname: 'hk.example.com',
      cleaned: true,
      sourceProtocol: 'ss',
    });
    expect(
      parseUserTargetInput(`ss://${toB64('chacha20-ietf-poly1305:pw@45.76.1.1:8388')}#node`),
    ).toEqual({
      kind: 'ip',
      ip: '45.76.1.1',
      cleaned: true,
      sourceProtocol: 'ss',
    });

    // vmess:// base64 JSON（仅提取 add 字段，丢弃 id/ps）
    const vmessPayload = toB64(
      JSON.stringify({
        v: '2',
        ps: 'Secret Remark 1.2.3.4',
        add: 'vmess.example.com',
        port: '443',
        id: 'super-secret-vmess-uuid',
      }),
    );
    const vmessParsed = parseUserTargetInput(`vmess://${vmessPayload}`);
    expect(vmessParsed).toEqual({
      kind: 'domain',
      hostname: 'vmess.example.com',
      cleaned: true,
      sourceProtocol: 'vmess',
    });
    expect(JSON.stringify(vmessParsed)).not.toContain('super-secret-vmess-uuid');

    // 畸形/解析失败的协议链接：绝不从参数或碎片里盲捞第一个 IPv4！
    const brokenCases = [
      'vless://secret-no-at.com?sni=1.2.3.4',
      'vless://secret@:443?fallback=1.2.3.4',
      'trojan://bad host@1.2.3.4:443',
      'ss://not-valid-base64!!!?ip=1.2.3.4',
      'vmess://not-valid-base64-with-1.2.3.4',
      `vmess://${toB64(JSON.stringify({ ps: '1.2.3.4', add: '' }))}`,
    ];
    for (const broken of brokenCases) {
      expect(parseUserTargetInput(broken).kind, broken).toBe('invalid');
      expect(extractIpFromUserInput(broken), broken).toBeNull();
    }
  });

  it('never leaks ?ip= node URI credentials into generateMetadata or SSR HTML across /, /claude, /chatgpt, /gemini', async () => {
    const poisonedDomainUri = 'vless://secret@example.com:443#my-node';
    const poisonedIpUri = 'vless://secret@1.2.3.4:443#my-node';

    for (const poisoned of [poisonedDomainUri, poisonedIpUri]) {
      const homeMeta = await generateHomeMetadata({
        searchParams: Promise.resolve({ ip: poisoned }),
      });
      const homeTitle =
        typeof homeMeta.title === 'string'
          ? homeMeta.title
          : JSON.stringify(homeMeta.title);
      expect(homeTitle).toBe('IP 纯净度查询 | IPQC');
      expect(homeMeta.description).not.toContain('secret');
      expect(homeMeta.description).not.toContain('vless');
      expect(homeMeta.description).not.toContain('my-node');
      expect(homeMeta.robots).toEqual({ index: false, follow: true });

      const aiMetas = await Promise.all([
        generateClaudeMetadata({ searchParams: Promise.resolve({ ip: poisoned }) }),
        generateChatGptMetadata({ searchParams: Promise.resolve({ ip: poisoned }) }),
        generateGeminiMetadata({ searchParams: Promise.resolve({ ip: poisoned }) }),
      ]);
      for (const meta of aiMetas) {
        const serialized = JSON.stringify(meta);
        expect(serialized).not.toContain('secret');
        expect(serialized).not.toContain('vless');
        expect(serialized).not.toContain('my-node');
      }

      const [claudeEl, chatgptEl, geminiEl, homeEl] = await Promise.all([
        ClaudePage({ searchParams: Promise.resolve({ ip: poisoned }) }),
        ChatGptPage({ searchParams: Promise.resolve({ ip: poisoned }) }),
        GeminiPage({ searchParams: Promise.resolve({ ip: poisoned }) }),
        HomePage({ searchParams: Promise.resolve({ ip: poisoned }) }),
      ]);
      for (const el of [claudeEl, chatgptEl, geminiEl, homeEl]) {
        const html = renderToStaticMarkup(React.createElement(UiProvider, null, el));
        expect(html).not.toContain('secret');
        expect(html).not.toContain('vless://');
        expect(html).not.toContain('my-node');
      }
    }

    // 规范化纯 IP 允许正常展示在首页标题与描述中
    const cleanHomeMeta = await generateHomeMetadata({
      searchParams: Promise.resolve({ ip: '73.158.20.5' }),
    });
    expect(cleanHomeMeta.title).toBe('IP 纯净度查询 73.158.20.5');
    expect(cleanHomeMeta.description).toContain('73.158.20.5');
  });
});

describe('DetailsSection extended server fields, RDAP direct render & neutral rendering notice', () => {
  it('renders server RDAP directly, sublease/consensus/asnTraffic/exposedServices, and neutral rendering consistency notice', () => {
    const richReport: ExtendedIpReport = {
      ip: '86.54.81.10',
      version: 4,
      isPrivate: false,
      queriedAt: '2026-12-10T01:00:00.000Z',
      cacheStatus: 'miss',
      dataFreshness: {
        offlineBuiltAt: '2026-12-10T00:00:00.000Z',
        onlineFetchedAt: '2026-12-10T01:00:00.000Z',
        onlineSource: 'engine',
        degraded: false,
      },
      score: {
        value: 50,
        grade: 'mild_risk',
        label: '偏杂',
        verdict: '偏杂',
        insufficientEvidence: false,
        evidenceCount: 6,
        baseScore: 100,
        appliedCap: { cap: 50, reason: '商业住宅代理', source: 'external' },
        breakdown: [],
      },
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      ipTypeSource: 'rdap-sublease',
      asn: { asn: 2856, org: 'British Telecommunications PLC', source: 'iptoasn' },
      geo: {
        primary: {
          source: 'dbip',
          countryCode: 'GB',
          countryName: '英国',
          city: 'London',
          timezone: 'Europe/London',
        },
        sources: [],
        hasDiscrepancy: false,
      },
      nativeCheck: {
        status: 'native',
        label: '疑似原生',
        registeredCountry: 'GB',
        locatedCountry: 'GB',
        note: '登记国与定位国一致不等于一定原生',
        source: 'nro',
      },
      neighbor: {
        cidr24: '86.54.81.0/24',
        flaggedCount: 0,
        highConfidenceCount: 0,
        ratio: 0,
        level: 'clean',
        summary: '同网段未见集中污染',
        source: 'ipsum',
      },
      flags: {
        isTor: false,
        isVpn: false,
        isProxy: true,
        isDatacenter: true,
        isMobile: false,
        isAbuser: false,
        isBot: false,
        isRelay: false,
        isBogon: false,
        ipsumHits: 0,
        inBitwire: false,
        isSubleased: true,
        isResidentialProxy: true,
      },
      signals: [],
      latencyMs: 65,
      registry: {
        registry: 'ripe',
        status: 'ok',
        handle: 'NET-86-54-81-0',
        name: 'HOSTING-SUBLEASE-NET',
        rawType: 'ASSIGNED PA',
        rdapStatus: ['allocated'],
        range: { start: '86.54.81.0', end: '86.54.81.255' },
        directRegistrant: {
          name: 'Example Cloud Hosting Ltd',
          handle: 'ORG-ECL1-RIPE',
          source: 'RIPE RDAP',
        },
        curatedMatch: {
          list: 'cloud_hosting',
          entry: 'Example Cloud Hosting Ltd',
          source: 'curated',
        },
        keywordTags: { hosting: ['hosting'], access: [], static: [] },
        rwhoisHint: false,
        officialUrl: 'https://apps.db.ripe.net/db-web-ui/query?searchtext=86.54.81.10',
      },
      subleaseInfo: {
        status: 'subleased_hosting',
        label: '运营商子段外租托管（伪双 ISP）',
        asnOrg: 'British Telecommunications PLC',
        registrantOrg: 'Example Cloud Hosting Ltd',
        evidence: 'BGP ASN 为宽带运营商，但 RDAP 直属登记属于托管商',
      },
      asnTraffic: {
        humanRatio: 0.25,
        botRatio: 0.75,
        windowDays: 30,
        source: 'Cloudflare Radar',
      },
      externalConsensus: {
        checkedSources: 3,
        succeededSources: 3,
        proxyVotes: 2,
        vpnVotes: 0,
        hostingVotes: 2,
        abuserVotes: 0,
        sources: [
          {
            id: 'src1',
            label: '多源代理库',
            status: 'hit',
            flags: ['residential_proxy'],
            scope: 'ip',
            observedAt: '2026-12-10T01:00:00Z',
          },
        ],
      },
      exposedServices: {
        ports: [22, 80, 443],
        tags: ['https'],
        cpes: [],
        observedAt: '2026-12-10T01:00:00Z',
        source: 'Shodan InternetDB',
      },
    };

    const scanState = {
      mode: 'self',
      targetIp: '86.54.81.10',
      phase: 'complete',
      progress: 100,
      whoami: null,
      ipReport: richReport,
      egress: null,
      webrtc: null,
      dns: null,
      environment: null,
      platforms: { claude: null, chatgpt: null, gemini: null },
      suggestions: [],
      headline: 'test',
      historyDiff: null,
      feedbackToken: null,
      browserSignals: {
        geolocationPermission: 'prompt',
        webdriver: false,
        headlessHints: [],
        platformConsistency: 'consistent',
        platformMismatchDetail: null,
        osLabel: 'macOS',
        browserLabel: 'Chrome 131',
        cookieEnabled: true,
        hardwareConcurrency: 8,
        deviceMemory: 8,
        webglRenderer: 'Apple M3',
        canvasHash: '12345678',
        webglHash: 'abcdef01',
        canvasConsistent: false,
        audioConsistent: true,
        webgpuInfo: {
          supported: true,
          vendor: 'apple',
          architecture: 'metal-3',
          isFallbackAdapter: false,
        },
      } as FullScanState['browserSignals'],
      startedAt: '2026-12-10T01:00:00Z',
      completedAt: '2026-12-10T01:00:02Z',
    } as FullScanState;

    const html = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(DetailsSection, {
          scanState,
          maskIp: true,
          initialMounted: true,
        }),
      ),
    );

    // 服务端 RDAP 直接展开呈现，不再展示“点开由浏览器直连”
    expect(html).toContain('服务端 RDAP 机构级脱敏直出');
    expect(html).toContain('Example Cloud Hosting Ltd');
    expect(html).toContain('HOSTING-SUBLEASE-NET');
    expect(html).toContain('机房词：hosting');
    expect(html).not.toContain('注册局暂时查不到');

    // 新增字段展示与中性提示
    expect(html).toContain('运营商子段外租托管（伪双 ISP）');
    expect(html).toContain('商业住宅代理信号');
    expect(html).toContain('ASN 近 30 天人类/机器请求比');
    expect(html).toContain('人类 25.0% · 机器 75.0%');
    expect(html).toContain('外部情报多源交叉验证');
    expect(html).toContain('近期观测到对外服务端口');
    expect(html).toContain('22, 80, 443');

    // 两次渲染一致性中性提示（不点名指纹浏览器品牌）
    expect(html).toContain('连续两次渲染哈希不一致（常见于防指纹扩展或随机噪声策略）');
    expect(html).not.toMatch(/AdsPower|Multilogin|Dolphin|BitBrowser/i);

    // 当服务端未返回 registry 且含 policy_info DNSBL 时：RDAP 默认收起走浏览器回退，PBL 展示中性策略标注
    const withoutServerRegistry = {
      ...scanState,
      ipReport: {
        ...richReport,
        registry: null,
        dnsblResults: [
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'policy_info' as ExtendedIpReport['dnsblResults'] extends Array<infer T>
              ? T extends { category: infer C }
                ? C
                : never
              : never,
            status: 'listed' as const,
            codes: ['127.0.0.11'],
            meaning: 'PBL 动态拨号禁直发策略',
          },
        ],
      },
    } as FullScanState;
    const fallbackHtml = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(DetailsSection, {
          scanState: withoutServerRegistry,
          maskIp: true,
          initialMounted: true,
        }),
      ),
    );
    expect(fallbackHtml).toContain('点开由浏览器直连 RIR RDAP（不缓存）');
    expect(fallbackHtml).not.toContain('服务端 RDAP 机构级脱敏直出');
    expect(fallbackHtml).toContain('策略说明（免扣分）');
    expect(fallbackHtml).toContain('策略标注');
  });
});

describe('resolveSecondaryStackFromEgress', () => {
  it('picks opposite-family public IP cleanly for both IPv4-primary and IPv6-primary sessions', () => {
    const egressProbe = evaluateEgressEndpoints([
      {
        id: 'ipv4',
        label: '国际 IPv4',
        category: 'ipv4',
        ip: '73.158.20.5',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 40,
        source: 'ipv4.icanhazip.com',
      },
      {
        id: 'ipv6',
        label: '国际 IPv6',
        category: 'ipv6',
        ip: '2606:4700:4700::1111',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 50,
        source: 'ipv6.icanhazip.com',
      },
    ]);

    expect(resolveSecondaryStackFromEgress('73.158.20.5', egressProbe.data)).toEqual({
      ip: '2606:4700:4700::1111',
      version: 6,
      scope: 'international',
      source: 'ipv6.icanhazip.com',
    });

    expect(resolveSecondaryStackFromEgress('2606:4700:4700::1111', egressProbe.data)).toEqual({
      ip: '73.158.20.5',
      version: 4,
      scope: 'international',
      source: 'ipv4.icanhazip.com',
    });
  });
});
