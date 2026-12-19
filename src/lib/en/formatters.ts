import type { AiRiskTier, DnsblCategory, IpType, ScoreGrade } from '@/types/ipqc';

export interface PreviousExitDiff {
  prevIpMasked: string;
  prevScore: number;
  delta: number;
  prevSummary: string;
}

const SPECIAL_REGION_FALLBACK: Record<string, string> = {
  UK: 'United Kingdom',
  EU: 'European Union',
};

let regionDisplayNames: Intl.DisplayNames | null | undefined;

function getRegionDisplayNames(): Intl.DisplayNames | null {
  if (regionDisplayNames !== undefined) return regionDisplayNames;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
      return regionDisplayNames;
    }
  } catch {
    // Ignore unsupported Intl.DisplayNames environments
  }
  regionDisplayNames = null;
  return null;
}

export function countryCodeToEnName(code: string | null | undefined): string {
  if (!code || !code.trim()) return 'Unknown';
  const upper = code.trim().toUpperCase();
  if (upper === 'XX' || upper === 'ZZ' || upper === 'T1') return 'Unknown';
  if (SPECIAL_REGION_FALLBACK[upper]) return SPECIAL_REGION_FALLBACK[upper];

  if (/^[A-Z]{2}$/.test(upper)) {
    const display = getRegionDisplayNames();
    if (display) {
      try {
        const resolved = display.of(upper);
        if (resolved && resolved.toUpperCase() !== upper) {
          return resolved;
        }
      } catch {
        // Fallback to upper code
      }
    }
    return upper;
  }

  return code.trim();
}

export function formatIpTypeEn(type: IpType, rawLabelZh?: string | null): string {
  const raw = rawLabelZh?.trim();
  if (raw) {
    if (raw === '骨干网') return 'Tier-1 / Backbone Transit';
    if (raw === '运营商网络 · 疑似转租') return 'ISP Network (Suspected Sublease)';
    if (raw === 'ISP 代理段') return 'ISP Proxy Range';
    if (raw === '运营商网络 · 未确认家宽') return 'Unverified ISP Network';
    if (raw === '住宅家宽') return 'Verified Residential ISP';
    if (raw === '移动蜂窝') return 'Mobile Carrier (CGNAT)';
    if (raw === '数据中心/机房') return 'Datacenter / Hosting';
    if (raw === '商业宽带') return 'Business Broadband';
    if (raw === '教育机构') return 'Education Network';
    if (raw === '政府机构') return 'Government Network';
    if (raw === '未知类型') return 'Unknown Network Type';
  }

  switch (type) {
    case 'residential':
      return 'Verified Residential ISP';
    case 'isp_unverified':
      return 'Unverified ISP Network';
    case 'mobile':
      return 'Mobile Carrier (CGNAT)';
    case 'datacenter':
      return 'Datacenter / Hosting';
    case 'business':
      return 'Business Broadband';
    case 'education':
      return 'Education Network';
    case 'government':
      return 'Government Network';
    case 'unknown':
    default:
      return 'Unknown Network Type';
  }
}

export function formatPurityGradeEn(grade: ScoreGrade): {
  label: string;
  riskLabel: string;
  summary: string;
} {
  switch (grade) {
    case 'extremely_clean':
      return {
        label: 'Extremely Clean',
        riskLabel: 'Minimal Risk',
        summary: 'Little evidence of abuse. Check the network type separately for residential, mobile or backbone status.',
      };
    case 'clean':
      return {
        label: 'Clean',
        riskLabel: 'Low Risk',
        summary: 'Clean enterprise cloud, Anycast infrastructure, or compliant private relay with no blacklist hits.',
      };
    case 'moderate':
      return {
        label: 'Moderate',
        riskLabel: 'Mild Risk',
        summary: 'Public VPS hosting, cross-region broadcast, or minor neighbor variance without blacklist hits.',
      };
    case 'mild_risk':
      return {
        label: 'Elevated Noise',
        riskLabel: 'Moderate Risk',
        summary: 'High-turnover proxy-bearing range, single-source blacklist hit, or mild /24 subnet pollution.',
      };
    case 'risky':
      return {
        label: 'High Risk',
        riskLabel: 'High Risk',
        summary: 'Commercial VPN exit, open proxy, multi-source blacklist hits, or significant /24 subnet pollution.',
      };
    case 'high_risk':
      return {
        label: 'Critical Risk',
        riskLabel: 'Critical Risk',
        summary: 'Tor exit node, Spamhaus DROP, or severe multi-source blacklist hits likely to trigger strict blocks.',
      };
    case 'insufficient':
    default:
      return {
        label: 'Insufficient Evidence',
        riskLabel: 'Not Scored',
        summary: 'Fewer than two independent public signal sources returned data; no total score is forced.',
      };
  }
}

