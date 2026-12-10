#!/usr/bin/env node
/**
 * VPN 公开主机名 DoH 解析采集器（Plan B §3.3）。
 *
 * 规则：
 * - 通过 DoH（默认 Cloudflare DoH + Google DoH 容灾）解析公开 VPN 服务器主机名，不依赖本地系统 DNS。
 * - 默认留出 2 家厂商（`TunnelBear,hide.me`）不进入公开库，供第 4 节月度留出法评估使用（可通过 `--holdout-vendors` 配置）。
 * - 输出：
 *   - `--observations-out`（私有内部观测记录 JSONL，role='entry'，30 天过期，不打包至公开发布包）
 *   - `--public-out`（去敏公开派生 JSON，彻底剥离 `vendor_id`、`hostname`、`batch_id` 与留出厂商）
 *   - `--holdout-out`（可选，独立输出留出厂商快照供第 4 节评估使用，严禁混入 `data/`）
 *
 * 用法：
 *   node scripts/own-library/resolve-vpn-hostnames.mjs \
 *     --holdout-vendors "TunnelBear,hide.me" \
 *     --observations-out .cache/own-library/vpn-observations.jsonl \
 *     --public-out .cache/own-library/vpn-public.json \
 *     --merge-prev data/own-library-public.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertAllowedOwnLibrarySource,
  assertPublicOwnLibrarySanitized,
  computeObservationExpiresAt,
  normalizeObservationTarget,
  parseCliArgs,
  writeFileAtomic,
} from './common.mjs';

export const DEFAULT_DOH_ENDPOINTS = [
  'https://cloudflare-dns.com/dns-query',
  'https://dns.google/resolve',
];

/** 默认留出 2 家不入公开库，供第 4 节月度留出法评估（方案 §4） */
export const DEFAULT_HOLDOUT_VENDORS = ['TunnelBear', 'hide.me'];

/** 已验证可行的 6 家公开 VPN 服务器主机名目录（方案 §3.3） */
export const DEFAULT_VPN_CATALOG = [
  {
    provider: 'CyberGhost',
    vendorId: 'vpn_public_cyberghost',
    source: 'vpn_hostname_doh:cyberghost',
    sourceVersion: 'cg-dialup-v1',
    hostnames: [
      '87-1-us.cg-dialup.net',
      '87-1-gb.cg-dialup.net',
      '87-1-de.cg-dialup.net',
      '87-1-jp.cg-dialup.net',
      '87-1-sg.cg-dialup.net',
      '87-1-hk.cg-dialup.net',
      '87-1-nl.cg-dialup.net',
      '87-1-fr.cg-dialup.net',
      '87-1-ca.cg-dialup.net',
      '87-1-au.cg-dialup.net',
    ],
  },
  {
    provider: 'PrivateVPN',
    vendorId: 'vpn_public_privatevpn',
    source: 'vpn_hostname_doh:privatevpn',
    sourceVersion: 'pvdata-v1',
    hostnames: [
      'us-nyc.pvdata.host',
      'us-los.pvdata.host',
      'jp-tok.pvdata.host',
      'sg-sin.pvdata.host',
      'hk-hon.pvdata.host',
      'de-fra.pvdata.host',
      'uk-lon.pvdata.host',
      'nl-ams.pvdata.host',
      'se-sto.pvdata.host',
      'ca-tor.pvdata.host',
    ],
  },
  {
    provider: 'IPVanish',
    vendorId: 'vpn_public_ipvanish',
    source: 'vpn_hostname_doh:ipvanish',
    sourceVersion: 'ipvanish-configs-v1',
    hostnames: [
      'nyc-a01.ipvanish.com',
      'chi-b01.ipvanish.com',
      'lax-b01.ipvanish.com',
      'lon-a01.ipvanish.com',
      'lon-a02.ipvanish.com',
      'fra-a01.ipvanish.com',
      'nrt-a01.ipvanish.com',
      'sin-a01.ipvanish.com',
      'hkg-a01.ipvanish.com',
      'ams-a01.ipvanish.com',
    ],
  },
  {
    provider: 'VyprVPN',
    vendorId: 'vpn_public_vyprvpn',
    source: 'vpn_hostname_doh:vyprvpn',
    sourceVersion: 'goldenfrog-v1',
    hostnames: [
      'us1.vpn.goldenfrog.com',
      'uk1.vpn.goldenfrog.com',
      'de1.vpn.goldenfrog.com',
      'sg1.vpn.goldenfrog.com',
      'jp1.vpn.goldenfrog.com',
      'hk1.vpn.goldenfrog.com',
      'nl1.vpn.goldenfrog.com',
      'fr1.vpn.goldenfrog.com',
      'ca1.vpn.goldenfrog.com',
      'au1.vpn.goldenfrog.com',
    ],
  },
  {
    provider: 'TunnelBear',
    vendorId: 'vpn_public_tunnelbear',
    source: 'vpn_hostname_doh:tunnelbear',
    sourceVersion: 'lazerpenguin-v1',
    hostnames: [
      'us.lazerpenguin.com',
      'uk.lazerpenguin.com',
      'jp.lazerpenguin.com',
      'sg.lazerpenguin.com',
      'de.lazerpenguin.com',
      'nl.lazerpenguin.com',
      'fr.lazerpenguin.com',
      'ca.lazerpenguin.com',
      'au.lazerpenguin.com',
      'se.lazerpenguin.com',
    ],
  },
  {
    provider: 'hide.me',
    vendorId: 'vpn_public_hideme',
    source: 'vpn_hostname_doh:hideme',
    sourceVersion: 'hideservers-v1',
    hostnames: [
      'nl.hideservers.net',
      'de.hideservers.net',
      'sg.hideservers.net',
      'us.hideservers.net',
      'uk.hideservers.net',
      'jp.hideservers.net',
      'ca.hideservers.net',
      'fr.hideservers.net',
      'free-nl.hideservers.net',
      'free-de.hideservers.net',
    ],
  },
];

