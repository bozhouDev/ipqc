'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  countryCodeToZhName,
  formatEndpointLatency,
  getPlatformDisplayLabel,
  getPlatformVisualStyle,
} from '@/components/ui/theme-tokens';
import {
  PLATFORM_DISCLAIMER,
  PLATFORM_STATUS_LABELS,
  type PlatformId,
  type PlatformVerdict,
} from '@/types/ipqc';

interface PlatformStatusRowProps {
  platforms: Record<PlatformId, PlatformVerdict | null>;
  isLoading: boolean;
  /** 仅在真实公网 IP 报告已就绪后才展示平台结论，双保险杜绝「先绿后橙」翻脸闪烁 */
  hasRealIpReport?: boolean;
  isLookupMode?: boolean;
  targetIp?: string | null;
  highlightPlatform?: PlatformId;
}

const PLATFORM_CARDS: Array<{
  id: PlatformId;
  name: 'Claude' | 'ChatGPT' | 'Gemini';
  href: string;
  loadingText: string;
}> = [
  {
    id: 'claude',
    name: 'Claude',
    href: '/claude',
    loadingText: '正在探测地区与接口响应…',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    href: '/chatgpt',
    loadingText: '正在探测合规与出口信号…',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    href: '/gemini',
    loadingText: '正在核对 App / API 地区名单…',
  },
];

function humanizeApiDetail(verdict: PlatformVerdict): string | null {
  if (verdict.apiDetail) {
    // Strip raw redundant HTTP codes like "HTTP 401" if already human-readable, or translate common patterns
    const d = verdict.apiDetail.trim();
    if (/^HTTP\s*401/i.test(d)) return '接口已达认证层';
    if (/^HTTP\s*400/i.test(d)) return '接口可达（待核对地区）';
    if (/^HTTP\s*403/i.test(d)) return '接口返回受限';
    if (/^HTTP\s*200/i.test(d)) return '地区检查已响应';
    return d;
  }
  if (verdict.apiHttpStatus === 401) return '接口已达认证层';
  if (verdict.apiHttpStatus === 400) return '接口可达';
  if (verdict.apiHttpStatus === 403) return '接口返回受限';
  if (verdict.apiHttpStatus === 200) return '合规接口已响应';
  return null;
}

function buildCompactMeta(
  verdict: PlatformVerdict,
  isLookupMode: boolean,
  sharedDcNote: boolean,
): string {
  const countryLabel = verdict.seenCountry
    ? countryCodeToZhName(verdict.seenCountry)
    : null;

  if (isLookupMode) {
    if (verdict.status === 'unsupported') {
      return countryLabel ? `${countryLabel} · 不在支持名单` : '不在支持地区名单';
    }
    if (verdict.status === 'unavailable') {
      return '缺少归属地信号，无法推断';
    }
    return countryLabel
      ? `${countryLabel} · 按归属地推断（未实连）`
      : '按归属地推断（未从此地址连接）';
  }

  const parts: string[] = [];
  if (countryLabel) parts.push(`出口 ${countryLabel}`);

  const webEp = verdict.endpoints?.find((e) => e.role === '网页端');
  const apiEp = verdict.endpoints?.find((e) => e.role === 'API 接口');
  const hasWebLatency = Boolean(
    webEp && webEp.reachable && webEp.latencyMs !== null && webEp.latencyMs >= 0,
  );
  const hasApiLatency = Boolean(
    apiEp && apiEp.reachable && apiEp.latencyMs !== null && apiEp.latencyMs >= 0,
  );

  if (verdict.diagnostics?.routingConsistent === false) {
    parts.push('多域名分流');
  } else if (verdict.usesDifferentEgress) {
    parts.push('独立出口');
  }

  if (hasWebLatency && webEp) {
    parts.push(`网页 ${formatEndpointLatency(webEp.latencyMs, true)}`);
  }
  if (hasApiLatency && apiEp) {
    parts.push(`API ${formatEndpointLatency(apiEp.latencyMs, true)}`);
  }

  if (!hasWebLatency && !hasApiLatency) {
    const apiMsg = humanizeApiDetail(verdict);
    if (apiMsg) {
      parts.push(apiMsg);
    } else if (!sharedDcNote && verdict.reasons[0]) {
      parts.push(verdict.reasons[0]);
    }
  } else if (verdict.diagnostics?.latencyGapNote && apiEp && apiEp.status === 'slow') {
    parts.push('API 偏慢');
  }

  return parts.join(' · ') || verdict.evidence;
}