export function formatAiRiskTierEn(tier: AiRiskTier): {
  label: string;
  banLikelihoodLabel: string;
  description: string;
} {
  switch (tier) {
    case 'minimal':
      return {
        label: 'Natural Environment',
        banLikelihoodLabel: 'Minimal Risk',
        description:
          'Compliant exit region and clean IP reputation with no detected DNS/WebRTC leaks, split routing, or browser environment contradictions.',
      };
    case 'low':
      return {
        label: 'Generally Steady',
        banLikelihoodLabel: 'Low Risk',
        description:
          'Solid overall network posture with only minor datacenter attributes or non-core environment variance; keep exit routing stable.',
      };
    case 'elevated':
      return {
        label: 'Elevated Risk Triggers',
        banLikelihoodLabel: 'Moderate Risk',
        description:
          'Noticeable datacenter attributes, dual-stack divergence, multi-host split routing, or single-point risk signals that more readily trigger extra verification.',
      };
    case 'high':
      return {
        label: 'High Risk Signals',
        banLikelihoodLabel: 'High Risk',
        description:
          'Public blacklist hits, commercial VPN markers, severe transport leaks, heavy subnet pollution, or browser environment contradictions.',
      };
    case 'critical':
    default:
      return {
        label: 'Critical Restriction Risk',
        banLikelihoodLabel: 'Critical Risk',
        description:
          'Exit located in an unsupported region, Tor exit node, or highest-severity malicious prefix likely to face immediate network-layer rejection.',
      };
  }
}

export function formatDnsblCategoryEn(category: DnsblCategory): string {
  switch (category) {
    case 'mail_policy':
      return 'Mail Policy';
    case 'attack':
      return 'Attack & Scanning';
    case 'proxy_abuse':
      return 'Proxy & Botnet Abuse';
    case 'tor_exit':
      return 'Tor Exit';
    case 'policy_info':
    default:
      return 'Policy Notice (No Penalty)';
  }
}

interface StoredExitSnapshot {
  ip: string;
  score: number;
  summary: string;
}

interface StoredExitState {
  current: StoredExitSnapshot;
  previous: StoredExitSnapshot | null;
}

function maskIpForSessionDiff(ip: string): string {
  const trimmed = ip.trim();
  if (trimmed.includes('.')) {
    const parts = trimmed.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.*.*`;
    }
  }
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':').filter((p) => p.length > 0);
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}::*`;
    }
    if (parts.length === 1) {
      return `${parts[0]}::*`;
    }
    return '::*';
  }
  return '***';
}

function isValidSnapshot(value: unknown): value is StoredExitSnapshot {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.ip === 'string' &&
    obj.ip.trim().length > 0 &&
    typeof obj.score === 'number' &&
    Number.isFinite(obj.score) &&
    typeof obj.summary === 'string'
  );
}

function parseStoredExitState(raw: string | null): StoredExitState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (isValidSnapshot(obj.current)) {
      return {
        current: obj.current,
        previous: isValidSnapshot(obj.previous) ? obj.previous : null,
      };
    }
    if (isValidSnapshot(obj)) {
      return {
        current: obj,
        previous: null,
      };
    }
  } catch {
    // Ignore malformed storage entries
  }
  return null;
}

export function syncSessionExitDiff(
  storageKey: string,
  currentIp: string | null,
  currentScore: number | null,
  currentSummary: string,
): PreviousExitDiff | null {
  if (typeof window === 'undefined') return null;
  if (!currentIp || !currentIp.trim() || currentScore === null || !Number.isFinite(currentScore)) {
    return null;
  }

  const normalizedIp = currentIp.trim();
  const normalizedScore = Math.round(currentScore);
  const currentSnapshot: StoredExitSnapshot = {
    ip: normalizedIp,
    score: normalizedScore,
    summary: currentSummary,
  };

  try {
    const existing = parseStoredExitState(window.sessionStorage.getItem(storageKey));

    if (!existing) {
      const nextState: StoredExitState = { current: currentSnapshot, previous: null };
      window.sessionStorage.setItem(storageKey, JSON.stringify(nextState));
      return null;
    }

    if (existing.current.ip === normalizedIp) {
      const nextState: StoredExitState = {
        current: currentSnapshot,
        previous: existing.previous,
      };
      window.sessionStorage.setItem(storageKey, JSON.stringify(nextState));

      if (existing.previous && existing.previous.ip !== normalizedIp) {
        return {
          prevIpMasked: maskIpForSessionDiff(existing.previous.ip),
          prevScore: existing.previous.score,
          delta: normalizedScore - existing.previous.score,
          prevSummary: existing.previous.summary,
        };
      }
      return null;
    }

    const nextState: StoredExitState = {
      current: currentSnapshot,
      previous: existing.current,
    };
    window.sessionStorage.setItem(storageKey, JSON.stringify(nextState));

    return {
      prevIpMasked: maskIpForSessionDiff(existing.current.ip),
      prevScore: existing.current.score,
      delta: normalizedScore - existing.current.score,
      prevSummary: existing.current.summary,
    };
  } catch {
    return null;
  }
}
