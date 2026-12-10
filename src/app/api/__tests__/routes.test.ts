import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { GET as getCliSession, POST as postCliSession } from '@/app/api/cli-session/route';
import { GET as getCliText } from '@/app/api/cli-text/route';
import { POST as postFeedback } from '@/app/api/feedback/route';
import { GET as getIpByParam } from '@/app/api/ip/[ip]/route';
import { GET as getIp } from '@/app/api/ip/route';
import { GET as getVersion } from '@/app/api/version/route';
import { GET as getWhoami } from '@/app/api/whoami/route';
import { ANTHROPIC_DIRECT_CHECK_CMD } from '@/lib/probes/anthropic-probe-cmd';
import { middleware } from '@/middleware';
import nextConfig from '../../../../next.config';
import type { CliSession, IpReport, VersionInfo, WhoamiResponse } from '@/types/ipqc';

const HAS_REAL_DATASETS = fs.existsSync(
  path.join(process.cwd(), 'data', 'manifest.json')
);

describe('API route handlers & middleware integration', () => {
  it('GET /api/whoami extracts Cloudflare IP and sets no-store', async () => {
    const req = new Request('http://localhost:3000/api/whoami', {
      headers: {
        'cf-connecting-ip': '73.158.20.5',
        'cf-ipcountry': 'US',
        'cf-ray': '12345-SJC',
      },
    });
    const res = await getWhoami(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const data = (await res.json()) as WhoamiResponse;
    expect(data.ip).toBe('73.158.20.5');
    expect(data.detectedVia).toBe('cf-connecting-ip');
    expect(data.cfCountry).toBe('US');
    expect(data.cfColo).toBe('SJC');
  });

  it('GET /api/version exposes commit, builtAt, and offline dataset summary', async () => {
    const res = await getVersion();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const data = (await res.json()) as VersionInfo;
    expect(data.name).toBe('ipqc');
    expect(typeof data.commit).toBe('string');
    expect(typeof data.builtAt).toBe('string');
    if (HAS_REAL_DATASETS) {
      expect(data.datasets.loaded).toBe(true);
      expect(data.datasets.sources['origin-asn']?.records).toBeGreaterThan(100_000);
      expect(data.datasets.sources['dbip-lite']?.records).toBeGreaterThan(1_000_000);
    } else {
      expect(typeof data.datasets.loaded).toBe('boolean');
    }
  });

  it('GET /api/ip & /api/ip/[ip] validate IPs, score IPv4/IPv6 accurately, and issue feedback tokens', async () => {
    const badRes = await getIpByParam(
      new Request('http://localhost:3000/api/ip/not-an-ip'),
      { params: Promise.resolve({ ip: 'not-an-ip' }) }
    );
    expect(badRes.status).toBe(400);

    const resClean = await getIpByParam(
      new Request('http://localhost:3000/api/ip/73.158.20.5?offline=1'),
      { params: Promise.resolve({ ip: '73.158.20.5' }) }
    );
    expect(resClean.status).toBe(200);
    expect(resClean.headers.get('cache-control')).toContain('no-store');
    const cleanReport = (await resClean.json()) as IpReport;
    expect(cleanReport.ip).toBe('73.158.20.5');
    expect(cleanReport.version).toBe(4);
    expect(cleanReport.feedbackToken).toBeTruthy();
    if (HAS_REAL_DATASETS) {
      expect(cleanReport.score.value).toBe(100);
      expect(cleanReport.ipType).toBe('residential');
      expect(cleanReport.geo.sources.length).toBeGreaterThanOrEqual(2);
    }

    const resTor = await getIp(
      new Request('http://localhost:3000/api/ip?ip=204.8.96.141&offline=1')
    );
    expect(resTor.status).toBe(200);
    const torReport = (await resTor.json()) as IpReport;
    expect(torReport.ip).toBe('204.8.96.141');
    if (HAS_REAL_DATASETS) {
      expect(torReport.score.value).not.toBeNull();
      expect(torReport.score.value!).toBeLessThanOrEqual(30);
      expect(torReport.flags.isTor).toBe(true);
    }

    const resV6 = await getIpByParam(
      new Request('http://localhost:3000/api/ip/2606%3A4700%3A4700%3A%3A1111?offline=1'),
      { params: Promise.resolve({ ip: '2606%3A4700%3A4700%3A%3A1111' }) }
    );
    expect(resV6.status).toBe(200);
    const v6Report = (await resV6.json()) as IpReport;
    expect(v6Report.version).toBe(6);
    if (HAS_REAL_DATASETS) {
      expect(v6Report.asn.asn).toBe(13335);
    }
  });

  it('CLI session linkage flow: POST /api/cli-session -> GET /api/cli-text?t= -> GET /api/cli-session?t=', async () => {
    const createRes = await postCliSession(
      new Request('http://localhost:3000/api/cli-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'ipqc.cc' },
        body: JSON.stringify({ browserIp: '73.158.20.5', browserCountry: 'US' }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CliSession;
    expect(created.status).toBe('waiting');
    expect(created.token).toMatch(/^[a-z0-9]{8}$/);
    expect(created.command).toContain(`/cli?t=${created.token}`);
    expect(created.anthropicCommand).toContain('api.anthropic.com/v1/models');
    expect(created.anthropicCommand).toContain('cdn-cgi/trace');
    expect(created.anthropicCommand).toContain('--max-time 6');
    expect(ANTHROPIC_DIRECT_CHECK_CMD).toContain('cdn-cgi/trace');
    expect(created.command).not.toMatch(/\|\s*(ba)?sh/);

    // 模拟终端 curl 走不同代理出口 (45.76.1.1)
    const cliTextRes = await getCliText(
      new Request(`http://localhost:3000/api/cli-text?t=${created.token}`, {
        headers: {
          'user-agent': 'curl/8.7.1',
          'x-forwarded-for': '45.76.1.1',
          host: 'ipqc.cc',
        },
      })
    );
    expect(cliTextRes.status).toBe(200);
    expect(cliTextRes.headers.get('cache-control')).toContain('no-store');
    const txt = await cliTextRes.text();
    expect(txt).toContain('45.76.1.1');
    expect(txt).toContain('访问本站');
    expect(txt).toContain('访问海外网站或不同服务时的实际出口可能与此处不同');
    expect(txt).toContain('黑名单     :');
    expect(txt).toContain('匿名网络   :');
    expect(txt).toContain('不一致');
    expect(txt).toContain('完整报告与环境检测: https://ipqc.cc/');
    expect(txt).not.toContain('完整报告与环境检测: https://ipqc.cc/?ip=');
    expect(txt).toContain('/?format=md"');
    expect(txt).not.toMatch(/api\.anthropic\.com|Anthropic|Claude|OpenAI|Gemini/i);

    // 网页轮询拿到亮灯结果
    const pollRes = await getCliSession(
      new Request(`http://localhost:3000/api/cli-session?t=${created.token}`)
    );
    expect(pollRes.status).toBe(200);
    const matched = (await pollRes.json()) as CliSession;
    expect(matched.status).toBe('matched');
    expect(matched.browserIp).toBe('73.158.20.5');
    expect(matched.cliIp).toBe('45.76.1.1');
    expect(matched.isSameEgress).toBe(false);
    expect(matched.cliUserAgent).toBe('curl/8.7.1');

    // 验证 ?format=md 输出
    const mdRes = await getCliText(
      new Request('http://localhost:3000/api/cli-text?ip=45.76.1.1&format=md', {
        headers: { host: 'ipqc.cc' },
      })
    );
    const mdText = await mdRes.text();
    expect(mdText).toContain('### IPQC 质检报告');
    expect(mdText).toContain('45.76.1.1');
    expect(mdText).toContain('| 黑名单 |');
    expect(mdText).toContain('| 匿名网络 |');
    expect(mdText).toContain('| 判定依据 |');
    expect(mdText).toContain('[IPQC 中文 IP 纯净度质检](https://ipqc.cc/)');
    expect(mdText).not.toContain('/?ip=');
    expect(mdText).not.toMatch(/api\.anthropic\.com|Anthropic|Claude|OpenAI|Gemini/i);
    expect(mdText).not.toMatch(/v\d+\.\d+|ai-v\d+/i);
    expect(mdText).not.toMatch(/能用|露馅|真实出口/);
    expect(mdText).toMatch(/同 \/24 有 \d+ 个地址被标记/);
    expect(mdText).not.toMatch(/\/\s*254/);

    // 验证带 ?ip= 查询指定 IP 时的纯文本说明（绝不误写成“本机访问本站出口”）
    const explicitRes = await getCliText(
      new Request('http://localhost:3000/api/cli-text?ip=45.76.1.1', {
        headers: { 'user-agent': 'curl/8.7.1', host: 'ipqc.cc' },
      })
    );
    const explicitText = await explicitRes.text();
    expect(explicitText).toContain('指定 IP 查询结果（非本机出口）');
    expect(explicitText).not.toContain('此为当前终端【访问本站】的出口 IP');
    expect(explicitText).toContain('判定依据   :');
    expect(explicitText).not.toMatch(/api\.anthropic\.com|Anthropic|Claude|OpenAI|Gemini/i);
    expect(explicitText).not.toMatch(/v\d+\.\d+|ai-v\d+/i);
    expect(explicitText).not.toMatch(/能用|露馅|真实出口/);
    expect(explicitText).toMatch(/同 \/24 有 \d+ 个地址被标记/);
    expect(explicitText).not.toMatch(/\/\s*254/);
    expect(explicitText).toContain('/?ip=45.76.1.1&format=md');
  });

  it('POST /api/feedback rejects forged tokens and accepts valid session-bound tokens', async () => {
    const forged = await postFeedback(
      new Request('http://localhost:3000/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ip: '45.76.1.1',
          feedbackToken: '9999999999.deadbeefdeadbeef',
          outcome: 'blocked',
          platform: 'claude',
        }),
      })
    );
    expect(forged.status).toBe(403);

    const ipRes = await getIpByParam(
      new Request('http://localhost:3000/api/ip/45.76.1.1?offline=1'),
      { params: Promise.resolve({ ip: '45.76.1.1' }) }
    );
    const report = (await ipRes.json()) as IpReport;

    const okRes = await postFeedback(
      new Request('http://localhost:3000/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ip: '45.76.1.1',
          feedbackToken: report.feedbackToken,
          outcome: 'blocked',
          platform: 'claude',
          note: '登录触发验证',
        }),
      })
    );
    expect(okRes.status).toBe(201);
    const fb = await okRes.json();
    expect(fb.ok).toBe(true);
    expect(fb.kind).toBe('blocked');

    // 新 kind: 'challenge' 兼容带 token 回报
    const challengeRes = await postFeedback(
      new Request('http://localhost:3000/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ip: '45.76.1.1',
          feedbackToken: report.feedbackToken,
          kind: 'challenge',
          platform: 'chatgpt',
          note: '弹出 Cloudflare 验证',
        }),
      })
    );
    expect(challengeRes.status).toBe(201);
    const ch = await challengeRes.json();
    expect(ch.kind).toBe('challenge');

    // 新 kind: 'correction' 无需 feedbackToken 可对任意合法公网 IP 提交纠错
    const emptyCorrection = await postFeedback(
      new Request('http://localhost:3000/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ip: '73.158.20.5',
          kind: 'correction',
        }),
      })
    );
    expect(emptyCorrection.status).toBe(400);

    const correctionRes = await postFeedback(
      new Request('http://localhost:3000/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '8.8.4.4' },
        body: JSON.stringify({
          ip: '73.158.20.5',
          kind: 'correction',
          platform: 'general',
          suggestedType: 'residential',
          suggestedCountry: 'US',
          note: '实际为美国住宅宽带',
        }),
      })
    );
    expect(correctionRes.status).toBe(201);
    const corr = await correctionRes.json();
    expect(corr.ok).toBe(true);
    expect(corr.kind).toBe('correction');
  });

  it('next.config beforeFiles rewrites CLI UA to /api/cli-text and middleware sets Vary/noindex headers', async () => {
    const rewrites = await nextConfig.rewrites?.();
    const beforeFiles = Array.isArray(rewrites) ? rewrites : (rewrites?.beforeFiles ?? []);
    const rootRule = beforeFiles.find((r) => r.source === '/');
    const cliRule = beforeFiles.find((r) => r.source === '/cli');
    expect(rootRule?.destination).toBe('/api/cli-text');
    expect(cliRule?.destination).toBe('/api/cli-text');
    const uaHas = rootRule?.has?.find((h) => h.type === 'header' && h.key === 'user-agent');
    const uaMissing = rootRule?.missing?.find((m) => m.type === 'header' && m.key === 'user-agent');
    expect(uaHas && 'value' in uaHas ? uaHas.value : '').toBeTruthy();
    expect(uaMissing && 'value' in uaMissing ? uaMissing.value : '').toBeTruthy();

    const hasRe = new RegExp(`^${uaHas && 'value' in uaHas ? uaHas.value : ''}$`);
    const missingRe = new RegExp(`^${uaMissing && 'value' in uaMissing ? uaMissing.value : ''}$`);
    const matchesRewrite = (ua: string) => hasRe.test(ua) && !missingRe.test(ua);

    expect(matchesRewrite('curl/8.7.1')).toBe(true);
    expect(matchesRewrite('Wget/1.21.4')).toBe(true);
    expect(matchesRewrite('HTTPie/3.2.2')).toBe(true);
    expect(matchesRewrite('xh/0.22.2')).toBe(true);
    expect(matchesRewrite('Go-http-client/2.0')).toBe(false);
    expect(matchesRewrite('python-requests/2.31.0')).toBe(false);
    expect(matchesRewrite('node-fetch/1.0')).toBe(false);
    expect(matchesRewrite('Mozilla/5.0 Chrome/131.0.0.0')).toBe(false);
    expect(matchesRewrite('Googlebot/2.1 (+http://www.google.com/bot.html)')).toBe(false);

    const curlReq = new NextRequest('https://ipqc.cc/cli?t=abcd1234', {
      headers: { 'user-agent': 'curl/8.7.1' },
    });
    const curlRes = middleware(curlReq);
    expect(curlRes.headers.get('vary')).toBe('User-Agent');
    expect(curlRes.headers.get('cache-control')).toContain('no-store');

    const browserLookupReq = new NextRequest('https://ipqc.cc/?ip=45.76.1.1', {
      headers: {
        'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0',
        accept: 'text/html',
      },
    });
    const browserRes = middleware(browserLookupReq);
    expect(browserRes.headers.get('x-middleware-rewrite')).toBeNull();
    expect(browserRes.headers.get('x-robots-tag')).toBe('noindex, follow');

    const claudeLookupRes = await getCliText(
      new Request(
        'http://localhost:3000/api/cli-text?ip=' +
          encodeURIComponent('vless://secret@example.com:443#my-node'),
        { headers: { 'user-agent': 'curl/8.7.1', host: 'ipqc.cc' } },
      ),
    );
    expect(claudeLookupRes.status).toBe(400);
    const badCliText = await claudeLookupRes.text();
    expect(badCliText).not.toContain('secret');
    expect(badCliText).not.toContain('vless://');
    expect(badCliText).not.toContain('my-node');

    const claudeMetaReq = new NextRequest('https://ipqc.cc/claude?ip=45.76.1.1', {
      headers: {
        'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)',
      },
    });
    const claudeMetaRes = middleware(claudeMetaReq);
    expect(claudeMetaRes.status).toBe(200);
    expect(claudeMetaRes.headers.get('x-robots-tag')).toBe('noindex, follow');
    expect(claudeMetaRes.headers.get('vary')).toBe('User-Agent');

    // 浏览器携带 vless:// 凭据或无效 ?ip= 访问任意 HTML 路由，必须在 SSR 前 302 清洗
    const homeVlessReq = new NextRequest(
      'https://ipqc.cc/?ip=' + encodeURIComponent('vless://secret_token@example.com:443#my-node'),
      {
        headers: {
          'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0',
          accept: 'text/html',
        },
      },
    );
    const homeVlessRes = middleware(homeVlessReq);
    expect(homeVlessRes.status).toBe(302);
    const homeVlessLoc = homeVlessRes.headers.get('location') ?? '';
    expect(homeVlessLoc).toBe('https://ipqc.cc/');
    expect(homeVlessLoc).not.toContain('secret_token');
    expect(homeVlessLoc).not.toContain('vless');
    expect(homeVlessRes.headers.get('cache-control')).toBe('private, no-store');
    expect(homeVlessRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(homeVlessRes.headers.get('x-robots-tag')).toBe('noindex, follow');

    const claudeVlessReq = new NextRequest(
      'https://ipqc.cc/claude?ip=' + encodeURIComponent('vless://secret_token@45.76.1.1:443'),
      {
        headers: {
          'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0',
        },
      },
    );
    const claudeVlessRes = middleware(claudeVlessReq);
    expect(claudeVlessRes.status).toBe(302);
    expect(claudeVlessRes.headers.get('location')).toBe('https://ipqc.cc/claude?rejected=1');

    // host:port 格式 302 归一为纯 IP；重复 ?ip= 或 /corrections?ip=vless:// 一并剥离
    const hostPortRes = middleware(
      new NextRequest('https://ipqc.cc/?ip=45.76.1.1:443', {
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
      }),
    );
    expect(hostPortRes.status).toBe(302);
    expect(hostPortRes.headers.get('location')).toBe('https://ipqc.cc/?ip=45.76.1.1');

    const dupIpRes = middleware(
      new NextRequest('https://ipqc.cc/?ip=1.1.1.1&ip=8.8.8.8', {
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
      }),
    );
    expect(dupIpRes.status).toBe(302);
    expect(dupIpRes.headers.get('location')).toBe('https://ipqc.cc/');

    const corrVlessRes = middleware(
      new NextRequest(
        'https://ipqc.cc/corrections?ip=' + encodeURIComponent('vless://secret@1.1.1.1:443'),
        { headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' } },
      ),
    );
    expect(corrVlessRes.status).toBe(302);
    expect(corrVlessRes.headers.get('location')).toBe('https://ipqc.cc/corrections');

    // curl 访问 /?ip=vless://... 走 beforeFiles /api/cli-text 返回 400（middleware 放行），而访问 /claude 仍 302 剥离
    const curlVlessHome = middleware(
      new NextRequest(
        'https://ipqc.cc/?ip=' + encodeURIComponent('vless://secret@example.com:443'),
        { headers: { 'user-agent': 'curl/8.7.1' } },
      ),
    );
    expect(curlVlessHome.status).toBe(200);
    expect(curlVlessHome.headers.get('x-middleware-next')).toBe('1');

    const curlVlessClaude = middleware(
      new NextRequest(
        'https://ipqc.cc/claude?ip=' + encodeURIComponent('vless://secret@45.76.1.1:443'),
        { headers: { 'user-agent': 'curl/8.7.1' } },
      ),
    );
    expect(curlVlessClaude.status).toBe(302);
    expect(curlVlessClaude.headers.get('location')).toBe('https://ipqc.cc/claude?rejected=1');

    // loopback / 私网来源调用 POST /api/cli-session 不得回落写入 127.0.0.1，egressRelation 保持 unknown
    const privateSessionRes = await postCliSession(
      new Request('http://localhost:3000/api/cli-session', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '127.0.0.1',
          host: 'ipqc.cc',
        },
        body: JSON.stringify({}),
      }),
    );
    expect(privateSessionRes.status).toBe(201);
    const privateSession = (await privateSessionRes.json()) as CliSession;
    expect(privateSession.browserIp).toBeNull();
    expect(privateSession.isSameEgress).toBeNull();
    expect(privateSession.egressRelation).toBe('unknown');
  });
});
