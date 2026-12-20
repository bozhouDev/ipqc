/**
 * 前端轻量交互工具：安全 DOM ID 映射、剪贴板复制、白名单埋点
 *
 * 严格约束：
 * - DOM ID / aria 属性中绝不暴露任何内部黑话词；
 * - 埋点仅允许白名单枚举字段，严禁上报 IP、原始毫秒数组、SSID 或用户自由输入。
 */

import { trackEvent } from '@/lib/analytics/client';
import type {
  BoostAiFocus,
  BoostAiMode,
  BoostBottleneckKind,
  BoostDimensionKey,
  BoostEnvId,
  BoostOs,
  BoostRetestOutcome,
  BoostRetestComparison,
  BoostSafetyCheckKey,
  BoostScoreTier,
  BoostSymptomId,
} from '@/lib/tools/network-boost-types';
import { deltaBand } from '@/lib/tools/network-boost-retest';
import type { ShareCardSkin } from './share-canvas';

export type BoostSafetySimOverride = 'auto' | 'ok' | 'warn' | 'risk';

/** 将维度 key 映射为不含内部术语的安全 DOM 锚点后缀 */
export const SAFE_DOM_DIM_ID: Readonly<Record<BoostDimensionKey, string>> = {
  page_start: 'start',
  stability: 'stable',
  route_health: 'route',
  bandwidth: 'bw',
  bufferbloat: 'load',
};

/** 将安全检查项 key 映射为不含内部术语的安全 DOM 锚点后缀 */
export const SAFE_DOM_SAFETY_ID: Readonly<Record<BoostSafetyCheckKey, string>> = {
  transport_integrity: 'transport',
  proxy_interception: 'proxy',
  dns_privacy: 'dns',
  webrtc_exposure: 'rtc',
  exit_reputation: 'exit',
};

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function trackBoostScanStart(params: {
  origin: 'live' | 'preset';
  isRetest: boolean;
  env: BoostEnvId | '';
  symptom: BoostSymptomId | '';
  os: BoostOs;
}): void {
  trackEvent('boost_scan_start', {
    origin: params.origin,
    is_retest: params.isRetest,
    env: params.env || 'unspecified',
    symptom: params.symptom || 'unspecified',
    os: params.os,
  });
}

export function trackBoostScanDone(params: {
  origin: 'live' | 'preset';
  tier: BoostScoreTier | 'none';
  bottleneck: BoostBottleneckKind;
  measuredCount: number;
}): void {
  trackEvent('boost_scan_done', {
    origin: params.origin,
    tier: params.tier,
    bottleneck: params.bottleneck,
    measured_count: params.measuredCount,
  });
}

export function trackBoostPromptCopy(params: {
  mode: BoostAiMode;
  focus?: BoostAiFocus;
  os: BoostOs;
  isRetest: boolean;
  origin: 'live' | 'preset';
}): void {
  trackEvent('boost_prompt_copy', {
    mode: params.mode,
    focus: params.focus ?? 'speed',
    os: params.os,
    is_retest: params.isRetest,
    origin: params.origin,
  });
}

export function trackBoostRetestDone(params: {
  origin: 'live' | 'preset';
  outcome: BoostRetestOutcome;
  comparison?: BoostRetestComparison;
  bottleneck: BoostBottleneckKind;
}): void {
  const cmp = params.comparison;
  trackEvent('boost_retest_done', {
    origin: params.origin,
    outcome: cmp?.basis && cmp.basis !== 'same' ? 'not_comparable' : params.outcome,
    ...(cmp && {
      raw_outcome: params.outcome,
      change: cmp.change,
      basis: cmp.basis,
      total_delta: cmp.basis === 'same' ? deltaBand(cmp.totalDelta) : 'unavailable',
      primary_delta: cmp.basis === 'same' ? deltaBand(cmp.primaryDelta) : 'unavailable',
      stayed_healthy: cmp.before.bottleneck === 'healthy' && cmp.after.bottleneck === 'healthy',
      speed_test: cmp.after.includesSpeedTest,
    }),
    bottleneck: params.bottleneck,
  });
}

export function trackBoostShareExport(params: {
  action: 'download' | 'copy' | 'native';
  skin: ShareCardSkin;
  isRetest: boolean;
  origin: 'live' | 'preset';
}): void {
  trackEvent('boost_share_export', {
    action: params.action,
    skin: params.skin,
    is_retest: params.isRetest,
    origin: params.origin,
  });
}

export function formatLocalTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '';
  }
}
