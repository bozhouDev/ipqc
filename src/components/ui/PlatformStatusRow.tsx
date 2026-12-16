'use client';

import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { InfoTip } from '@/components/ui/InfoTip';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';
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
  onBackToSelf?: () => void;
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
  targetIp: _targetIp = null,
  highlightPlatform,
  onBackToSelf,
}: PlatformStatusRowProps) {
  const pathname = usePathname() || '/';
  const fromPage = resolveAnalyticsPage(pathname);
  void _targetIp;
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
      const current = !isLookupMode && hasRealIpReport ? (platforms[id]?.status ?? null) : null;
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
  }, [platforms, hasRealIpReport, isLookupMode]);

  if (isLookupMode) {
    return (
      <div className="my-4" id="ai-row">
        <div
          className="rounded-xl border px-4 py-3.5"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className="inline-flex items-center gap-1.5 text-[14px] font-semibold"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <span>AI 平台检测</span>
              <InfoTip
                align="left"
                label="AI 平台检测说明"
                content="Claude、ChatGPT、Gemini 等 AI 平台检测需要从本机直连目标接口并核验多域名分流、WebRTC、DNS 与浏览器环境，不支持通过输入第三方 IP 检测。"
              />
            </span>
            <span
              className="inline-flex items-center rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold"
              style={{
                background: 'var(--tone-neutral-bg)',
                color: 'var(--tone-neutral)',
              }}
            >
              仅支持本机实测
            </span>
          </div>

          <p
            className="m-0 mt-2 text-[12.5px] leading-[1.6]"
            style={{ color: 'var(--ink-muted)' }}
          >
            Claude、ChatGPT、Gemini 等 AI 平台检测需要从本机直连目标接口，并同步核验多域名分流、WebRTC、DNS 与浏览器环境，不支持通过输入第三方 IP 检测。
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {onBackToSelf ? (
              <button
                type="button"
                onClick={onBackToSelf}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold transition-opacity hover:opacity-90"
                style={{ background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>切回本机出口实测</span>
              </button>
            ) : null}

            {PLATFORM_CARDS.map((card) => (
              <Link
                key={card.id}
                href={card.href}
                onClick={() =>
                  trackEvent('ai_nav_click', {
                    from: fromPage,
                    to: card.id,
                    source: 'home_card',
                    is_lookup: true,
                  })
                }
                className="inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                  color: 'var(--ink-secondary)',
                }}
              >
                <span>{card.name}</span>
                <ArrowUpRight className="h-3 w-3" />
              </Link>
            ))}
          </div>
        </div>
      </div>
    );
  }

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

  return (
    <div className="my-4" id="ai-row" data-replay-block="">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-1.5 text-[14px] font-semibold"
          style={{ color: 'var(--ink-secondary)' }}
        >
          <span>AI 平台</span>
          <InfoTip
            align="left"
            label="AI 平台检测说明"
            content={
              isLookupMode
                ? `${PLATFORM_DISCLAIMER} 查询指定 IP 时仅按归属地与信誉推断，未从该地址直接连接。`
                : `${PLATFORM_DISCLAIMER} 点击下方卡片可查看该平台的详细环境体检。`
            }
          />
        </span>
      </div>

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

          const linkHref = card.href;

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
              onClick={() =>
                trackEvent('ai_nav_click', {
                  from: fromPage,
                  to: card.id,
                  source: 'home_card',
                  is_lookup: isLookupMode,
                })
              }
              className={`lift-hover group relative flex flex-col gap-1.5 rounded-xl border px-3.5 py-3 ${
                flashing[card.id] ? 'animate-card-flash' : ''
              }`}
              style={{
                borderColor: isHighlighted ? 'var(--active-tone)' : 'var(--border-default)',
                background: isHighlighted ? 'var(--active-tone-bg)' : 'var(--bg-elevated)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span
                  className="text-[15px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {card.name}
                </span>
                <span
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-[3px] text-[11.5px] font-semibold whitespace-nowrap transition-colors"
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
                className="truncate text-[13px]"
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
