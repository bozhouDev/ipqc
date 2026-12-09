/**
 * 首次来源记录（Write-once in localStorage，不写任何追踪 Cookie）。
 * 只在访客首次进站时记录外部来源 origin、utm_source/medium/campaign 与初始落地页。
 */

import { cleanPath, cleanReferrer } from './url-clean';

export const FIRST_TOUCH_STORAGE_KEY = 'ipqc:first-touch:v1';

export interface FirstTouchRecord {
  referrer: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  landingPath: string;
  seenAt: string;
}

function clip(raw: string | null | undefined, max: number): string | null {
  const trimmed = (raw ?? '').trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export function parseFirstTouchFromUrl(input: {
  href: string;
  referrer: string;
  host: string;
  nowIso?: string;
}): FirstTouchRecord {
  let landingPath = '/';
  let params = new URLSearchParams();
  try {
    const url = new URL(input.href);
    landingPath = cleanPath(url.pathname).slice(0, 120);
    params = url.searchParams;
  } catch {
    // ignore
  }

  const refOrigin = cleanReferrer(input.referrer, input.host).replace(/\/$/, '');

  return {
    referrer: clip(refOrigin, 120),
    utmSource: clip(params.get('utm_source'), 80),
    utmMedium: clip(params.get('utm_medium'), 80),
    utmCampaign: clip(params.get('utm_campaign'), 80),
    landingPath,
    seenAt: input.nowIso ?? new Date().toISOString(),
  };
}

export function captureFirstTouch(): FirstTouchRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const existingRaw = window.localStorage.getItem(FIRST_TOUCH_STORAGE_KEY);
    if (existingRaw) {
      const parsed = JSON.parse(existingRaw) as Partial<FirstTouchRecord>;
      if (parsed && typeof parsed.landingPath === 'string') {
        return {
          referrer: parsed.referrer ?? null,
          utmSource: parsed.utmSource ?? null,
          utmMedium: parsed.utmMedium ?? null,
          utmCampaign: parsed.utmCampaign ?? null,
          landingPath: parsed.landingPath,
          seenAt: parsed.seenAt ?? new Date().toISOString(),
        };
      }
    }
    const created = parseFirstTouchFromUrl({
      href: window.location.href,
      referrer: document.referrer,
      host: window.location.host,
    });
    window.localStorage.setItem(FIRST_TOUCH_STORAGE_KEY, JSON.stringify(created));
    return created;
  } catch {
    return null;
  }
}

export function getFirstTouchAttributes(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(FIRST_TOUCH_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<FirstTouchRecord>;
    const attrs: Record<string, string> = {};
    if (parsed.utmSource) attrs.ft_utm_source = parsed.utmSource;
    else if (parsed.referrer) attrs.ft_ref = parsed.referrer;
    if (parsed.landingPath) attrs.ft_landing = parsed.landingPath;
    return attrs;
  } catch {
    return {};
  }
}
