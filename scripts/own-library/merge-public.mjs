#!/usr/bin/env node
/**
 * 合并各脱敏公开派生产物（VPN 入口、公开代理、人工名单）为统一的 `data/own-library-public.json`。
 *
 * 规则：
 * - 剔除所有已过期观测与超期人工名单；
 * - 执行 `assertPublicOwnLibrarySanitized` 终审，确保零 `vendor_id`、零原始 `evidence`、零商业外部源；
 * - 可选同步记录 `own-library-public` 计数到 `data/manifest.json`（不修改核心数据源字段）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertPublicOwnLibrarySanitized,
  normalizeObservationTarget,
  parseCliArgs,
  parseDueEndMs,
  writeFileAtomic,
} from './common.mjs';

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/**
 * @param {{
 *   vpnEntries?: any[];
 *   openProxies?: any[];
 *   curated?: any[];
 *   now?: string | number;
 * }} [options]
 */
export function mergePublicOwnLibrary({
  vpnEntries = [],
  openProxies = [],
  curated = [],
  now = new Date().toISOString(),
} = {}) {
  const nowMs = typeof now === 'number' ? now : Date.parse(String(now));

  const vpnMap = new Map();
  for (const item of vpnEntries) {
    if (!item || typeof item.target !== 'string') continue;
    const expMs = Date.parse(String(item.expiresAt || ''));
    if (!Number.isFinite(expMs) || nowMs > expMs) continue;
    const norm = normalizeObservationTarget(item.target);
    if (!norm) continue;
    const prev = vpnMap.get(norm.target);
    if (!prev || Date.parse(item.observedAt) >= Date.parse(prev.observedAt)) {
      vpnMap.set(norm.target, {
        target: norm.target,
        version: norm.version,
        provider: item.provider ? String(item.provider).trim() : null,
        observedAt: item.observedAt,
        expiresAt: item.expiresAt,
        source: String(item.source || '').trim(),
      });
    }
  }

  const proxyMap = new Map();
  for (const item of openProxies) {
    if (!item || typeof item.target !== 'string') continue;
    const expMs = Date.parse(String(item.expiresAt || ''));
    if (!Number.isFinite(expMs) || nowMs > expMs) continue;
    const norm = normalizeObservationTarget(item.target);
    if (!norm) continue;
    const prev = proxyMap.get(norm.target);
    if (!prev || Date.parse(item.observedAt) >= Date.parse(prev.observedAt)) {
      proxyMap.set(norm.target, {
        target: norm.target,
        version: norm.version,
        observedAt: item.observedAt,
        expiresAt: item.expiresAt,
        source: String(item.source || '').trim(),
      });
    }
  }

  const curatedMap = new Map();
  for (const item of curated) {
    if (!item || typeof item.target !== 'string') continue;
    const dueMs = parseDueEndMs(item.review_due);
    if (!Number.isFinite(dueMs) || nowMs > dueMs) continue;
    const key = `${item.list}|${item.target_type}|${item.target.trim().toLowerCase()}`;
    curatedMap.set(key, {
      target_type: item.target_type,
      target: item.target.trim(),
      list: item.list,
      license: String(item.license || '').trim(),
      added_at: item.added_at,
      review_due: item.review_due,
    });
  }

  const out = {
    version: 1,
    generatedAt: typeof now === 'string' ? now : new Date(nowMs).toISOString(),
    vpnEntries: Array.from(vpnMap.values()).sort((a, b) => a.target.localeCompare(b.target)),
    openProxies: Array.from(proxyMap.values()).sort((a, b) => a.target.localeCompare(b.target)),
    curated: Array.from(curatedMap.values()).sort((a, b) =>
      `${a.list}:${a.target_type}:${a.target}`.localeCompare(
        `${b.list}:${b.target_type}:${b.target}`
      )
    ),
  };

  assertPublicOwnLibrarySanitized(out);
  return out;
}

function runCli() {
  const { args } = parseCliArgs(process.argv.slice(2));
  const outPath = String(args.out || path.join(process.cwd(), 'data/own-library-public.json'));
  const nowStr = typeof args.now === 'string' ? args.now : new Date().toISOString();

  const prev = readJsonIfExists(typeof args.prev === 'string' ? args.prev : '');
  const vpnJson = readJsonIfExists(typeof args.vpn === 'string' ? args.vpn : '');
  const openJson = readJsonIfExists(typeof args['open-proxies'] === 'string' ? args['open-proxies'] : '');
  const curatedJson = readJsonIfExists(typeof args.curated === 'string' ? args.curated : '');

  const vpnEntries = [
    ...(Array.isArray(prev?.vpnEntries) ? prev.vpnEntries : []),
    ...(Array.isArray(vpnJson?.vpnEntries) ? vpnJson.vpnEntries : []),
  ];
  const openProxies = [
    ...(Array.isArray(prev?.openProxies) ? prev.openProxies : []),
    ...(Array.isArray(openJson?.openProxies) ? openJson.openProxies : []),
  ];
  const curated = Array.isArray(curatedJson?.curated)
    ? curatedJson.curated
    : Array.isArray(prev?.curated)
      ? prev.curated
      : [];

  const merged = mergePublicOwnLibrary({
    vpnEntries,
    openProxies,
    curated,
    now: nowStr,
  });

  writeFileAtomic(outPath, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(
    JSON.stringify({
      out: outPath,
      vpnEntries: merged.vpnEntries.length,
      openProxies: merged.openProxies.length,
      curated: merged.curated.length,
    })
  );
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  runCli();
}
