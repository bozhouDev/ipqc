#!/usr/bin/env node
/**
 * 公开代理主动连通性与真实出口验证脚本（Plan B §3.5）。
 *
 * 合规硬约束：
 * 1. 必须显式指定 `--license`（拒绝缺失、未知或无许可来源）与 `--whoami-url`（指向本站 `/v1/whoami` 回显接口）。
 * 2. 严格执行 3.0 隔离校验：拒绝任何商业/外部情报接口作为来源或证据。
 * 3. 经代理真实请求本站 `/v1/whoami`：仅记录连通且返回合法公网出口 IP 的记录；若回显标记存在未受信任转发头（`trustedProxy === false`），拒绝入库。
 * 4. 产出 `role: "open_proxy"`、`pool_type: "open_proxy"`、**7 天过期**的 `observations`，以及去敏后的公开派生文件。
 *
 * 用法：
 *   node scripts/own-library/verify-open-proxies.mjs \
 *     --input ./public-proxies.txt \
 *     --source "my-licensed-open-proxy-feed" \
 *     --license "MIT" \
 *     --whoami-url "https://engine.ipqc.cc/v1/whoami" \
 *     --observations-out .cache/own-library/open-proxy-observations.jsonl \
 *     --public-out .cache/own-library/open-proxy-public.json
 */

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import {
  assertAllowedOwnLibrarySource,
  assertPublicOwnLibrarySanitized,
  computeObservationExpiresAt,
  normalizeObservationTarget,
  parseCliArgs,
  writeFileAtomic,
} from './common.mjs';

const INVALID_LICENSES = new Set([
  '',
  'none',
  'unknown',
  'unlicensed',
  'unspecified',
  'n/a',
  'na',
  'null',
  'undefined',
  'proprietary',
]);

export function validateOpenProxyConfig({ whoamiUrl, license, source }) {
  const errors = [];

  if (!whoamiUrl || typeof whoamiUrl !== 'string') {
    errors.push('--whoami-url is required (must point to IPQC /v1/whoami echo endpoint)');
  } else {
    let parsedUrl = null;
    try {
      parsedUrl = new URL(whoamiUrl);
    } catch {
      errors.push(`Invalid --whoami-url: ${whoamiUrl}`);
    }
    if (parsedUrl) {
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        errors.push(`Unsupported --whoami-url protocol: ${parsedUrl.protocol}`);
      }
      if (!parsedUrl.pathname.includes('whoami')) {
        errors.push('--whoami-url must point to a /v1/whoami or /api/whoami echo endpoint');
      }
    }
  }

  const cleanLicense = String(license || '').trim();
  if (!cleanLicense || INVALID_LICENSES.has(cleanLicense.toLowerCase())) {
    errors.push(
      `--license is required and must be an explicit open/authorized license (rejected: "${cleanLicense || 'empty'}")`
    );
  } else {
    try {
      assertAllowedOwnLibrarySource(cleanLicense, 'license');
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  const cleanSource = String(source || '').trim();
  if (!cleanSource) {
    errors.push('--source is required');
  } else {
    try {
      assertAllowedOwnLibrarySource(cleanSource, 'source');
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 解析公开代理列表（支持 `protocol://host:port` 或 `host:port`，默认 http）。
 */
export function parseProxyListText(text, defaultProtocol = 'http') {
  const seen = new Set();
  const proxies = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const s = rawLine.trim();
    if (!s || s.startsWith('#')) continue;
    const withScheme = s.includes('://') ? s : `${defaultProtocol}://${s}`;
    let parsed;
    try {
      parsed = new URL(withScheme);
    } catch {
      continue;
    }
    const protocol = parsed.protocol.replace(':', '').toLowerCase();
    if (protocol !== 'http' && protocol !== 'https' && protocol !== 'socks5') {
      continue;
    }
    const port = Number(parsed.port || (protocol === 'https' ? 443 : protocol === 'socks5' ? 1080 : 80));
    if (!parsed.hostname || !Number.isInteger(port) || port <= 0 || port > 65535) {
      continue;
    }
    const key = `${protocol}://${parsed.hostname}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    proxies.push({
      protocol,
      host: parsed.hostname,
      port,
      raw: key,
    });
  }
  return proxies;
}

function readHttpJsonFromSocket(socket, targetUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => finish(new Error('timeout')), timeoutMs);

    const pathWithQuery = `${targetUrl.pathname}${targetUrl.search || ''}`;
    const reqText =
      `GET ${pathWithQuery} HTTP/1.1\r\n` +
      `Host: ${targetUrl.host}\r\n` +
      `User-Agent: ipqc-open-proxy-verifier/1.0 (+https://ipqc.cc)\r\n` +
      `Accept: application/json\r\n` +
      `Connection: close\r\n\r\n`;

    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('error', (err) => finish(err));
    socket.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const splitIdx = raw.indexOf('\r\n\r\n');
        if (splitIdx === -1) return finish(new Error('malformed_http_response'));
        const head = raw.slice(0, splitIdx);
        const body = raw.slice(splitIdx + 4).trim();
        const statusMatch = /^HTTP\/\d\.\d\s+(\d{3})/.exec(head);
        const status = statusMatch ? Number(statusMatch[1]) : 0;
        if (status !== 200) {
          return finish(new Error(`whoami_http_${status}`));
        }
        const jsonStart = body.indexOf('{');
        const jsonEnd = body.lastIndexOf('}');
        if (jsonStart === -1 || jsonEnd === -1) {
          return finish(new Error('invalid_whoami_json'));
        }
        return finish(null, JSON.parse(body.slice(jsonStart, jsonEnd + 1)));
      } catch (err) {
        return finish(err);
      }
    });

    socket.write(reqText);
  });
}