function normalizeProviderKey(name) {
  return String(name || '').trim().toLowerCase();
}

export async function queryDohJson(
  hostname,
  recordType = 'A',
  { endpoints = DEFAULT_DOH_ENDPOINTS, timeoutMs = 8000, fetchImpl = fetch } = {}
) {
  let lastError = null;
  const expectedTypeCode = recordType === 'AAAA' ? 28 : 1;

  for (const endpoint of endpoints) {
    const url = `${endpoint}?name=${encodeURIComponent(hostname)}&type=${encodeURIComponent(recordType)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        headers: {
          Accept: 'application/dns-json',
          'User-Agent': 'ipqc-own-library-doh/1.0 (+https://ipqc.cc)',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`DoH HTTP ${res.status} (${endpoint})`);
      }
      const data = await res.json();
      if (!data || typeof data !== 'object') {
        throw new Error(`Invalid DoH JSON payload (${endpoint})`);
      }
      const answers = Array.isArray(data.Answer) ? data.Answer : [];
      const ips = [];
      for (const ans of answers) {
        if (ans && ans.type === expectedTypeCode && typeof ans.data === 'string') {
          ips.push(ans.data.trim());
        }
      }
      return { ok: true, ips, endpoint };
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    ips: [],
    error: lastError instanceof Error ? lastError.message : String(lastError),
  };
}

/**
 * 批量通过 DoH 解析 VPN 主机名目录，按 holdout 规则拆分公开入库与留出评估样本。
 * @param {{
 *   catalog?: Array<{ provider: string; vendorId?: string | null; source: string; sourceVersion?: string; hostnames: string[] }>;
 *   holdoutVendors?: string[];
 *   recordTypes?: string[];
 *   dohEndpoints?: string[];
 *   batchId?: string | null;
 *   observedAt?: string;
 *   previousPublicEntries?: any[];
 *   rejectPrivate?: boolean;
 *   concurrency?: number;
 *   timeoutMs?: number;
 *   dohQuery?: ((hostname: string, recordType: string) => Promise<{ ok: boolean; ips?: string[]; error?: string }>) | null;
 * }} [options]
 */
export async function resolveVpnHostnames({
  catalog = DEFAULT_VPN_CATALOG,
  holdoutVendors = DEFAULT_HOLDOUT_VENDORS,
  recordTypes = ['A', 'AAAA'],
  dohEndpoints = DEFAULT_DOH_ENDPOINTS,
  batchId = null,
  observedAt = new Date().toISOString(),
  previousPublicEntries = [],
  rejectPrivate = true,
  concurrency = 6,
  timeoutMs = 8000,
  dohQuery = null,
} = {}) {
  const holdoutSet = new Set(
    (holdoutVendors || []).map(normalizeProviderKey).filter(Boolean)
  );
  const effectiveBatchId = batchId || `vpn-doh-${observedAt.slice(0, 10)}`;
  const observedDay = observedAt.slice(0, 10);
  const nowMs = Date.parse(observedAt);

  // 3.0 隔离校验：先审查目录中所有 source 名称
  for (const vendor of catalog) {
    assertAllowedOwnLibrarySource(vendor.source, `catalog[${vendor.provider}].source`);
  }

  const queryFn =
    dohQuery ||
    ((host, rtype) => queryDohJson(host, rtype, { endpoints: dohEndpoints, timeoutMs }));

  const tasks = [];
  for (const vendor of catalog) {
    const isHoldout = holdoutSet.has(normalizeProviderKey(vendor.provider));
    for (const hostname of vendor.hostnames || []) {
      for (const rtype of recordTypes) {
        tasks.push({ vendor, hostname, rtype, isHoldout });
      }
    }
  }

  const activeObsByKey = new Map();
  const holdoutObsByKey = new Map();
  const failures = [];

  let cursor = 0;
  async function worker() {
    while (cursor < tasks.length) {
      const task = tasks[cursor++];
      const res = await queryFn(task.hostname, task.rtype);
      if (!res.ok) {
        failures.push({
          provider: task.vendor.provider,
          hostname: task.hostname,
          rtype: task.rtype,
          error: res.error || 'unknown',
        });
        continue;
      }

      for (const rawIp of res.ips || []) {
        const norm = normalizeObservationTarget(rawIp, { rejectPrivate });
        if (!norm) continue;

        const record = {
          ip: norm.target,
          role: 'entry',
          source: task.vendor.source,
          source_version: task.vendor.sourceVersion || observedDay,
          hostname: task.hostname,
          batch_id: effectiveBatchId,
          vendor_id: task.vendor.vendorId || null,
          pool_type: 'vpn_entry',
          observed_at: observedAt,
          expires_at: computeObservationExpiresAt('entry', 'vpn_entry', observedAt),
          provider: task.vendor.provider,
        };

        // 唯一键：(ip, role, source, observed_day)
        const dedupKey = `${record.ip}|${record.role}|${record.source.toLowerCase()}|${observedDay}`;
        const targetMap = task.isHoldout ? holdoutObsByKey : activeObsByKey;
        if (!targetMap.has(dedupKey)) {
          targetMap.set(dedupKey, record);
        }
      }
    }
  }

  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, tasks.length)) }, () =>
    worker()
  );
  await Promise.all(workers);

  const activeObservations = Array.from(activeObsByKey.values());
  const holdoutObservations = Array.from(holdoutObsByKey.values());

  // 合并历史未过期的公开 VPN 入口（不续期未在本次观测到的历史条目，且剔除任何留出厂商！）
  const publicByTarget = new Map();
  for (const prev of previousPublicEntries || []) {
    if (!prev || typeof prev.target !== 'string') continue;
    if (prev.provider && holdoutSet.has(normalizeProviderKey(prev.provider))) {
      continue; // 严禁留出厂商通过历史文件混入公开库
    }
    const expMs = Date.parse(prev.expiresAt || '');
    if (!Number.isFinite(expMs) || nowMs > expMs) continue;
    const norm = normalizeObservationTarget(prev.target, { rejectPrivate });
    if (!norm) continue;
    publicByTarget.set(norm.target, {
      target: norm.target,
      version: norm.version,
      provider: prev.provider ? String(prev.provider).trim() : null,
      observedAt: prev.observedAt,
      expiresAt: prev.expiresAt,
      source: prev.source,
    });
  }

  // 本次观测覆盖同目标（更新 observedAt 与 30 天 expiresAt）
  for (const obs of activeObservations) {
    const norm = normalizeObservationTarget(obs.ip, { rejectPrivate });
    if (!norm) continue;
    publicByTarget.set(norm.target, {
      target: norm.target,
      version: norm.version,
      // 严禁写入 vendor_id、hostname、batch_id
      provider: obs.provider ? String(obs.provider).trim() : null,
      observedAt: obs.observed_at,
      expiresAt: obs.expires_at,
      source: obs.source,
    });
  }

  const publicVpnEntries = Array.from(publicByTarget.values()).sort((a, b) =>
    a.target.localeCompare(b.target)
  );
  assertPublicOwnLibrarySanitized({ vpnEntries: publicVpnEntries });

  return {
    batchId: effectiveBatchId,
    observedAt,
    holdoutVendors: Array.from(holdoutSet),
    activeObservations,
    holdoutObservations,
    publicVpnEntries,
    failures,
  };
}

async function runCli() {
  const { args } = parseCliArgs(process.argv.slice(2));
  const catalog = args.config
    ? JSON.parse(fs.readFileSync(String(args.config), 'utf8'))
    : DEFAULT_VPN_CATALOG;

  const holdoutRaw =
    args['holdout-vendors'] !== undefined
      ? String(args['holdout-vendors'])
      : process.env.IPQC_VPN_HOLDOUT_VENDORS !== undefined
        ? process.env.IPQC_VPN_HOLDOUT_VENDORS
        : DEFAULT_HOLDOUT_VENDORS.join(',');
  const holdoutVendors = holdoutRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const recordTypes = args['record-types']
    ? String(args['record-types'])
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s === 'A' || s === 'AAAA')
    : ['A', 'AAAA'];

  const dohEndpoints =
    args.doh === 'cloudflare'
      ? ['https://cloudflare-dns.com/dns-query']
      : args.doh === 'google'
        ? ['https://dns.google/resolve']
        : typeof args.doh === 'string' && args.doh.startsWith('https://')
          ? [args.doh]
          : DEFAULT_DOH_ENDPOINTS;

  let previousPublicEntries = [];
  if (args['merge-prev'] && fs.existsSync(String(args['merge-prev']))) {
    try {
      const prevJson = JSON.parse(fs.readFileSync(String(args['merge-prev']), 'utf8'));
      if (Array.isArray(prevJson?.vpnEntries)) {
        previousPublicEntries = prevJson.vpnEntries;
      }
    } catch (err) {
      console.warn(`[warn] 读取历史公开 VPN 文件失败: ${err.message}`);
    }
  }

  const result = await resolveVpnHostnames({
    catalog,
    holdoutVendors,
    recordTypes,
    dohEndpoints,
    batchId: typeof args['batch-id'] === 'string' ? args['batch-id'] : null,
    previousPublicEntries,
  });

  if (!args['dry-run']) {
    if (args['observations-out']) {
      const lines = result.activeObservations.map((r) => JSON.stringify(r)).join('\n');
      writeFileAtomic(String(args['observations-out']), lines ? `${lines}\n` : '');
    }
    if (args['public-out']) {
      const payload = {
        version: 1,
        generatedAt: result.observedAt,
        vpnEntries: result.publicVpnEntries,
      };
      assertPublicOwnLibrarySanitized(payload);
      writeFileAtomic(String(args['public-out']), `${JSON.stringify(payload, null, 2)}\n`);
    }
    if (args['holdout-out']) {
      const payload = {
        version: 1,
        generatedAt: result.observedAt,
        holdoutVendors: result.holdoutVendors,
        observations: result.holdoutObservations,
      };
      writeFileAtomic(String(args['holdout-out']), `${JSON.stringify(payload, null, 2)}\n`);
    }
  }

  console.log(
    JSON.stringify({
      batchId: result.batchId,
      observedAt: result.observedAt,
      holdoutVendors: result.holdoutVendors,
      activeObservations: result.activeObservations.length,
      holdoutObservations: result.holdoutObservations.length,
      publicVpnEntries: result.publicVpnEntries.length,
      failures: result.failures.length,
    })
  );
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  runCli().catch((err) => {
    console.error('[resolve-vpn-hostnames] failed:', err);
    process.exit(1);
  });
}