export function PlatformStatusRow({
  platforms,
  isLoading,
  hasRealIpReport = true,
  isLookupMode = false,
  targetIp = null,
  highlightPlatform,
}: PlatformStatusRowProps) {
  const prevStatusRef = useRef<Record<PlatformId, string | null>>({
    claude: null,
    chatgpt: null,
    gemini: null,
  });
  const [flashing, setFlashing] = useState<Record<PlatformId, boolean>>({
    claude: false,
    chatgpt: false,
    gemini: false,
  });

  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    (['claude', 'chatgpt', 'gemini'] as PlatformId[]).forEach((id) => {
      const current = hasRealIpReport ? (platforms[id]?.status ?? null) : null;
      const prev = prevStatusRef.current[id];
      if (current && current !== prev) {
        setFlashing((f) => ({ ...f, [id]: true }));
        timers.push(
          setTimeout(() => {
            setFlashing((f) => ({ ...f, [id]: false }));
          }, 560),
        );
      }
      prevStatusRef.current[id] = current;
    });
    return () => timers.forEach(clearTimeout);
  }, [platforms, hasRealIpReport]);

  // Detect if all 3 platforms are risky solely because of datacenter IP (deduplicate repeated reason)
  const verdicts = hasRealIpReport
    ? (['claude', 'chatgpt', 'gemini'] as PlatformId[])
        .map((id) => platforms[id])
        .filter((v): v is PlatformVerdict => v !== null)
    : [];
  const allDatacenterOnly =
    verdicts.length === 3 &&
    verdicts.every(
      (v) =>
        v.status === 'risky' &&
        (v.riskTone === 'datacenter-only' ||
          (!v.riskTone && v.reasons.some((r) => /机房|数据中心|云/.test(r)))),
    );
  const allLivePassed =
    verdicts.length === 3 &&
    verdicts.every((v) => v.evidenceBasis === 'live-api' && v.apiProbeStatus === 'pass');

  return (
    <div className="my-3.5" id="ai-row">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span
          className="text-[12px] font-semibold"
          style={{ color: 'var(--ink-secondary)' }}
        >
          AI 平台 · 网络层面
          {isLookupMode ? (
            <span className="font-normal" style={{ color: 'var(--ink-muted)' }}>
              {' '}
              · 按归属地与 IP 推断（未从此地址实连）
            </span>
          ) : (
            <span
              data-export-hide="true"
              className="font-normal"
              style={{ color: 'var(--ink-muted)' }}
            >
              {' '}
              · 点开看多域名排障矩阵
            </span>
          )}
        </span>
        <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {PLATFORM_DISCLAIMER}
        </span>
      </div>

      {allDatacenterOnly ? (
        <div
          className="mb-2 flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px] leading-[1.5]"
          style={{
            borderColor: 'color-mix(in srgb, var(--vivid-tier4) 24%, var(--border-default))',
            background: 'var(--tone-tier4-bg)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span
            className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: 'var(--vivid-tier4)' }}
          />
          <span>
            {!isLookupMode && allLivePassed
              ? '三家接口均已实测连通；当前为数据中心机房出口（未命中黑名单），常规请求可正常到达，但较住宅宽带更易触发人机验证。'
              : '当前地址属于数据中心机房段（未命中黑名单），三家平台地区均放行，但机房段较住宅宽带更易触发人机验证。'}
          </span>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {PLATFORM_CARDS.map((card) => {
          const verdict = hasRealIpReport ? platforms[card.id] : null;
          const visual = getPlatformVisualStyle(verdict);
          const isHighlighted = highlightPlatform === card.id;
          const isPending = !verdict && isLoading;

          const pillStyles = {
            background: visual.bg,
            color: visual.color,
          };

          const statusLabel = verdict
            ? getPlatformDisplayLabel(verdict)
            : isPending
              ? '核验中'
              : PLATFORM_STATUS_LABELS.unavailable;

          const linkHref =
            isLookupMode && targetIp
              ? `${card.href}?ip=${encodeURIComponent(targetIp)}`
              : card.href;

          const pendingMeta = !hasRealIpReport ? '等待公网出口识别…' : card.loadingText;
          const compactMeta = verdict
            ? buildCompactMeta(verdict, isLookupMode, allDatacenterOnly)
            : isPending
              ? pendingMeta
              : '暂无信号';

          return (
            <Link
              key={card.id}
              href={linkHref}
              className={`lift-hover group relative flex flex-col gap-1 rounded-xl border px-3 py-2.5 ${
                flashing[card.id] ? 'animate-card-flash' : ''
              }`}
              style={{
                borderColor: isHighlighted ? 'var(--active-tone)' : 'var(--border-default)',
                background: isHighlighted ? 'var(--active-tone-bg)' : 'var(--bg-elevated)',
              }}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span
                  className="text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {card.name}
                </span>
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-2 py-[2px] text-[11px] font-semibold whitespace-nowrap transition-colors"
                  style={pillStyles}
                >
                  <span
                    className={`h-[6px] w-[6px] rounded-full ${
                      isPending ? 'animate-breathe' : ''
                    }`}
                    style={{
                      background:
                        verdict?.status === 'unavailable' ? 'transparent' : 'currentColor',
                      border:
                        verdict?.status === 'unavailable'
                          ? '1.5px solid currentColor'
                          : 'none',
                    }}
                  />
                  <span>{statusLabel}</span>
                </span>
              </div>

              <div
                className="truncate text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
                title={verdict ? verdict.evidence : card.loadingText}
              >
                {compactMeta}
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
