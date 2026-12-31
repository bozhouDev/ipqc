#!/usr/bin/env node
/**
 * VPS 受限 SSH 运行时实验配置原子应用脚本（零外部依赖，纯 Node.js 22 可直接运行，无需 tsx，回应 P0-R2-03）。
 *
 * 典型受限 SSH 部署链路：
 *   1. 本地开发机执行 `npx tsx scripts/ab-config.mjs --kill ipsteady_promo --from-prod --out /tmp/exp-next.json`
 *   2. `scp /tmp/exp-next.json vps:/opt/ipqc/cache/experiments.incoming.json`
 *   3. `ssh vps "node /opt/ipqc/deploy/apply-experiments-config.mjs --file /opt/ipqc/cache/experiments.incoming.json --expected-version <N>"`
 *
 * 校验项：大小 <= 16KB、严格 JSON/字段结构与精确渠道链接、expectedVersion 匹配、version 严格递增、0600 临时文件原子 rename。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 16_384;
const ALLOWED_HREFS = new Set([
  'https://ipsteady.com/?c=ipqc',
  'https://ipsteady.com/pricing?c=ipqc',
  'https://ipsteady.com/static-residential?c=ipqc',
  'https://ipsteady.com/static-residential?c=ipqc#fixed-exit',
  'https://ipsteady.com/quality?c=ipqc',
  'https://ipsteady.com/quality?c=ipqc#delivery-checks',
  'https://ipsteady.com/quality?c=ipqc#risk',
  'https://ipsteady.com/use-cases/ai?c=ipqc',
  'https://ipsteady.com/us-static-residential-proxy?c=ipqc',
  'https://ipsteady.com/verify-residential-ip?c=ipqc',
  'https://ipsteady.com/static-vs-rotating-proxies?c=ipqc',
  'https://ipsteady.com/use-cases/social?c=ipqc',
  'https://ipsteady.com/use-cases/ecommerce?c=ipqc',
  'https://ipsteady.com/use-cases/tiktok?c=ipqc',
  'https://ipsteady.com/muse-static-residential-ip?c=ipqc',
]);
const SAFE_TEXT_RE = /^[^<>]{0,120}$/;
const SAFE_RUN_ID_RE = /^(?:|[a-zA-Z0-9][a-zA-Z0-9_-]{0,23})$/;
const STRUCTURED_PRICE_ANCHOR_RE = /^\$(\d{1,3}(?:\.\d{1,2})?)\/月起(?:·([^<>]{1,40}))?$/;
const APPROVED_DISCOUNT_CLAUSES = new Set(['本渠道注册新客首单月付首条可享95折']);
const LEGACY_PROMO_RUN_IDS = new Set(['', 'r001', 'r002', 'r003']);
const DEFAULT_IPSTEADY_HREF = 'https://ipsteady.com/?c=ipqc';

function isValidStrictPriceAnchor(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const match = STRUCTURED_PRICE_ANCHOR_RE.exec(trimmed);
  if (!match) return false;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0.5 || num > 999) return false;
  const clause = (match[2] ?? '').trim();
  if (clause && !APPROVED_DISCOUNT_CLAUSES.has(clause)) return false;
  return true;
}
const ALLOWED_STYLES = new Set(['card', 'compact', 'responsive']);
const ALLOWED_PLACEMENTS = new Set(['after_card', 'after_todos']);
const ALLOWED_TRIGGER_MODES = new Set([
  'issue_only',
  'all',
  'all_clean_ab',
  'mobile_clean_ab',
  'ai_risk_ab',
]);
const C1_AI_RISK_VARIANT_CTA = '查看 AI 线路选型表';
const C1_AI_RISK_VARIANT_COMPACT_CTA = '看线路选型';
const ALLOWED_COPY_MODES = new Set(['contextual', 'static']);
const ALLOWED_CLEAN_ANGLES = new Set(['price', 'dedicated']);
const ALLOWED_SCENARIO_IDS = [
  'ai_risk',
  'res_fail',
  'blacklist_hit',
  'broadcast_geo',
  'retest_hopping',
  'vps_clean',
  'general_risk',
  'res_pass_price',
  'clean_price',
];
const ALLOWED_OVERRIDE_FIELDS = ['href', 'headline', 'body', 'compactBody', 'cta', 'compactCta'];
const ALLOWED_SPEC_KEYS = new Set([
  'id',
  'runId',
  'mode',
  'trafficPercent',
  'variantRatio',
  'ttlDays',
  'control',
  'variant',
]);
const ALLOWED_PROMO_SPEC_KEYS = new Set([...ALLOWED_SPEC_KEYS, 'enabled', 'triggerMode']);

function assertSafeText(val, label) {
  if (typeof val !== 'string' || !SAFE_TEXT_RE.test(val)) {
    throw new Error(`${label} 不合法（仅允许 <=120 字符纯文本，禁止 HTML 标签）`);
  }
}

function assertExactKeys(obj, requiredKeys, optionalKeys, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`${label} 必须为对象`);
  }
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) throw new Error(`${label}.${k} 为未允许字段`);
  }
  for (const k of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) {
      throw new Error(`${label} 缺少必填字段 ${k}`);
    }
  }
}

function assertArmShape(id, arm, label) {
  if (id === 'home_mobile') {
    assertExactKeys(arm, ['showClaude', 'cta'], ['mobileTopSlot'], label);
    if (typeof arm.showClaude !== 'boolean') throw new Error(`${label}.showClaude 必须为布尔值`);
    assertSafeText(arm.cta, `${label}.cta`);
    if (
      arm.mobileTopSlot !== undefined &&
      arm.mobileTopSlot !== 'network_boost' &&
      arm.mobileTopSlot !== 'residential'
    ) {
      throw new Error(`${label}.mobileTopSlot 不合法`);
    }
    return;
  }
  if (id === 'claude_desktop') {
    assertExactKeys(arm, ['explainTerminal', 'cta', 'note'], [], label);
    if (typeof arm.explainTerminal !== 'boolean') {
      throw new Error(`${label}.explainTerminal 必须为布尔值`);
    }
    assertSafeText(arm.cta, `${label}.cta`);
    assertSafeText(arm.note, `${label}.note`);
    return;
  }
  assertExactKeys(
    arm,
    ['visible', 'href', 'headline', 'body', 'compactBody', 'cta', 'compactCta', 'onlyWhenScoreBelow'],
    ['style', 'placement', 'copyMode', 'cleanAngle', 'priceAnchor', 'scenarioOverrides'],
    label,
  );
  if (typeof arm.visible !== 'boolean') throw new Error(`${label}.visible 必须为布尔值`);
  if (typeof arm.href !== 'string' || !ALLOWED_HREFS.has(arm.href)) {
    throw new Error(`${label}.href 必须在稳稳 IP 官方落地页白名单内且带 ?c=ipqc`);
  }
  for (const k of ['headline', 'body', 'compactBody', 'cta', 'compactCta']) {
    assertSafeText(arm[k], `${label}.${k}`);
  }
  if (arm.style !== undefined && (typeof arm.style !== 'string' || !ALLOWED_STYLES.has(arm.style))) {
    throw new Error(`${label}.style 不合法`);
  }
  if (
    arm.placement !== undefined &&
    (typeof arm.placement !== 'string' || !ALLOWED_PLACEMENTS.has(arm.placement))
  ) {
    throw new Error(`${label}.placement 不合法`);
  }
  if (
    arm.copyMode !== undefined &&
    (typeof arm.copyMode !== 'string' || !ALLOWED_COPY_MODES.has(arm.copyMode))
  ) {
    throw new Error(`${label}.copyMode 不合法`);
  }
  if (
    arm.cleanAngle !== undefined &&
    (typeof arm.cleanAngle !== 'string' || !ALLOWED_CLEAN_ANGLES.has(arm.cleanAngle))
  ) {
    throw new Error(`${label}.cleanAngle 不合法`);
  }
  if (arm.priceAnchor !== undefined) {
    assertSafeText(arm.priceAnchor, `${label}.priceAnchor`);
  }
  if (arm.scenarioOverrides !== undefined) {
    assertExactKeys(arm.scenarioOverrides, [], ALLOWED_SCENARIO_IDS, `${label}.scenarioOverrides`);
    for (const [sid, override] of Object.entries(arm.scenarioOverrides)) {
      if (override === undefined) continue;
      assertExactKeys(
        override,
        [],
        ALLOWED_OVERRIDE_FIELDS,
        `${label}.scenarioOverrides.${sid}`,
      );
      for (const [fk, fv] of Object.entries(override)) {
        if (fv === undefined) continue;
        if (fk === 'href') {
          if (typeof fv !== 'string' || !ALLOWED_HREFS.has(fv)) {
            throw new Error(`${label}.scenarioOverrides.${sid}.href 不在白名单内`);
          }
        } else {
          assertSafeText(fv, `${label}.scenarioOverrides.${sid}.${fk}`);
        }
      }
    }
  }
  if (
    typeof arm.onlyWhenScoreBelow !== 'number' ||
    !Number.isFinite(arm.onlyWhenScoreBelow) ||
    arm.onlyWhenScoreBelow < 0 ||
    arm.onlyWhenScoreBelow > 100
  ) {
    throw new Error(`${label}.onlyWhenScoreBelow 不合法`);
  }
}

const ALLOWED_HOME_BASELINE_SPEC_KEYS = new Set([
  'id',
  'runId',
  'mode',
  'phase',
  'trafficPercent',
  'variantRatio',
  'ttlDays',
  'recruitStartDay',
  'recruitEndDay',
  'control',
  'variant',
]);
const ALLOWED_HOME_BASELINE_PHASES = new Set(['recruiting', 'followup_only', 'reconciling']);
const STRICT_CALENDAR_DAY_RE = /^20\d{2}-\d{2}-\d{2}$/;

function isValidStrictDay(raw) {
  if (typeof raw !== 'string' || !STRICT_CALENDAR_DAY_RE.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function assertHomeBaselineSpec(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('home_baseline 必须为对象');
  for (const k of Object.keys(s)) {
    if (!ALLOWED_HOME_BASELINE_SPEC_KEYS.has(k)) throw new Error(`home_baseline.${k} 为未允许字段`);
  }
  if (s.id !== 'home_baseline') throw new Error('home_baseline.id 错配');
  if (typeof s.runId !== 'string' || !SAFE_RUN_ID_RE.test(s.runId)) throw new Error('home_baseline.runId 不合法');
  if (!['off', 'aa', 'ab'].includes(s.mode)) throw new Error('home_baseline.mode 不合法');
  if (!ALLOWED_HOME_BASELINE_PHASES.has(s.phase)) throw new Error('home_baseline.phase 不合法');
  if (
    typeof s.trafficPercent !== 'number' ||
    !Number.isFinite(s.trafficPercent) ||
    s.trafficPercent < 0 ||
    s.trafficPercent > 100
  ) {
    throw new Error('home_baseline.trafficPercent 不合法');
  }
  if (
    typeof s.variantRatio !== 'number' ||
    !Number.isFinite(s.variantRatio) ||
    s.variantRatio < 0 ||
    s.variantRatio > 1
  ) {
    throw new Error('home_baseline.variantRatio 不合法');
  }
  if (!Number.isInteger(s.ttlDays) || s.ttlDays < 1 || s.ttlDays > 60) {
    throw new Error('home_baseline.ttlDays 不合法');
  }
  if (s.recruitStartDay !== undefined && !isValidStrictDay(s.recruitStartDay)) {
    throw new Error('home_baseline.recruitStartDay 不合法');
  }
  if (s.recruitEndDay !== undefined && !isValidStrictDay(s.recruitEndDay)) {
    throw new Error('home_baseline.recruitEndDay 不合法');
  }
  if (s.recruitStartDay && s.recruitEndDay && s.recruitEndDay < s.recruitStartDay) {
    throw new Error('home_baseline.recruitEndDay 不得早于 recruitStartDay');
  }
  for (const armName of ['control', 'variant']) {
    const arm = s[armName];
    if (!arm || typeof arm !== 'object' || Array.isArray(arm)) throw new Error(`home_baseline.${armName} 必须为对象`);
    const keys = Object.keys(arm);
    if (keys.length !== 1 || keys[0] !== 'autoSaveBaseline' || typeof arm.autoSaveBaseline !== 'boolean') {
      throw new Error(`home_baseline.${armName} 仅允许布尔字段 autoSaveBaseline`);
    }
  }
  if (s.mode === 'aa' && (s.control.autoSaveBaseline || s.variant.autoSaveBaseline)) {
    throw new Error('home_baseline A/A 期间两臂均禁止自动保存快照');
  }
  if (s.mode === 'ab') {
    if (s.control.autoSaveBaseline !== false || s.variant.autoSaveBaseline !== true) {
      throw new Error('home_baseline A/B 必须锁定 control=false、variant=true');
    }
    if (s.variantRatio !== 0.5) throw new Error('home_baseline A/B 必须为 50/50 分流');
  }
}

function assertConfigShape(cfg, options = {}) {
  const allowV2 = Boolean(options.allowV2);
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('配置必须为对象');
  const topKeys = Object.keys(cfg).sort();
  if (topKeys.join(',') !== 'experiments,updatedAt,version') throw new Error('顶层字段不合法');
  if (!Number.isSafeInteger(cfg.version) || cfg.version < 1) throw new Error('version 必须为安全正整数');
  if (typeof cfg.updatedAt !== 'string' || cfg.updatedAt.length === 0 || cfg.updatedAt.length > 64) {
    throw new Error('updatedAt 不合法');
  }
  const exps = cfg.experiments;
  if (!exps || typeof exps !== 'object' || Array.isArray(exps)) throw new Error('缺少 experiments');
  const expIds = Object.keys(exps).sort();
  const isV1 = expIds.join(',') === 'claude_desktop,home_mobile,ipsteady_promo';
  const isV2 = expIds.join(',') === 'claude_desktop,home_baseline,home_mobile,ipsteady_promo';
  if (!isV1 && !(allowV2 && isV2)) {
    throw new Error(
      isV2
        ? '禁止将 4 项 v2 配置写入 3 项 v1 目标文件（防止旧服务回滚 503），请使用 --v2 写入 experiments.v2.json'
        : 'experiments 键集合不合法',
    );
  }
  if (allowV2 && !isV2) {
    throw new Error('v2 模式必须提供原生完整 4 项配置（含 home_baseline），拒绝写入 3 项 v1 草稿覆盖随访配置');
  }
  if (isV2) {
    assertHomeBaselineSpec(exps.home_baseline);
    const promo = exps.ipsteady_promo;
    const hb = exps.home_baseline;
    if (promo.mode !== 'off' && hb.mode !== 'off') {
      throw new Error('单槽双互斥红线：禁止 ipsteady_promo（C1）与 home_baseline（L1）同时激活');
    }
    if (hb.mode !== 'off') {
      // 闭环 B04：与 schema.ts 保持 100% 一致的活跃 L1 硬门禁
      if (
        promo.enabled !== true ||
        promo.mode !== 'off' ||
        promo.triggerMode !== 'all' ||
        promo.control.visible !== true ||
        promo.variant.visible !== true
      ) {
        throw new Error(
          '启用 home_baseline 前必须确认 C1 已按 4 条件独立收口：enabled=true, mode=off, triggerMode=all, visible=true',
        );
      }
      if (!/^r\d+$/.test(hb.runId)) {
        throw new Error('活跃 home_baseline.runId 必须符合 r+数字 规范');
      }
      if (hb.trafficPercent !== 100) {
        throw new Error('活跃 home_baseline 必须锁定 trafficPercent=100');
      }
      if (!hb.recruitStartDay || !hb.recruitEndDay) {
        throw new Error('活跃 home_baseline 必须配置 recruitStartDay 与 recruitEndDay');
      }
      const recruitDays =
        Math.round(
          (Date.parse(`${hb.recruitEndDay}T00:00:00+08:00`) -
            Date.parse(`${hb.recruitStartDay}T00:00:00+08:00`)) /
            86_400_000,
        ) + 1;
      if (hb.mode === 'ab' && recruitDays < 7) {
        throw new Error(`正式 A/B 招募至少完整覆盖 7 个上海自然日，当前仅 ${recruitDays} 天`);
      }
      if (hb.ttlDays < recruitDays + 9) {
        throw new Error(`home_baseline.ttlDays(${hb.ttlDays}) 必须 >= recruitDays(${recruitDays}) + 9`);
      }
    }
  }
  for (const id of ['home_mobile', 'claude_desktop', 'ipsteady_promo']) {
    const s = exps[id];
    const isPromo = id === 'ipsteady_promo';
    const allowedKeys = isPromo ? ALLOWED_PROMO_SPEC_KEYS : ALLOWED_SPEC_KEYS;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error(`${id} 必须为对象`);
    for (const k of Object.keys(s)) {
      if (!allowedKeys.has(k)) throw new Error(`${id}.${k} 为未允许字段`);
    }
    if (s.id !== id) throw new Error(`${id}.id 错配`);
    if (typeof s.runId !== 'string' || !SAFE_RUN_ID_RE.test(s.runId)) throw new Error(`${id}.runId 不合法`);
    if (!['off', 'aa', 'ab'].includes(s.mode)) throw new Error(`${id}.mode 不合法`);
    if (
      typeof s.trafficPercent !== 'number' ||
      !Number.isFinite(s.trafficPercent) ||
      s.trafficPercent < 0 ||
      s.trafficPercent > 100
    ) {
      throw new Error(`${id}.trafficPercent 不合法`);
    }
    if (
      typeof s.variantRatio !== 'number' ||
      !Number.isFinite(s.variantRatio) ||
      s.variantRatio < 0 ||
      s.variantRatio > 1
    ) {
      throw new Error(`${id}.variantRatio 不合法`);
    }
    if (!Number.isInteger(s.ttlDays) || s.ttlDays < 1 || s.ttlDays > 60) {
      throw new Error(`${id}.ttlDays 不合法`);
    }
    if (isPromo && typeof s.enabled !== 'boolean') {
      throw new Error('ipsteady_promo.enabled 必须为布尔值');
    }
    if (
      isPromo &&
      s.triggerMode !== undefined &&
      (typeof s.triggerMode !== 'string' || !ALLOWED_TRIGGER_MODES.has(s.triggerMode))
    ) {
      throw new Error('ipsteady_promo.triggerMode 不合法');
    }
    assertArmShape(id, s.control, `${id}.control`);
    assertArmShape(id, s.variant, `${id}.variant`);
    if (isPromo && s.triggerMode === 'all_clean_ab' && s.mode === 'ab' && s.enabled) {
      if (!s.control.visible || !s.variant.visible) {
        throw new Error('ipsteady_promo all_clean_ab 开启 ab 时两臂 visible 均须为 true');
      }
      if (!s.control.cleanAngle || !s.variant.cleanAngle) {
        throw new Error('ipsteady_promo all_clean_ab 开启 ab 时两臂均须声明 cleanAngle');
      }
      if (s.control.cleanAngle === s.variant.cleanAngle) {
        throw new Error('ipsteady_promo all_clean_ab 开启 ab 时两臂 cleanAngle 必须互异');
      }
      if (!s.control.style || !s.variant.style || s.control.style !== s.variant.style) {
        throw new Error('ipsteady_promo all_clean_ab 开启 ab 时两臂均须显式声明且保持一致的 style');
      }
      if ((s.control.placement ?? 'after_card') !== (s.variant.placement ?? 'after_card')) {
        throw new Error('ipsteady_promo all_clean_ab 开启 ab 时两臂 placement 必须一致');
      }
      if (s.control.onlyWhenScoreBelow !== s.variant.onlyWhenScoreBelow) {
        throw new Error('ipsteady_promo all_clean_ab 开启 ab 时两臂 onlyWhenScoreBelow 必须一致');
      }
      if (s.control.copyMode === 'static' || s.variant.copyMode === 'static') {
        throw new Error('ipsteady_promo all_clean_ab 策略包对照禁止 copyMode=static');
      }
    }
    if (
      isPromo &&
      s.enabled &&
      s.mode === 'ab' &&
      (s.triggerMode === 'all_clean_ab' ||
        s.triggerMode === 'mobile_clean_ab' ||
        s.triggerMode === 'ai_risk_ab' ||
        !LEGACY_PROMO_RUN_IDS.has(s.runId))
    ) {
      for (const armName of ['control', 'variant']) {
        const pa = s[armName].priceAnchor;
        if (pa !== undefined && pa.trim() !== '' && !isValidStrictPriceAnchor(pa)) {
          throw new Error(
            `ipsteady_promo.${armName}.priceAnchor 须为正数金额 $X.XX/月起（>= $0.50）或加经审核渠道优惠枚举`,
          );
        }
      }
    }
    if (isPromo && s.runId === 'r004' && s.enabled) {
      if (s.mode !== 'ab') {
        throw new Error('活跃 r004 启用态必须为 mode=ab，禁止复用 r004 跑 aa 或 off 常驻');
      }
      if (s.triggerMode !== 'all_clean_ab') {
        throw new Error('活跃 r004 必须使用 triggerMode=all_clean_ab');
      }
      if (s.trafficPercent !== 100 || Math.abs(s.variantRatio - 0.5) > 1e-9) {
        throw new Error('活跃 r004 必须保持 trafficPercent=100 且 variantRatio=0.5');
      }
      if (s.ttlDays !== 28) {
        throw new Error('活跃 r004 必须锁定 ttlDays=28（对齐预注册 672 小时）');
      }
      if (!s.control.visible || !s.variant.visible) {
        throw new Error('活跃 r004 两臂 visible 均须为 true');
      }
      if (s.control.style !== 'responsive' || s.variant.style !== 'responsive') {
        throw new Error('活跃 r004 两臂均须固定为 style=responsive');
      }
      if (
        (s.control.placement ?? 'after_card') !== 'after_card' ||
        (s.variant.placement ?? 'after_card') !== 'after_card'
      ) {
        throw new Error('活跃 r004 两臂 placement 均须固定为 after_card');
      }
      if (s.control.copyMode === 'static' || s.variant.copyMode === 'static') {
        throw new Error('活跃 r004 禁止 copyMode=static');
      }
      if (s.control.cleanAngle !== 'price' || s.variant.cleanAngle !== 'dedicated') {
        throw new Error('活跃 r004 锁定 A 臂 price、B 臂 dedicated，禁止反转');
      }
      if (s.control.onlyWhenScoreBelow !== 0 || s.variant.onlyWhenScoreBelow !== 0) {
        throw new Error('活跃 r004 高分实验位 onlyWhenScoreBelow 必须为 0');
      }
      if (s.control.href !== DEFAULT_IPSTEADY_HREF || s.variant.href !== DEFAULT_IPSTEADY_HREF) {
        throw new Error('活跃 r004 禁止臂级 href 覆盖 8 页策略包默认承接页');
      }
      for (const armName of ['control', 'variant']) {
        const arm = s[armName];
        for (const fk of ['headline', 'body', 'compactBody', 'cta', 'compactCta']) {
          if (arm[fk].trim() !== '') {
            throw new Error(`活跃 r004 禁止通过臂级静态文案 ${armName}.${fk} 覆盖策略包`);
          }
        }
        if (
          arm.scenarioOverrides &&
          (arm.scenarioOverrides.clean_price !== undefined ||
            arm.scenarioOverrides.res_pass_price !== undefined)
        ) {
          throw new Error(`活跃 r004 禁止通过 ${armName}.scenarioOverrides 覆写高分实验场景`);
        }
        const pa = (arm.priceAnchor ?? '').trim();
        if (pa !== '' && !isValidStrictPriceAnchor(pa)) {
          throw new Error(
            `活跃 r004 ${armName}.priceAnchor 须为正数金额或加经审核渠道优惠枚举`,
          );
        }
      }
      if ((s.control.priceAnchor ?? '').trim() !== (s.variant.priceAnchor ?? '').trim()) {
        throw new Error('活跃 r004 两臂 priceAnchor 必须一致');
      }
    }
    if (isPromo && s.triggerMode === 'mobile_clean_ab' && s.enabled) {
      if (s.mode !== 'ab') {
        throw new Error('活跃 r005 启用态必须为 mode=ab');
      }
      if (s.triggerMode !== 'mobile_clean_ab') {
        throw new Error('活跃 r005 必须使用 triggerMode=mobile_clean_ab');
      }
      if (s.trafficPercent !== 100 || Math.abs(s.variantRatio - 0.5) > 1e-9) {
        throw new Error('活跃 r005 必须保持 trafficPercent=100 且 variantRatio=0.5');
      }
      if (s.ttlDays !== 28) {
        throw new Error('活跃 r005 必须锁定 ttlDays=28');
      }
      if (!s.control.visible || !s.variant.visible) {
        throw new Error('活跃 r005 两臂 visible 均须为 true');
      }
      if (s.control.style !== 'compact' || s.variant.style !== 'card') {
        throw new Error('活跃 r005 锁定 A 臂 compact、B 臂 card');
      }
      if (
        (s.control.placement ?? 'after_card') !== 'after_card' ||
        (s.variant.placement ?? 'after_card') !== 'after_card'
      ) {
        throw new Error('活跃 r005 两臂 placement 均须固定为 after_card');
      }
      if (s.control.copyMode === 'static' || s.variant.copyMode === 'static') {
        throw new Error('活跃 r005 禁止 copyMode=static');
      }
      if (s.control.cleanAngle !== 'price' || s.variant.cleanAngle !== 'price') {
        throw new Error('活跃 r005 两臂均须锁定 cleanAngle=price');
      }
      if (s.control.onlyWhenScoreBelow !== 0 || s.variant.onlyWhenScoreBelow !== 0) {
        throw new Error('活跃 r005 onlyWhenScoreBelow 必须为 0');
      }
      if (s.control.href !== DEFAULT_IPSTEADY_HREF || s.variant.href !== DEFAULT_IPSTEADY_HREF) {
        throw new Error('活跃 r005 禁止臂级 href 覆盖定价承接页');
      }
      if ((s.control.priceAnchor ?? '').trim() !== (s.variant.priceAnchor ?? '').trim()) {
        throw new Error('活跃 r005 两臂 priceAnchor 必须一致');
      }
    }
    if (isPromo && (s.triggerMode === 'ai_risk_ab' || s.runId === 'r006') && s.enabled) {
      if (s.mode !== 'ab') {
        throw new Error('活跃 C1（ai_risk_ab）启用态必须为 mode=ab');
      }
      if (s.triggerMode !== 'ai_risk_ab') {
        throw new Error('活跃 C1 必须使用 triggerMode=ai_risk_ab');
      }
      if (s.trafficPercent !== 100 || Math.abs(s.variantRatio - 0.5) > 1e-9) {
        throw new Error('活跃 C1 必须保持 trafficPercent=100 且 variantRatio=0.5');
      }
      if (s.ttlDays !== 28) {
        throw new Error('活跃 C1 必须锁定 ttlDays=28（对齐预注册 672 小时）');
      }
      if (!s.control.visible || !s.variant.visible) {
        throw new Error('活跃 C1 两臂 visible 均须为 true');
      }
      if (s.control.style !== 'responsive' || s.variant.style !== 'responsive') {
        throw new Error('活跃 C1 两臂均须固定为 style=responsive');
      }
      if (
        (s.control.placement ?? 'after_card') !== 'after_card' ||
        (s.variant.placement ?? 'after_card') !== 'after_card'
      ) {
        throw new Error('活跃 C1 两臂 placement 均须固定为 after_card');
      }
      if (s.control.copyMode === 'static' || s.variant.copyMode === 'static') {
        throw new Error('活跃 C1 禁止 copyMode=static');
      }
      if (s.control.cleanAngle !== 'price' || s.variant.cleanAngle !== 'price') {
        throw new Error('活跃 C1 两臂均须保持 cleanAngle=price');
      }
      if (s.control.onlyWhenScoreBelow !== 0 || s.variant.onlyWhenScoreBelow !== 0) {
        throw new Error('活跃 C1 onlyWhenScoreBelow 必须为 0');
      }
      if (s.control.href !== DEFAULT_IPSTEADY_HREF || s.variant.href !== DEFAULT_IPSTEADY_HREF) {
        throw new Error('活跃 C1 禁止臂级 href 覆盖 /use-cases/ai 默认落地页');
      }
      for (const armName of ['control', 'variant']) {
        const arm = s[armName];
        for (const fk of ['headline', 'body', 'compactBody', 'cta', 'compactCta']) {
          if (arm[fk].trim() !== '') {
            throw new Error(`活跃 C1 禁止通过臂级静态文案 ${armName}.${fk} 覆盖全站文案`);
          }
        }
        const pa = (arm.priceAnchor ?? '').trim();
        if (pa !== '' && !isValidStrictPriceAnchor(pa)) {
          throw new Error(`活跃 C1 ${armName}.priceAnchor 须为正数金额或加经审核渠道优惠枚举`);
        }
      }
      if ((s.control.priceAnchor ?? '').trim() !== (s.variant.priceAnchor ?? '').trim()) {
        throw new Error('活跃 C1 两臂 priceAnchor 必须一致');
      }
      if (s.control.scenarioOverrides && Object.keys(s.control.scenarioOverrides).length > 0) {
        throw new Error('活跃 C1 A 臂（control）禁止配置 scenarioOverrides');
      }
      const vOv = s.variant.scenarioOverrides;
      const vKeys = vOv ? Object.keys(vOv) : [];
      if (!vOv || vKeys.length !== 1 || vKeys[0] !== 'ai_risk' || !vOv.ai_risk) {
        throw new Error('活跃 C1 B 臂（variant）必须且仅允许配置 scenarioOverrides.ai_risk');
      }
      for (const disallowed of ['href', 'headline', 'body', 'compactBody']) {
        if (vOv.ai_risk[disallowed] !== undefined && String(vOv.ai_risk[disallowed]).trim() !== '') {
          throw new Error(`活跃 C1 单变量实验禁止覆写 ai_risk.${disallowed}`);
        }
      }
      if (
        vOv.ai_risk.cta !== C1_AI_RISK_VARIANT_CTA ||
        vOv.ai_risk.compactCta !== C1_AI_RISK_VARIANT_COMPACT_CTA
      ) {
        throw new Error(
          `活跃 C1 B 臂按钮文案必须为「${C1_AI_RISK_VARIANT_CTA}」/「${C1_AI_RISK_VARIANT_COMPACT_CTA}」`,
        );
      }
    }
  }
}

function parseArgs(argv) {
  const out = {
    file: null,
    target: null,
    v2: false,
    migrateFromV1: false,
    expectedVersion: NaN,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) out.file = argv[++i];
    else if (argv[i] === '--target' && argv[i + 1]) out.target = argv[++i];
    else if (argv[i] === '--v2') out.v2 = true;
    else if (argv[i] === '--migrate-from-v1') {
      out.v2 = true;
      out.migrateFromV1 = true;
    } else if (argv[i] === '--expected-version' && argv[i + 1]) out.expectedVersion = Number(argv[++i]);
  }
  if (!out.target) {
    out.target = path.join(
      process.env.IPQC_CACHE_DIR || '/opt/ipqc/cache',
      out.v2 ? 'experiments.v2.json' : 'experiments.json',
    );
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file || !Number.isSafeInteger(args.expectedVersion) || args.expectedVersion < 1) {
    console.error(
      '用法：node deploy/apply-experiments-config.mjs --file <incoming.json> --expected-version <N> [--v2] [--migrate-from-v1] [--target <path>]',
    );
    process.exitCode = 1;
    return;
  }
  const st = fs.lstatSync(args.file);
  if (!st.isFile() || st.size > MAX_BYTES) {
    throw new Error(`输入文件超限或非普通文件（禁止符号链接，上限 ${MAX_BYTES} 字节）`);
  }
  const incoming = JSON.parse(fs.readFileSync(args.file, 'utf8'));
  assertConfigShape(incoming, { allowV2: args.v2 });

  const targetPath = path.resolve(args.target);
  const targetDir = path.dirname(targetPath);
  const targetBase = path.basename(targetPath);
  // 闭环 B03：协议与规范化目标文件名强绑定，严禁错写导致 503
  if (args.v2 && targetBase !== 'experiments.v2.json') {
    throw new Error(`协议与目标文件名不匹配：--v2 仅允许写入 experiments.v2.json，拒绝写入 ${targetBase}`);
  }
  if (!args.v2 && targetBase !== 'experiments.json') {
    throw new Error(`协议与目标文件名不匹配：v1 仅允许写入 experiments.json，拒绝写入 ${targetBase}`);
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const v1Path = path.join(targetDir, 'experiments.json');
  const v2Path = path.join(targetDir, 'experiments.v2.json');
  // 跨版本全局锁（与 store.ts 共享同一路径）
  const lockPath = path.join(targetDir, '.experiments.global.lock');
  const token = crypto.randomBytes(12).toString('hex');
  const tmpLock = `${lockPath}.tmp.${process.pid}.${token}`;
  fs.writeFileSync(tmpLock, JSON.stringify({ pid: process.pid, token, startedAt: Date.now() }), {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    fs.linkSync(tmpLock, lockPath);
  } finally {
    try {
      if (fs.existsSync(tmpLock)) fs.unlinkSync(tmpLock);
    } catch {
      // ignore
    }
  }

  try {
    const hasV1 = fs.existsSync(v1Path);
    const hasV2 = fs.existsSync(v2Path);

    if (!args.v2 && hasV2) {
      throw new Error('目录已存在 experiments.v2.json，禁止旧 v1 路径篡改回滚垫 experiments.json');
    }

    let v1Cur = null;
    let v2Cur = null;
    if (hasV1) {
      v1Cur = JSON.parse(fs.readFileSync(v1Path, 'utf8'));
      if (!Number.isSafeInteger(v1Cur?.version) || v1Cur.version < 1) {
        throw new Error('现有 experiments.json 损坏，请人工先备份修复');
      }
    }
    if (hasV2) {
      v2Cur = JSON.parse(fs.readFileSync(v2Path, 'utf8'));
      if (!Number.isSafeInteger(v2Cur?.version) || v2Cur.version < 1) {
        throw new Error('现有 experiments.v2.json 损坏，请人工先备份修复');
      }
    }

    const currentMaxVersion = Math.max(v1Cur?.version ?? 1, v2Cur?.version ?? 0);
    if (currentMaxVersion !== args.expectedVersion) {
      throw new Error(`跨版本冲突：expectedVersion=${args.expectedVersion}, actual=${currentMaxVersion}`);
    }
    if (incoming.version <= currentMaxVersion) {
      throw new Error(`新版本(${incoming.version})必须严格大于当前最大版本(${currentMaxVersion})`);
    }

    if (args.migrateFromV1 && hasV2) {
      throw new Error('experiments.v2.json 已存在，禁止重复执行 --migrate-from-v1');
    }

    if (args.v2 && !hasV2) {
      if (!args.migrateFromV1) {
        throw new Error('首次创建 experiments.v2.json 必须显式传入 --migrate-from-v1');
      }
      if (!hasV1 || !v1Cur) {
        throw new Error('首次迁移至 v2 要求目录内已存在合法的 experiments.json 基线文件');
      }
      const p = v1Cur.experiments?.ipsteady_promo;
      if (
        p?.enabled !== true ||
        p?.mode !== 'off' ||
        p?.triggerMode !== 'all' ||
        p?.control?.visible !== true ||
        p?.variant?.visible !== true
      ) {
        throw new Error(
          '现有 experiments.json 中 C1（ipsteady_promo）未满足全部 4 项收口条件（enabled=true, mode=off, triggerMode=all, control/variant.visible=true），拒绝迁移至 v2',
        );
      }
      if (incoming.experiments.home_baseline.mode !== 'off') {
        throw new Error('首次迁移至 v2 必须先以 home_baseline.mode=off 落盘，禁止一步抢跑激活 L1');
      }
      const canonicalize = (val) => {
        if (val === null || typeof val !== 'object') return JSON.stringify(val);
        if (Array.isArray(val)) return `[${val.map(canonicalize).join(',')}]`;
        const ks = Object.keys(val)
          .filter((k) => val[k] !== undefined)
          .sort();
        return `{${ks.map((k) => `${JSON.stringify(k)}:${canonicalize(val[k])}`).join(',')}}`;
      };
      for (const k of ['home_mobile', 'claude_desktop', 'ipsteady_promo']) {
        if (canonicalize(v1Cur.experiments?.[k]) !== canonicalize(incoming.experiments?.[k])) {
          throw new Error(
            `首次迁移至 v2 严禁修改既有 v1 实验基线（${k} 与当前磁盘 experiments.json 不一致，禁止借迁移关闭或篡改广告配置）`,
          );
        }
      }
    }

    const serialized = `${JSON.stringify(incoming, null, 2)}\n`;
    if (Buffer.byteLength(serialized, 'utf8') > MAX_BYTES) {
      throw new Error('序列化后超过 16KB 上限');
    }

    const prevTargetRaw = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : null;
    const prevV1Raw = args.v2 && fs.existsSync(v1Path) ? fs.readFileSync(v1Path, 'utf8') : null;
    const nonce = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    const tmpTarget = `${targetPath}.tmp.${nonce}`;
    const v1Tmp = `${v1Path}.tmp.${nonce}`;

    let v1Serialized = null;
    if (args.v2) {
      const v1Projection = {
        version: incoming.version,
        updatedAt: incoming.updatedAt,
        experiments: {
          home_mobile: incoming.experiments.home_mobile,
          claude_desktop: incoming.experiments.claude_desktop,
          ipsteady_promo: incoming.experiments.ipsteady_promo,
        },
      };
      assertConfigShape(v1Projection, { allowV2: false });
      v1Serialized = `${JSON.stringify(v1Projection, null, 2)}\n`;
      if (Buffer.byteLength(v1Serialized, 'utf8') > MAX_BYTES) {
        throw new Error('v1 回滚垫序列化后超过 16KB 上限');
      }
    }

    let primaryRenamed = false;
    try {
      fs.writeFileSync(tmpTarget, serialized, { encoding: 'utf8', mode: 0o600 });
      if (args.v2 && v1Serialized !== null) {
        fs.writeFileSync(v1Tmp, v1Serialized, { encoding: 'utf8', mode: 0o600 });
      }
      fs.renameSync(tmpTarget, targetPath);
      primaryRenamed = true;

      if (args.v2 && v1Serialized !== null) {
        fs.renameSync(v1Tmp, v1Path);
      }

      // 写后回读一致性校验
      const verifyTarget = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
      assertConfigShape(verifyTarget, { allowV2: args.v2 });
      if (verifyTarget.version !== incoming.version) {
        throw new Error('主文件写后回读版本不一致');
      }
      if (args.v2) {
        const verifyV1 = JSON.parse(fs.readFileSync(v1Path, 'utf8'));
        assertConfigShape(verifyV1, { allowV2: false });
        if (verifyV1.version !== incoming.version) {
          throw new Error('v1 回滚垫写后回读版本不一致');
        }
      }
    } catch (writeErr) {
      if (primaryRenamed) {
        try {
          if (prevTargetRaw !== null) {
            const recTarget = `${targetPath}.recover.${nonce}`;
            fs.writeFileSync(recTarget, prevTargetRaw, { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(recTarget, targetPath);
          } else if (fs.existsSync(targetPath)) {
            fs.unlinkSync(targetPath);
          }
          if (args.v2 && prevV1Raw !== null) {
            const recV1 = `${v1Path}.recover.${nonce}`;
            fs.writeFileSync(recV1, prevV1Raw, { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(recV1, v1Path);
          }
        } catch {
          // best-effort rollback
        }
      }
      try {
        if (fs.existsSync(tmpTarget)) fs.unlinkSync(tmpTarget);
      } catch {
        // ignore
      }
      try {
        if (fs.existsSync(v1Tmp)) fs.unlinkSync(v1Tmp);
      } catch {
        // ignore
      }
      throw writeErr;
    }

    console.log(
      JSON.stringify({
        ok: true,
        schemaVersion: args.v2 ? 'v2' : 'v1',
        target: targetPath,
        version: incoming.version,
      }),
    );
  } finally {
    try {
      const curLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (curLock?.token === token) fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

main();
