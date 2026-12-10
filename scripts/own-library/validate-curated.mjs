#!/usr/bin/env node
/**
 * 人工名单校验与公开派生导出脚本（Plan B §3.1 / §3.4）。
 *
 * 校验内容：
 * 1. `src/data/curated-ranges.json` 完整结构与目标格式（asn / cidr / registrant）。
 * 2. 3.0 隔离规则：拒绝任何商业/外部情报接口（proxycheck、ipquery、ipapi.is、scamalytics、ip-api、ipqs、abuseipdb 等）或 avastel 调查线索直接入库。
 * 3. 复核与撤销状态：超过 `review_due` 自动降为 `needs_review` 并剔出活跃公开派生；`revoked` 保留在真源中但必须带 `revoke_reason` 且不导出至公开派生。
 * 4. 公开派生导出彻底剥离 `evidence`、`reviewer`、`revoke_reason`。
 *
 * 用法：
 *   node scripts/own-library/validate-curated.mjs \
 *     --input src/data/curated-ranges.json \
 *     --public-out .cache/own-library/curated-public.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertPublicOwnLibrarySanitized,
  findForbiddenOwnLibrarySource,
  getCuratedEffectiveStatus,
  ipv4ToInt,
  ipv6ToParts,
  parseCliArgs,
  parseDueEndMs,
  writeFileAtomic,
} from './common.mjs';

const VALID_TARGET_TYPES = new Set(['asn', 'cidr', 'registrant']);
const VALID_LISTS = new Set(['isp_proxy_asn', 'leasing_entity', 'vpn_range']);
const VALID_STATUSES = new Set(['active', 'revoked']);

function isValidAsn(target) {
  const m = /^(?:AS)?(\d+)$/i.exec(String(target || '').trim());
  if (!m) return false;
  const num = Number(m[1]);
  return Number.isInteger(num) && num > 0 && num <= 0xffffffff;
}

function isValidCidr(target) {
  const s = String(target || '').trim();
  const slash = s.indexOf('/');
  if (slash === -1) return false;
  const addr = s.slice(0, slash);
  const prefix = Number(s.slice(slash + 1));
  if (!Number.isInteger(prefix) || prefix < 0) return false;
  if (addr.includes(':')) {
    return prefix <= 128 && ipv6ToParts(addr) !== null;
  }
  return prefix <= 32 && ipv4ToInt(addr) !== null;
}

export function validateCuratedRecords(records, { now = new Date().toISOString() } = {}) {
  if (!Array.isArray(records)) {
    return {
      ok: false,
      errors: ['Curated ranges JSON must be an array of CuratedRangeRecord'],
      active: [],
      needsReview: [],
      revoked: [],
      publicCurated: [],
    };
  }

  const nowMs = typeof now === 'number' ? now : Date.parse(String(now));
  const errors = [];
  const active = [];
  const needsReview = [];
  const revoked = [];
  const publicCurated = [];
  const seenKeys = new Set();

  records.forEach((rec, idx) => {
    const prefix = `record[${idx}]`;
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      errors.push(`${prefix}: must be an object`);
      return;
    }

    const rowErrors = [];
    if (!VALID_TARGET_TYPES.has(rec.target_type)) {
      rowErrors.push(`${prefix}.target_type invalid: ${String(rec.target_type)}`);
    }
    if (!rec.target || typeof rec.target !== 'string' || !rec.target.trim()) {
      rowErrors.push(`${prefix}.target is required`);
    } else if (rec.target_type === 'asn' && !isValidAsn(rec.target)) {
      rowErrors.push(`${prefix}.target invalid ASN: ${rec.target}`);
    } else if (rec.target_type === 'cidr' && !isValidCidr(rec.target)) {
      rowErrors.push(`${prefix}.target invalid CIDR: ${rec.target}`);
    }

    if (!VALID_LISTS.has(rec.list)) {
      rowErrors.push(`${prefix}.list invalid: ${String(rec.list)}`);
    }

    if (!rec.evidence || typeof rec.evidence !== 'string' || !rec.evidence.trim()) {
      rowErrors.push(`${prefix}.evidence is required`);
    } else {
      const forbidden = findForbiddenOwnLibrarySource(rec.evidence);
      if (forbidden) {
        rowErrors.push(
          `${prefix}.evidence violates 3.0 isolation (forbidden source "${forbidden}")`
        );
      }
    }

    if (!rec.license || typeof rec.license !== 'string' || !rec.license.trim()) {
      rowErrors.push(`${prefix}.license is required`);
    } else {
      const forbidden = findForbiddenOwnLibrarySource(rec.license);
      if (forbidden) {
        rowErrors.push(
          `${prefix}.license violates 3.0 isolation (forbidden source "${forbidden}")`
        );
      }
    }

    if (!rec.reviewer || typeof rec.reviewer !== 'string' || !rec.reviewer.trim()) {
      rowErrors.push(`${prefix}.reviewer is required`);
    }

    const addedMs = Date.parse(String(rec.added_at || ''));
    const dueMs = parseDueEndMs(rec.review_due);
    if (!Number.isFinite(addedMs)) {
      rowErrors.push(`${prefix}.added_at invalid: ${String(rec.added_at)}`);
    }
    if (!Number.isFinite(dueMs)) {
      rowErrors.push(`${prefix}.review_due invalid: ${String(rec.review_due)}`);
    } else if (Number.isFinite(addedMs) && dueMs < addedMs) {
      rowErrors.push(`${prefix}.review_due cannot be earlier than added_at`);
    }

    if (!VALID_STATUSES.has(rec.status)) {
      rowErrors.push(`${prefix}.status invalid: ${String(rec.status)}`);
    }
    if (rec.status === 'revoked' && (!rec.revoke_reason || !String(rec.revoke_reason).trim())) {
      rowErrors.push(`${prefix}.revoke_reason is required when status="revoked"`);
    }

    if (rec.target && rec.target_type && rec.list) {
      const dedupKey = `${rec.list}|${rec.target_type}|${String(rec.target).trim().toLowerCase()}`;
      if (seenKeys.has(dedupKey)) {
        rowErrors.push(`${prefix}: duplicate curated target (${dedupKey})`);
      }
      seenKeys.add(dedupKey);
    }

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
      return;
    }

    const effStatus = getCuratedEffectiveStatus(rec, nowMs);
    if (effStatus === 'revoked') {
      revoked.push(rec);
    } else if (effStatus === 'needs_review') {
      needsReview.push(rec);
    } else {
      active.push(rec);
      publicCurated.push({
        target_type: rec.target_type,
        target: rec.target.trim(),
        list: rec.list,
        license: rec.license.trim(),
        added_at: rec.added_at,
        review_due: rec.review_due,
      });
    }
  });

  if (errors.length === 0) {
    assertPublicOwnLibrarySanitized({ curated: publicCurated });
  }

  return {
    ok: errors.length === 0,
    errors,
    active,
    needsReview,
    revoked,
    publicCurated,
  };
}

function runCli() {
  const { args } = parseCliArgs(process.argv.slice(2));
  const inputPath = String(args.input || path.join(process.cwd(), 'src/data/curated-ranges.json'));
  const nowStr = typeof args.now === 'string' ? args.now : new Date().toISOString();

  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const records = Array.isArray(raw) ? raw : Array.isArray(raw?.records) ? raw.records : null;
  const result = validateCuratedRecords(records, { now: nowStr });

  if (!result.ok) {
    console.error(`[validate-curated] validation failed (${inputPath}):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  if (result.needsReview.length > 0) {
    console.warn(
      `[validate-curated] warning: ${result.needsReview.length} curated record(s) past review_due (degraded to needs_review & excluded from active export)`
    );
    if (args['fail-on-needs-review']) {
      process.exit(1);
    }
  }

  if (args['public-out']) {
    const payload = {
      version: 1,
      generatedAt: nowStr,
      curated: result.publicCurated,
    };
    assertPublicOwnLibrarySanitized(payload);
    writeFileAtomic(String(args['public-out']), `${JSON.stringify(payload, null, 2)}\n`);
  }

  console.log(
    JSON.stringify({
      input: inputPath,
      total: records.length,
      active: result.active.length,
      needsReview: result.needsReview.length,
      revoked: result.revoked.length,
      exportedPublic: result.publicCurated.length,
    })
  );
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  runCli();
}
