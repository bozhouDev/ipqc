/**
 * 方向 B（仪器工作台）全链路单元测试：
 * - 纯前端零依赖二维码生成（ISO/IEC 18004 定位符、固定暗点与容量边界）
 * - 同分不同命四连证（Cloudflare Radar / RDAP 双 ISP / /24 邻居 / Canvas·Audio 噪声一致性）
 * - 21 项覆盖度模型（14 自动 + 3 终端/手机 + 4 人工，只出覆盖度不改分）
 * - 透明只读终端命令（无 curl|bash、--noproxy 绝不打 Anthropic、不传变量值）
 * - 本地报错对照器（403 / 429 反向分诊 / OAuth / 人机验证 / CLI / 账号停用，零违禁词）
 * - 后端新接口：/api/whoami?f=ip、/api/cli-session/[token]（终端深度脱敏回传 + 手机扫码独立回传）
 * - /cli?m=<token> noindex 元信息与 /claude SSR 零泄露守卫
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/claude',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { GET as getCliSession, POST as postCliSession } from '@/app/api/cli-session/route';
import { POST as postCliSessionReport } from '@/app/api/cli-session/[token]/route';
import { GET as getWhoami } from '@/app/api/whoami/route';
import ClaudePage from '@/app/claude/page';
import { generateMetadata as generateCliMetadata } from '@/app/cli/page';
import { deriveClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
import { maskIpsInText } from '@/components/ui/theme-tokens';
import { UiProvider } from '@/components/layout/ToastProvider';
import {
  buildClaudeCheckupModel,
  buildEvidenceCards,
  buildTerminalDeepCommands,
  EMPTY_MANUAL_CHECKS,
  matchClaudeErrorsLocally,
} from '@/lib/ai-page/checkup-model';
import { generateQrCode } from '@/lib/ai-page/qr-svg';
import { buildAiPageView } from '@/lib/ai-page/view-model';
import { createScanOrchestrator } from '@/lib/probes/orchestrator';
import { makeReport } from '@/lib/purity/__tests__/fixtures';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import { getStorage } from '@/lib/server/storage';
import type {
  BrowserAuthenticitySignals,
  ClaudeServiceStatusPayload,
  CliSession,
  EnvironmentReport,
} from '@/types/ipqc';
import { EGRESS, makeVerdict } from './fixtures';

const SAMPLE_BROWSER_SIGNALS: BrowserAuthenticitySignals = {
  geolocationPermission: 'prompt',
  webdriver: false,
  headlessHints: [],
  platformConsistency: 'consistent',
  platformMismatchDetail: null,
  osLabel: 'macOS',
  browserLabel: 'Chrome',
  cookieEnabled: true,
  hardwareConcurrency: 8,
  deviceMemory: 8,
  webglRenderer: 'Apple M2',
  canvasHash: 'a1b2c3d4',
  webglHash: 'e5f6a7b8',
  canvasConsistent: true,
  audioConsistent: true,
  webgpuInfo: null,
};

const SAMPLE_ENV_REPORT: EnvironmentReport = {
  status: 'ok',
  consistencyScore: 95,
  chineseTraceLevel: 'low',
  headline: '环境一致',
  items: [],
  suggestions: [],
  timezoneAlignment: {
    status: 'aligned',
    browserTimezone: 'America/Los_Angeles',
    exitTimezone: 'America/Los_Angeles',
    browserOffsetMinutes: -480,
    exitOffsetMinutes: -480,
    offsetDiffMinutes: 0,
    isChinaMainlandTimezone: false,
    summary: '时区一致',
    recommendation: null,
  },
  chineseBrowserSignals: [
    {
      id: 'chinese_fonts',
      label: '候选中文字体',
      state: 'matched',
      summary: '匹配 PingFang SC',
      detail: 'Canvas 测宽匹配',
      method: 'Canvas measureText',
    },
  ],
  latencyMs: 12,
};

const OK_STATUS_PAYLOAD: ClaudeServiceStatusPayload = {
  ok: true,
  sourceUrl: 'https://status.claude.com',
  fetchedAt: '2026-12-11T08:00:00Z',
  officialUpdatedAt: '2026-12-11T08:00:00Z',
  indicator: 'none',
  description: 'All Systems Operational',
  components: [
    {
      id: '1',
      name: 'claude.ai',
      status: 'operational',
      statusLabel: '正常',
      knownStatus: true,
      updatedAt: null,
      group: false,
    },
  ],
  incidents: [],
  maintenances: [],
  cached: false,
};

describe('generateQrCode（零依赖纯前端 ISO 18004 二维码）', () => {
  it('能将短同步链接编为合法版本 3 矩阵，默认 4 模块静区、具备三个定位符与固定暗点', () => {
    const qr = generateQrCode('https://ipqc.cc/cli?m=abcd1234');
    expect(qr).not.toBeNull();
    if (!qr) return;
    expect(qr.version).toBe(3);
    expect(qr.size).toBe(29);
    expect(qr.quietZone).toBe(4);
    expect(qr.viewBoxSize).toBe(37);
    expect(qr.pathD.startsWith('M')).toBe(true);

    // 三个 7x7 定位符外框角与 3x3 实心中心校验
    for (const [tr, tc] of [
      [0, 0],
      [0, qr.size - 7],
      [qr.size - 7, 0],
    ]) {
      expect(qr.matrix[tr][tc]).toBe(true);
      expect(qr.matrix[tr + 1][tc + 1]).toBe(false);
      expect(qr.matrix[tr + 3][tc + 3]).toBe(true);
    }
    // 固定暗点 (size - 8, 8)
    expect(qr.matrix[qr.size - 8][8]).toBe(true);

    // 暗亮比合理（避免全黑/全白）
    const total = qr.size * qr.size;
    const dark = qr.matrix.flat().filter(Boolean).length;
    expect(dark / total).toBeGreaterThan(0.25);
    expect(dark / total).toBeLessThan(0.75);
  });

  it('超过 106 字节安全返回 null', () => {
    expect(generateQrCode('a'.repeat(120))).toBeNull();
  });
});

describe('buildEvidenceCards & buildClaudeCheckupModel（方向 B 视图模型）', () => {
  it('四连证如实反映实测数据，缺数时标暂缺且不编造；打码时遮蔽 /24 CIDR', () => {
    const richReport = makeReport({
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      asnTraffic: {
        humanRatio: 0.92,
        botRatio: 0.08,
        windowDays: 7,
        source: 'Cloudflare Radar',
      },
      subleaseInfo: {
        status: 'native_isp',
        label: '宽带运营商原生归属',
        asnOrg: 'Example Cable',
        registrantOrg: 'Example Cable',
        evidence: 'RDAP 与 ASN 一致',
      },
      neighbor: {
        cidr24: '203.0.113.0/24',
        flaggedCount: 0,
        highConfidenceCount: 0,
        ratio: 0,
        level: 'clean',
        summary: '同段干净',
        source: 'offline',
      },
    });

    const cards = buildEvidenceCards({
      report: richReport,
      browserSignals: SAMPLE_BROWSER_SIGNALS,
      isScanning: false,
      maskIp: true,
    });
    expect(cards).toHaveLength(4);
    expect(cards[0]).toMatchObject({ id: 'radar', tone: 'ok', headline: '人类流量 92%' });
    expect(cards[1]).toMatchObject({ id: 'rdap', tone: 'ok', headline: '真家宽 · 双 ISP', href: '#faq-dual-isp' });
    expect(cards[2]).toMatchObject({ id: 'neighbor', tone: 'ok', headline: '/24 邻居 0 标记' });
    expect(cards[2].source).not.toContain('203.0.113.0');
    expect(cards[3]).toMatchObject({ id: 'fingerprint', tone: 'ok', headline: 'Canvas/Audio 一致' });

    // 缺少 asnTraffic 且指纹噪声不一致时的诚实反馈
    const sparseCards = buildEvidenceCards({
      report: makeReport({ asnTraffic: null }),
      browserSignals: { ...SAMPLE_BROWSER_SIGNALS, canvasConsistent: false },
      isScanning: false,
      maskIp: false,
    });
    expect(sparseCards[0]).toMatchObject({ tone: 'neutral', headline: '人类流量 暂缺' });
    expect(sparseCards[3]).toMatchObject({ tone: 'bad', headline: 'Canvas/Audio 不一致' });
  });

  it('21 项覆盖度实时联动人工勾选与三端回传，中文信号保持中性不扣分', () => {
    const report = makeReport();
    const verdict = makeVerdict();
    const assessment = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: report,
      verdict,
      egress: EGRESS,
    });
    const statusView = deriveClaudeStatusView(OK_STATUS_PAYLOAD, false);

    const base = buildClaudeCheckupModel({
      report,
      assessment,
      verdict,
      egress: EGRESS,
      environment: SAMPLE_ENV_REPORT,
      browserSignals: SAMPLE_BROWSER_SIGNALS,
      drift: null,
      statusView,
      statusLoading: false,
      cliLinkage: null,
      cliDeep: null,
      mobileSync: null,
      manualChecks: EMPTY_MANUAL_CHECKS,
      maskIp: false,
      isScanning: false,
    });
    expect(base.coverageTotal).toBe(21);
    expect(base.autoRows).toHaveLength(14);
    expect(base.interactiveRows).toHaveLength(3);
    expect(base.paths.checkedCount).toBe(1);

    const cnRow = base.autoRows.find((r) => r.id === 'cn');
    expect(cnRow?.tone).toBe('neutral');
    expect(cnRow?.note).toContain('为什么不扣分');

    const withPathsAndManual = buildClaudeCheckupModel({
      report,
      assessment,
      verdict,
      egress: EGRESS,
      environment: SAMPLE_ENV_REPORT,
      browserSignals: SAMPLE_BROWSER_SIGNALS,
      drift: null,
      statusView,
      statusLoading: false,
      cliLinkage: {
        status: 'matched',
        browserIp: report.ip,
        cliIp: report.ip,
        egressRelation: 'exact',
      },
      cliDeep: {
        anthropicIp: report.ip,
        anthropicLoc: 'US',
        anthropicColo: 'SJC',
        noproxyIp: report.ip,
        noproxyCountryCode: 'US',
        noproxyCountryName: '美国',
        cliIpv6: null,
        proxyEnvNames: ['HTTPS_PROXY', 'NO_PROXY'],
        noProxyHasLocalhost: true,
        baseUrlIsOfficial: true,
        reportedAt: '2026-12-11T08:00:00Z',
      },
      mobileSync: {
        mobileIp: report.ip,
        mobileCountry: '美国',
        mobileCountryCode: 'US',
        mobileIpType: '住宅宽带',
        mobileHitAt: '2026-12-11T08:01:00Z',
      },
      manualChecks: {
        kill_switch: true,
        browser_profile: true,
        extensions: false,
        mobile_vpn: false,
      },
      maskIp: false,
      isScanning: false,
    });
    expect(withPathsAndManual.interactiveDoneCount).toBe(3);
    expect(withPathsAndManual.manualDoneCount).toBe(2);
    expect(withPathsAndManual.paths.checkedCount).toBe(3);
    expect(withPathsAndManual.coverageDone).toBe(base.coverageDone + 5);
  });
});

describe('buildTerminalDeepCommands & matchClaudeErrorsLocally', () => {
  it('终端只读命令无 curl|bash、--noproxy 仅打本站、只取变量名不取值', () => {
    const cmds = buildTerminalDeepCommands('https://ipqc.cc', 'abcd1234');
    expect(cmds.unix).not.toMatch(/\|\s*(?:ba)?sh/);
    expect(cmds.unix).not.toContain('curl -sS');
    expect(cmds.unix).toContain("--noproxy '*' \"https://ipqc.cc/api/whoami?f=ip\"");
    expect(cmds.unix).not.toMatch(/--noproxy[^\n]*anthropic/);
    expect(cmds.unix).toContain('cut -d= -f1');
    expect(cmds.unix).toContain('https://ipqc.cc/api/cli-session/$T');
    expect(cmds.unix).toContain('^$|^https://api\\.anthropic\\.com(:443)?(/.*)?$');
    expect(cmds.powershell).toContain('-NoProxy "https://ipqc.cc/api/whoami?f=ip"');
    expect(cmds.claudeCodePrompt).toContain('不要修改任何文件');
  });

  it('Codex P1/P2 回归：三端按同目标严格比对、不臆断 TUN、压缩 IPv6 打码、偶数中位数与 unknown 时区', () => {
    // 1. 压缩 IPv6 打码（同时保留时间戳）
    const masked = maskIpsInText('出口 2400:3200::1 于 14:28:09 记录', true);
    expect(masked).not.toContain('2400:3200::1');
    expect(masked).toContain('14:28:09');

    // 2. 浏览器 Claude=8.8.8.8，终端本站=8.8.8.8 但终端 Anthropic=9.9.9.9 -> 必须判冲突
    const report = makeReport({ ip: '8.8.8.8' });
    const verdict = makeVerdict({
      seenIp: '8.8.8.8',
      targetIp: '8.8.8.8',
      seenCountry: 'US',
      endpoints: [
        { id: '1', role: 'a', host: 'claude.ai', reachable: true, ip: '8.8.8.8', country: 'US', colo: 'SJC', httpStatus: 200, latencyMs: 10, status: 'ok', detail: '' },
        { id: '2', role: 'b', host: 'api.anthropic.com', reachable: true, ip: '8.8.8.8', country: 'US', colo: 'SJC', httpStatus: 401, latencyMs: 20, status: 'ok', detail: '' },
        { id: '3', role: 'c', host: 'platform.claude.com', reachable: true, ip: '8.8.8.8', country: 'US', colo: 'SJC', httpStatus: 200, latencyMs: 30, status: 'ok', detail: '' },
        { id: '4', role: 'd', host: 'console.anthropic.com', reachable: true, ip: '8.8.8.8', country: 'US', colo: 'SJC', httpStatus: 200, latencyMs: 40, status: 'ok', detail: '' },
      ],
    });
    const checkup = buildClaudeCheckupModel({
      report,
      siteIp: '8.8.8.8',
      assessment: null,
      verdict,
      egress: EGRESS,
      environment: {
        ...SAMPLE_ENV_REPORT,
        timezoneAlignment: {
          ...SAMPLE_ENV_REPORT.timezoneAlignment!,
          status: 'unknown',
        },
      },
      browserSignals: SAMPLE_BROWSER_SIGNALS,
      drift: null,
      statusView: null,
      statusLoading: false,
      cliLinkage: {
        status: 'matched',
        browserIp: '8.8.8.8',
        cliIp: '8.8.8.8',
        egressRelation: 'exact',
      },
      cliDeep: {
        anthropicIp: '9.9.9.9',
        anthropicLoc: 'JP',
        anthropicColo: 'NRT',
        noproxyIp: '1.1.1.1',
        noproxyCountryCode: null,
        noproxyCountryName: null,
        reportedAt: '2026-12-11T08:00:00Z',
      },
      mobileSync: {
        mobileIp: '4.4.4.4',
        mobileCountryCode: null,
        mobileHitAt: '2026-12-11T08:01:00Z',
      },
      manualChecks: EMPTY_MANUAL_CHECKS,
      maskIp: false,
      isScanning: false,
    });

    expect(checkup.paths.terminal.tone).toBe('bad');
    expect(checkup.interactiveRows[0].tone).toBe('bad');
    expect(checkup.interactiveRows[0].value).toContain('出口冲突');
    // 仅有直连 IP 不得臆断 TUN 已接管
    expect(checkup.interactiveRows[1].value).not.toContain('TUN 已接管');
    // 手机缺地区码时不得判跨区
    expect(checkup.paths.mobile.tone).toBe('neutral');
    expect(checkup.paths.mobile.headline).not.toContain('跨区');
    // 4 域延迟 [10,20,30,40] 偶数中位数 = 25ms
    expect(checkup.autoRows.find((r) => r.id === 'reach')?.value).toContain('中位 25ms');
    // timezone unknown 不计入已测且不误报一致
    const tzRow = checkup.autoRows.find((r) => r.id === 'tz');
    expect(tzRow?.measured).toBe(false);
    expect(tzRow?.value).not.toContain('一致');
  });

  it('本地报错对照器精准分类 403 / 429 反向分诊 / OAuth / 账号停用且无违禁词', () => {
    const report = makeReport();
    const verdict = makeVerdict();
    const assessment = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: report,
      verdict,
      egress: EGRESS,
    });
    const view = buildAiPageView({
      platformName: 'Claude',
      assessment,
      verdict,
      report,
      egress: EGRESS,
      webrtc: null,
      maskIp: true,
      includeTerminal: true,
    });
    const statusView = deriveClaudeStatusView(OK_STATUS_PAYLOAD, false);
    const ctx = {
      phase: 'ready' as const,
      isScanning: false,
      view,
      assessment,
      verdict,
      report,
      statusView,
      statusLoading: false,
      cliDeep: {
        noProxyHasLocalhost: false,
        reportedAt: '2026-12-11T08:00:00Z',
      },
      maskIp: true,
    };

    const r429 = matchClaudeErrorsLocally('Error 429: You have reached your message limit', ctx);
    expect(r429.some((c) => c.id === 'limit429')).toBe(true);
    expect(r429[0].emptySignalNote).toContain('切换出口 IP 不会增加额度');

    const rOauth = matchClaudeErrorsLocally('OAuth callback failed localhost:54545 ECONNREFUSED', ctx);
    expect(rOauth.some((c) => c.id === 'oauth')).toBe(true);
    expect(rOauth[0].signals[0].tone).toBe('warn');

    const rDisabled = matchClaudeErrorsLocally('Your account has been disabled', ctx);
    expect(rDisabled.some((c) => c.id === 'disabled')).toBe(true);
    expect(rDisabled[0].boundaryNote).toContain('第三方');

    const r403 = matchClaudeErrorsLocally('HTTP 403 Forbidden', ctx);
    expect(r403.some((c) => c.id === 'region403')).toBe(true);

    const allJson = JSON.stringify([r429, rOauth, rDisabled, r403]);
    expect(allJson).not.toMatch(/能用|保证不封|保活|clash|sing-box|mihomo/i);
    expect(allJson).not.toContain('203.0.113.16');
  });
});

describe('后端新接口：whoami?f=ip & /api/cli-session/[token]（终端深度脱敏 + 手机扫码独立回传）', () => {
  it('GET /api/whoami?f=ip 返回纯文本 IP 且带 no-store', async () => {
    const res = await getWhoami(
      new Request('https://ipqc.cc/api/whoami?f=ip', {
        headers: { 'x-forwarded-for': '73.158.20.10' },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect((await res.text()).trim()).toBe('73.158.20.10');
  });

  it('终端深度回传仅保留白名单变量名（丢弃任何密钥值），手机同步独立写入且不覆盖终端数据', async () => {
    const createRes = await postCliSession(
      new Request('https://ipqc.cc/api/cli-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '73.158.20.11',
        },
        body: JSON.stringify({ browserIp: '73.158.20.11', browserCountry: '美国' }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CliSession;

    // 1. 终端 curl urlencoded 回传（故意夹带敏感变量名与赋值尝试）
    const form = new URLSearchParams({
      a: 'ip=73.158.20.11&loc=US&colo=SJC',
      b: '73.158.20.11',
      c: 'none',
      d: 'HTTPS_PROXY,NO_PROXY,ANTHROPIC_API_KEY,HTTP_PROXY=http://user:pass@1.2.3.4:7890,SECRET_TOKEN',
      e1: '1',
      e2: '1',
    });
    const cliPost = await postCliSessionReport(
      new Request(`https://ipqc.cc/api/cli-session/${created.token}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': 'curl/8.7.1',
          'x-forwarded-for': '73.158.20.11',
        },
        body: form.toString(),
      }),
      { params: Promise.resolve({ token: created.token }) },
    );
    expect(cliPost.status).toBe(200);
    expect(await cliPost.text()).toContain('IPQC 终端只读核对已回传');

    // 2. 手机浏览器 JSON 同步回传（不得覆盖已写入的 cliDeep）
    const mobilePost = await postCliSessionReport(
      new Request(`https://ipqc.cc/api/cli-session/${created.token}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-forwarded-for': '45.76.9.22',
        },
        body: JSON.stringify({
          channel: 'mobile',
          claudeIp: '45.76.9.22',
          claudeCountry: 'JP',
          claudeColo: 'NRT',
        }),
      }),
      { params: Promise.resolve({ token: created.token }) },
    );
    expect(mobilePost.status).toBe(200);
    const mobileResJson = (await mobilePost.json()) as Record<string, unknown>;
    // P1-1: 手机响应只返回自身回执，绝不泄露桌面会话 IP 或终端数据
    expect(mobileResJson.ok).toBe(true);
    expect(mobileResJson.session).toBeUndefined();
    expect(JSON.stringify(mobileResJson)).not.toContain('73.158.20.11');

    // 3. 查询会话：两者同时存在且绝不含任何凭据或非白名单变量
    const getRes = await getCliSession(
      new Request(`https://ipqc.cc/api/cli-session?t=${created.token}`),
    );
    expect(getRes.status).toBe(200);
    const finalSession = (await getRes.json()) as CliSession;
    expect(finalSession.cliDeep?.anthropicIp).toBe('73.158.20.11');
    expect(finalSession.cliDeep?.anthropicLoc).toBe('US');
    expect(finalSession.cliDeep?.anthropicColo).toBe('SJC');
    expect(finalSession.cliDeep?.proxyEnvNames).toEqual(['HTTPS_PROXY', 'NO_PROXY']);
    expect(finalSession.cliDeep?.noProxyHasLocalhost).toBe(true);
    expect(finalSession.cliDeep?.baseUrlIsOfficial).toBe(true);
    expect(JSON.stringify(finalSession)).not.toContain('ANTHROPIC_API_KEY');
    expect(JSON.stringify(finalSession)).not.toContain('user:pass');
    expect(finalSession.mobileSync?.mobileIp).toBe('45.76.9.22');
    expect(finalSession.mobileSync?.mobileClaudeCountry).toBe('JP');

    // 4. P1-3: 超大请求体按字节流拦截并返回 413
    const hugeRes = await postCliSessionReport(
      new Request(`https://ipqc.cc/api/cli-session/${created.token}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '45.76.9.23' },
        body: JSON.stringify({ pad: 'x'.repeat(3000) }),
      }),
      { params: Promise.resolve({ token: created.token }) },
    );
    expect(hugeRes.status).toBe(413);

    // 5. P1-1: 令牌过期后 GET 严格拒绝（404）且零泄露
    const storage = getStorage();
    const rawStored = await storage.getCliSession(created.token);
    if (rawStored) {
      await storage.saveCliSession({ ...rawStored, expiresAt: Date.now() - 1000 });
    }
    const expiredGet = await getCliSession(
      new Request(`https://ipqc.cc/api/cli-session?t=${created.token}`),
    );
    expect(expiredGet.status).toBe(404);
    expect(await expiredGet.text()).not.toContain('73.158.20.11');
  });
});

describe('SEO 与 SSR 边界守卫（/claude 与 /cli?m=）', () => {
  it('P1-5 回归：分流出口后台全量升级晚于 complete 到达时，保持 complete 状态与评分不回退', async () => {
    const siteReport = makeReport({ ip: '73.158.20.11' });
    const splitOffline = makeReport({ ip: '8.8.8.8', asnTraffic: null });
    const splitFull = makeReport({
      ip: '8.8.8.8',
      asnTraffic: { humanRatio: 0.88, botRatio: 0.12, windowDays: 30, source: 'Cloudflare Radar' },
    });

    let resolveFullUpgrade!: (res: Response) => void;
    const fullUpgradePromise = new Promise<Response>((resolve) => {
      resolveFullUpgrade = resolve;
    });

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/whoami')) {
        return new Response(
          JSON.stringify({
            ip: '73.158.20.11',
            version: 4,
            isPrivate: false,
            detectedVia: 'cf-connecting-ip',
            cfCountry: 'US',
            timestamp: '2026-12-11T08:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/api/ip/8.8.8.8?offline=1')) {
        return new Response(JSON.stringify(splitOffline), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/ip/8.8.8.8')) {
        return fullUpgradePromise;
      }
      return new Response(JSON.stringify(siteReport), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const states: Array<{ phase: string; score: number | null; humanRatio: number | null }> = [];
    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: null,
      collectEnvironmentSnapshot: async () => ({
        timezone: 'America/Los_Angeles',
        dateOffsetMinutes: -480,
        intlOffsetMinutes: -480,
        language: 'en-US',
        languages: ['en-US'],
        intlLocale: 'en-US',
        userAgent: 'Mozilla/5.0',
        platform: 'MacIntel',
        simplifiedChineseFonts: [],
        traditionalChineseFonts: [],
        fontProbeSupported: true,
        chineseVoiceCount: 0,
        totalVoiceCount: 0,
        speechVoiceLangs: [],
        speechVoicesSupported: true,
        speechVoicesChecked: true,
        currencySample: { cny: '¥1,000.00', usd: '$1,000.00' },
        flagEmojiSupported: true,
        flagEmoji: { supported: true, rendersAsFlagGlyph: true, note: 'ok' },
        osFamily: 'macos',
      }),
      collectBrowserSignals: async () => SAMPLE_BROWSER_SIGNALS,
      probeRunners: {
        claude: async () => ({
          traceReachable: true,
          traceIp: '8.8.8.8',
          traceCountry: 'US',
          traceColo: 'SJC',
          apiHttpStatus: 401,
          apiBodySnippet: null,
          apiError: null,
          latencyMs: 12,
        }),
        chatgpt: async () => ({
          traceReachable: true,
          traceIp: '73.158.20.11',
          traceCountry: 'US',
          traceColo: 'SJC',
          apiHttpStatus: 200,
          cookieConsentRequired: false,
          unsupportedCountryFlag: false,
          apiBodySnippet: null,
          apiError: null,
          latencyMs: 10,
        }),
        gemini: async () => ({
          seenIp: '73.158.20.11',
          seenCountry: 'US',
          apiHttpStatus: 400,
          apiKeyInvalidSeen: true,
          locationUnsupportedSeen: false,
          apiBodySnippet: null,
          apiError: null,
          latencyMs: 10,
        }),
      },
      onUpdate: (s) => {
        states.push({
          phase: s.phase,
          score: s.aiAssessments?.claude?.score ?? null,
          humanRatio: s.extraEgressReports?.['8.8.8.8']?.asnTraffic?.humanRatio ?? null,
        });
      },
    });

    const completed = await orch.startSelfScan({
      skipAi: false,
      skipDns: true,
      skipWebRtc: true,
      skipEgress: true,
      egressProfile: 'ai',
      enrichSplitPlatformExit: true,
    });
    expect(completed.phase).toBe('complete');
    expect(completed.aiAssessments?.claude?.score).toBeTypeOf('number');
    const origTiming = completed.scanTiming;

    // 模拟后台全量报告在 complete 之后晚到
    resolveFullUpgrade(
      new Response(JSON.stringify(splitFull), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await new Promise((r) => setTimeout(r, 30));

    const after = orch.getState();
    expect(after.phase).toBe('complete');
    expect(after.aiAssessments?.claude?.score).toBeTypeOf('number');
    expect(after.extraEgressReports?.['8.8.8.8']?.asnTraffic?.humanRatio).toBe(0.88);
    expect(after.scanTiming).toEqual(origTiming);
    // 收口后不得出现回退 probing 的中间态
    const firstCompleteIdx = states.findIndex((x) => x.phase === 'complete');
    expect(firstCompleteIdx).toBeGreaterThanOrEqual(0);
    expect(states.slice(firstCompleteIdx).every((x) => x.phase === 'complete')).toBe(true);
  });

  it('/claude SSR 不泄露动态工作台与环境变量字面名，/cli?m= 返回 noindex', async () => {
    const claudeEl = await ClaudePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(React.createElement(UiProvider, null, claudeEl));
    expect(html).toContain('Claude IP 检测');
    expect(html).not.toContain('qc-wb');
    expect(html).not.toContain('ANTHROPIC_BASE_URL');
    expect(html).not.toContain('data-claude-status-card');

    const cliNormalMeta = await generateCliMetadata({ searchParams: Promise.resolve({}) });
    expect(cliNormalMeta.robots).toBeUndefined();
    const cliMobileMeta = await generateCliMetadata({
      searchParams: Promise.resolve({ m: 'abcd1234' }),
    });
    expect(cliMobileMeta.robots).toEqual({ index: false, follow: true });
    expect(cliMobileMeta.alternates?.canonical).toBe('/cli');
  });
});