async function probeViaHttpProxy(proxy, targetUrl, timeoutMs) {
  if (targetUrl.protocol === 'http:') {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: proxy.host,
          port: proxy.port,
          method: 'GET',
          path: targetUrl.href,
          timeout: timeoutMs,
          headers: {
            Host: targetUrl.host,
            'User-Agent': 'ipqc-open-proxy-verifier/1.0 (+https://ipqc.cc)',
            Accept: 'application/json',
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            if (res.statusCode !== 200) {
              reject(new Error(`whoami_http_${res.statusCode}`));
              return;
            }
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch (err) {
              reject(err);
            }
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('timeout'));
      });
      req.on('error', reject);
      req.end();
    });
  }

  // HTTPS 目标通过 HTTP CONNECT 隧道
  return new Promise((resolve, reject) => {
    const port = Number(targetUrl.port || 443);
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${port}`,
      timeout: timeoutMs,
      headers: {
        Host: `${targetUrl.hostname}:${port}`,
      },
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`connect_http_${res.statusCode}`));
        return;
      }
      const tlsSock = tls.connect({
        socket,
        servername: targetUrl.hostname,
      });
      tlsSock.once('secureConnect', () => {
        readHttpJsonFromSocket(tlsSock, targetUrl, timeoutMs).then(resolve, reject);
      });
      tlsSock.once('error', (err) => {
        tlsSock.destroy();
        reject(err);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function probeViaSocks5Proxy(proxy, targetUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let stage = 'greeting';
    let buf = Buffer.alloc(0);
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error('timeout')), timeoutMs);

    socket.on('error', fail);
    socket.on('connect', () => {
      // VER=5, NMETHODS=1, NO AUTH=0x00
      socket.write(Buffer.from([0x05, 0x01, 0x00]));
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting' && buf.length >= 2) {
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          return fail(new Error('socks5_auth_rejected'));
        }
        buf = buf.subarray(2);
        stage = 'connect';
        const hostBuf = Buffer.from(targetUrl.hostname, 'utf8');
        const port = Number(targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80));
        const req = Buffer.alloc(4 + 1 + hostBuf.length + 2);
        req[0] = 0x05;
        req[1] = 0x01; // CONNECT
        req[2] = 0x00;
        req[3] = 0x03; // DOMAINNAME
        req[4] = hostBuf.length;
        hostBuf.copy(req, 5);
        req.writeUInt16BE(port, 5 + hostBuf.length);
        socket.write(req);
      } else if (stage === 'connect' && buf.length >= 4) {
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          return fail(new Error(`socks5_connect_failed_${buf[1]}`));
        }
        const atyp = buf[3];
        let needed = 4;
        if (atyp === 1) needed += 4 + 2;
        else if (atyp === 3 && buf.length >= 5) needed += 1 + buf[4] + 2;
        else if (atyp === 4) needed += 16 + 2;
        else return;
        if (buf.length < needed) return;

        settled = true;
        clearTimeout(timer);
        socket.removeAllListeners('data');
        socket.removeAllListeners('error');

        if (targetUrl.protocol === 'https:') {
          const tlsSock = tls.connect({
            socket,
            servername: targetUrl.hostname,
          });
          tlsSock.once('secureConnect', () => {
            readHttpJsonFromSocket(tlsSock, targetUrl, timeoutMs).then(resolve, reject);
          });
          tlsSock.once('error', (err) => {
            tlsSock.destroy();
            reject(err);
          });
        } else {
          readHttpJsonFromSocket(socket, targetUrl, timeoutMs).then(resolve, reject);
        }
      }
    });
  });
}

export async function defaultProxyProbe(proxy, whoamiUrl, timeoutMs = 8000) {
  const targetUrl = new URL(whoamiUrl);
  if (proxy.protocol === 'socks5') {
    return probeViaSocks5Proxy(proxy, targetUrl, timeoutMs);
  }
  return probeViaHttpProxy(proxy, targetUrl, timeoutMs);
}

/**
 * 校验并验证公开代理列表，输出 7 天过期的 `open_proxy` 观测记录与脱敏公开派生列表。
 * @param {{
 *   proxies?: Array<{ protocol: string; host: string; port: number; raw: string }>;
 *   whoamiUrl: string;
 *   license: string;
 *   source: string;
 *   sourceVersion?: string | null;
 *   batchId?: string | null;
 *   observedAt?: string;
 *   concurrency?: number;
 *   timeoutMs?: number;
 *   rejectPrivate?: boolean;
 *   probeFn?: (proxy: { protocol: string; host: string; port: number; raw: string }, whoamiUrl: string, timeoutMs: number) => Promise<any>;
 * }} options
 */
export async function verifyOpenProxies({
  proxies = [],
  whoamiUrl,
  license,
  source,
  sourceVersion = null,
  batchId = null,
  observedAt = new Date().toISOString(),
  concurrency = 8,
  timeoutMs = 8000,
  rejectPrivate = true,
  probeFn = defaultProxyProbe,
} = {}) {
  const cfgCheck = validateOpenProxyConfig({ whoamiUrl, license, source });
  if (!cfgCheck.ok) {
    throw new Error(cfgCheck.errors.join('; '));
  }

  const observedDay = observedAt.slice(0, 10);
  const effectiveBatchId = batchId || `open-proxy-${observedDay}`;
  const effectiveVersion = sourceVersion || `${observedDay}:${license.trim()}`;

  const obsByKey = new Map();
  const publicByTarget = new Map();
  const rejected = [];

  let cursor = 0;
  async function worker() {
    while (cursor < proxies.length) {
      const proxy = proxies[cursor++];
      try {
        const echo = await probeFn(proxy, whoamiUrl, timeoutMs);
        if (!echo || typeof echo.ip !== 'string') {
          rejected.push({ proxy: proxy.raw, reason: 'missing_ip_in_whoami' });
          continue;
        }
        // 核验 /v1/whoami 转发头安全边界（Plan B §3.5）：拒绝未受信任的伪造转发头回显
        if (echo.trustedProxy === false || echo.spoofedForwardedHeader === true) {
          rejected.push({ proxy: proxy.raw, reason: 'untrusted_whoami_forwarded_header' });
          continue;
        }
        const norm = normalizeObservationTarget(echo.ip, { rejectPrivate });
        if (!norm) {
          rejected.push({ proxy: proxy.raw, reason: 'invalid_or_private_egress_ip' });
          continue;
        }

        const expiresAt = computeObservationExpiresAt('open_proxy', 'open_proxy', observedAt);
        const record = {
          ip: norm.target,
          role: 'open_proxy',
          source: source.trim(),
          source_version: effectiveVersion,
          hostname: null,
          batch_id: effectiveBatchId,
          vendor_id: null,
          pool_type: 'open_proxy',
          observed_at: observedAt,
          expires_at: expiresAt,
        };

        const dedupKey = `${record.ip}|${record.role}|${record.source.toLowerCase()}|${observedDay}`;
        if (!obsByKey.has(dedupKey)) {
          obsByKey.set(dedupKey, record);
        }
        publicByTarget.set(norm.target, {
          target: norm.target,
          version: norm.version,
          observedAt,
          expiresAt,
          source: record.source,
        });
      } catch (err) {
        rejected.push({
          proxy: proxy.raw,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, proxies.length || 1)) },
    () => worker()
  );
  await Promise.all(workers);

  const observations = Array.from(obsByKey.values());
  const publicOpenProxies = Array.from(publicByTarget.values()).sort((a, b) =>
    a.target.localeCompare(b.target)
  );
  assertPublicOwnLibrarySanitized({ openProxies: publicOpenProxies });

  return {
    batchId: effectiveBatchId,
    observedAt,
    verifiedCount: observations.length,
    rejectedCount: rejected.length,
    observations,
    publicOpenProxies,
    rejected,
  };
}

async function runCli() {
  const { args } = parseCliArgs(process.argv.slice(2));
  const whoamiUrl = typeof args['whoami-url'] === 'string' ? args['whoami-url'] : '';
  const license = typeof args.license === 'string' ? args.license : '';
  const source = typeof args.source === 'string' ? args.source : '';

  const cfgCheck = validateOpenProxyConfig({ whoamiUrl, license, source });
  if (!cfgCheck.ok) {
    console.error(`[verify-open-proxies] config error:\n- ${cfgCheck.errors.join('\n- ')}`);
    process.exit(1);
  }

  const inputArg = typeof args.input === 'string' ? args.input : '';
  if (!inputArg) {
    console.error('[verify-open-proxies] --input <file-or-url> is required');
    process.exit(1);
  }

  let rawListText = '';
  if (/^https?:\/\//i.test(inputArg)) {
    const res = await fetch(inputArg, {
      headers: { 'User-Agent': 'ipqc-open-proxy-verifier/1.0 (+https://ipqc.cc)' },
    });
    if (!res.ok) throw new Error(`Failed to fetch proxy list HTTP ${res.status}`);
    rawListText = await res.text();
  } else {
    rawListText = fs.readFileSync(inputArg, 'utf8');
  }

  const defaultProto = typeof args.protocol === 'string' ? args.protocol : 'http';
  let proxies = parseProxyListText(rawListText, defaultProto);
  const maxProxies = Number(args['max-proxies'] || 0);
  if (Number.isInteger(maxProxies) && maxProxies > 0) {
    proxies = proxies.slice(0, maxProxies);
  }

  const result = await verifyOpenProxies({
    proxies,
    whoamiUrl,
    license,
    source,
    sourceVersion: typeof args['source-version'] === 'string' ? args['source-version'] : null,
    batchId: typeof args['batch-id'] === 'string' ? args['batch-id'] : null,
    concurrency: Number(args.concurrency || 8),
    timeoutMs: Number(args['timeout-ms'] || 8000),
  });

  if (!args['dry-run']) {
    if (args['observations-out']) {
      const lines = result.observations.map((r) => JSON.stringify(r)).join('\n');
      writeFileAtomic(String(args['observations-out']), lines ? `${lines}\n` : '');
    }
    if (args['public-out']) {
      const payload = {
        version: 1,
        generatedAt: result.observedAt,
        openProxies: result.publicOpenProxies,
      };
      assertPublicOwnLibrarySanitized(payload);
      writeFileAtomic(String(args['public-out']), `${JSON.stringify(payload, null, 2)}\n`);
    }
  }

  console.log(
    JSON.stringify({
      batchId: result.batchId,
      observedAt: result.observedAt,
      inputProxies: proxies.length,
      verifiedCount: result.verifiedCount,
      rejectedCount: result.rejectedCount,
    })
  );
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  runCli().catch((err) => {
    console.error('[verify-open-proxies] failed:', err);
    process.exit(1);
  });
}
