'use client';

import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  History,
  Lock,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  maskIpsInText,
} from '@/components/ui/theme-tokens';
import {
  clearPlatformHistory,
  readPlatformStability,
} from '@/lib/probes/platform-history';
import type {
  AiPlatformKey,
  BrowserAuthenticitySignals,
  PlatformStabilitySummary,
} from '@/types/ipqc';

interface PlatformStabilityCardProps {
  platform: AiPlatformKey;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | 'Codex';
  stability: PlatformStabilitySummary | null;
  browserSignals: BrowserAuthenticitySignals | null;
  isDatacenter?: boolean;
  isLookup: boolean;
  maskIp: boolean;
  onHistoryCleared?: () => void;
}

function formatRecordTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatGeoPermission(
  perm: BrowserAuthenticitySignals['geolocationPermission'],
): { text: string; warn: boolean } {
  switch (perm) {
    case 'granted':
      return { text: '已允许 (granted)', warn: true };
    case 'denied':
      return { text: '已拒绝 (denied)', warn: false };
    case 'prompt':
      return { text: '询问/未授予 (prompt)', warn: false };
    default:
      return { text: '浏览器未公开', warn: false };
  }
}

export function PlatformStabilityCard({
  platform,
  platformName,
  stability,
  browserSignals,
  isDatacenter = false,
  isLookup,
  maskIp,
  onHistoryCleared,
}: PlatformStabilityCardProps) {
  const { showToast } = useUi();
  const [fallbackStability, setFallbackStability] =
    useState<PlatformStabilitySummary | null>(null);
  const [clearedLocally, setClearedLocally] = useState(false);

  // Hydration-safe localStorage fallback read on client only
  useEffect(() => {
    if (isLookup) {
      setFallbackStability(null);
      return;
    }
    if (stability && !clearedLocally) {
      setFallbackStability(stability);
      return;
    }
    const read = readPlatformStability(platform, isDatacenter);
    setFallbackStability(read);
  }, [platform, isDatacenter, isLookup, stability, clearedLocally]);

  // Reset cleared flag if a fresh non-empty stability arrives later from a rescan
  useEffect(() => {
    if (stability && stability.records.length > 0) {
      setClearedLocally(false);
    }
  }, [stability]);

  const effectiveStability = clearedLocally
    ? {
        platform,
        records: [],
        uniqueIps7d: 0,
        uniqueCountries7d: 0,
        hoppingRisk: 'none' as const,
        summary: '已清空本机该平台记录，后续检测将在浏览器本地重新累计。',
      }
    : (stability ?? fallbackStability);

  const handleClear = () => {
    clearPlatformHistory(platform);
    setClearedLocally(true);
    setFallbackStability({
      platform,
      records: [],
      uniqueIps7d: 0,
      uniqueCountries7d: 0,
      hoppingRisk: 'none',
      summary: '已清空本机该平台记录，后续检测将在浏览器本地重新累计。',
    });
    onHistoryCleared?.();
    showToast(`已清空本机 ${platformName} 出口历史记录`, 'info');
  };

  const hoppingBadge =
    effectiveStability?.hoppingRisk === 'high'
      ? {
          label: '高频跳变',
          bg: 'var(--tone-bad-bg)',
          color: 'var(--tone-bad)',
        }
      : effectiveStability?.hoppingRisk === 'moderate'
        ? {
            label: '存在变动',
            bg: 'var(--tone-warn-bg)',
            color: 'var(--tone-warn)',
          }
        : effectiveStability && effectiveStability.records.length > 0
          ? {
              label: '出口稳定',
              bg: 'var(--tone-ok-bg)',
              color: 'var(--tone-ok)',
            }
          : {
              label: '暂无记录',
              bg: 'var(--tone-neutral-bg)',
              color: 'var(--tone-neutral)',
            };

  const hasBrowserAnomaly = Boolean(
    browserSignals &&
      (browserSignals.webdriver ||
        browserSignals.headlessHints.length > 0 ||
        browserSignals.platformConsistency === 'mismatch' ||
        browserSignals.geolocationPermission === 'granted'),
  );

  const geoPerm = browserSignals
    ? formatGeoPermission(browserSignals.geolocationPermission)
    : null;

  return (
    <div
      className="flex h-full flex-col gap-4 rounded-xl border p-4"
      data-replay-block=""
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
    >
      {/* ==================== Part 1: 出口 IP 稳定性历史 ==================== */}
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[13px] font-bold">
            <History className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
            <span style={{ color: 'var(--ink-primary)' }}>出口 IP 稳定性历史</span>
          </div>

          <div className="flex items-center gap-1.5">
            {!isLookup ? (
              <span
                className="rounded-full px-2 py-[1.5px] text-[10.5px] font-semibold"
                style={{ background: hoppingBadge.bg, color: hoppingBadge.color }}
              >
                {hoppingBadge.label}
              </span>
            ) : null}
            {!isLookup && effectiveStability && effectiveStability.records.length > 0 ? (
              <button
                type="button"
                data-export-hide="true"
                onClick={handleClear}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-[2px] text-[10.5px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                  color: 'var(--ink-muted)',
                }}
              >
                <Trash2 className="h-3 w-3" />
                <span>清空本机记录</span>
              </button>
            ) : null}
          </div>
        </div>

        {isLookup ? (
          <div
            className="rounded-lg border px-3 py-2.5 text-[12px] leading-[1.55]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            指定 IP 查询模式不统计本机 7 日出口切换记录；点击顶部「回到我的 IP」可自动累计并核查长期出口稳定性。
          </div>
        ) : (
          <>
            <p
              className="m-0 text-[12px] leading-[1.55]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {effectiveStability?.summary
                ? maskIpsInText(effectiveStability.summary, maskIp)
                : '近 7 天暂无本地出口记录，检测完成后将在浏览器本地自动累计稳定性参考。'}
            </p>

            {effectiveStability && effectiveStability.records.length > 0 ? (
              <div
                className="divide-y overflow-hidden rounded-lg border"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                }}
              >
                {effectiveStability.records.slice(0, 5).map((rec) => (
                  <div
                    key={`${rec.ip}-${rec.firstSeenAt}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11.5px]"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0">
                        {countryCodeToFlag(rec.countryCode)}
                      </span>
                      <span
                        className="font-mono-qc truncate font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                        title={formatDisplayIp(rec.ip, maskIp)}
                      >
                        {formatDisplayIp(rec.ip, maskIp)}
                      </span>
                      {rec.countryCode ? (
                        <span
                          className="hidden shrink-0 text-[10.5px] sm:inline"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {countryCodeToZhName(rec.countryCode)}
                        </span>
                      ) : null}
                    </div>

                    <div className="font-mono-qc tabular-nums-qc flex shrink-0 items-center gap-2 text-[10.5px]">
                      <span
                        className="rounded px-1.5 py-[1px] font-semibold"
                        style={{
                          background: 'var(--bg-subtle)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        ×{rec.hits}
                      </span>
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {formatRecordTime(rec.lastSeenAt)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            <div
              className="flex items-center gap-1.5 text-[11px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <Lock className="h-3 w-3 shrink-0" />
              <span>仅存于当前浏览器 localStorage，不上传服务器</span>
            </div>
          </>
        )}
      </div>

      {/* Divider */}
      <div className="border-t" style={{ borderColor: 'var(--border-default)' }} />

      {/* ==================== Part 2: 浏览器环境与指纹摘要 ==================== */}
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[13px] font-bold">
            <Cpu className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
            <span style={{ color: 'var(--ink-primary)' }}>浏览器环境与指纹摘要</span>
          </div>

          {!isLookup && browserSignals ? (
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-[1.5px] text-[10.5px] font-semibold"
              style={
                hasBrowserAnomaly
                  ? { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }
                  : { background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }
              }
            >
              {hasBrowserAnomaly ? (
                <>
                  <AlertTriangle className="h-3 w-3" />
                  <span>存在提示项</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3 w-3" />
                  <span>环境自洽</span>
                </>
              )}
            </span>
          ) : null}
        </div>

        {isLookup ? (
          <div
            className="rounded-lg border px-3 py-2.5 text-[12px] leading-[1.55]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            指定 IP 查询模式下不读取当前浏览器软硬件与指纹摘要。
          </div>
        ) : !browserSignals ? (
          <div
            className="rounded-lg border p-3"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
            }}
          >
            <div className="space-y-2">
              <div className="skeleton-shimmer h-3.5 w-3/4 rounded" />
              <div className="skeleton-shimmer h-3.5 w-2/3 rounded" />
              <div className="skeleton-shimmer h-3.5 w-4/5 rounded" />
            </div>
          </div>
        ) : (
          <div
            className="rounded-lg border px-3 py-2"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
            }}
          >
            <dl className="m-0 divide-y text-[11.5px]" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="flex items-baseline justify-between gap-2 py-1.5">
                <dt className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                  系统 / 浏览器
                </dt>
                <dd
                  className="m-0 truncate text-right font-medium"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {browserSignals.osLabel} · {browserSignals.browserLabel}
                </dd>
              </div>

              <div className="flex items-baseline justify-between gap-2 py-1.5">
                <dt className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                  Cookie / 逻辑核心
                </dt>
                <dd
                  className="font-mono-qc m-0 text-right font-medium"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {browserSignals.cookieEnabled ? 'Cookie 开' : 'Cookie 关'}
                  {browserSignals.hardwareConcurrency
                    ? ` · ${browserSignals.hardwareConcurrency} 核`
                    : ''}
                  {browserSignals.deviceMemory ? ` · ${browserSignals.deviceMemory}GB` : ''}
                </dd>
              </div>

              <div className="flex items-baseline justify-between gap-2 py-1.5">
                <dt className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                  定位权限
                </dt>
                <dd
                  className="m-0 text-right font-medium"
                  style={{
                    color: geoPerm?.warn ? 'var(--tone-warn)' : 'var(--ink-primary)',
                  }}
                >
                  {geoPerm?.text}
                </dd>
              </div>

              <div className="flex items-baseline justify-between gap-2 py-1.5">
                <dt className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                  WebGL 渲染器
                </dt>
                <dd
                  className="font-mono-qc m-0 max-w-[68%] truncate text-right text-[11px]"
                  style={{ color: 'var(--ink-secondary)' }}
                  title={browserSignals.webglRenderer ?? '未公开或已禁用'}
                >
                  {browserSignals.webglRenderer ?? '未公开'}
                </dd>
              </div>

              <div className="flex items-baseline justify-between gap-2 py-1.5">
                <dt className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                  Canvas / WebGL Hash
                </dt>
                <dd
                  className="font-mono-qc m-0 text-right text-[11px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {browserSignals.canvasHash ?? '—'} / {browserSignals.webglHash ?? '—'}
                </dd>
              </div>

              <div className="flex items-baseline justify-between gap-2 py-1.5">
                <dt className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                  Canvas / Audio 一致性
                </dt>
                <dd
                  className="m-0 text-right text-[11px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {browserSignals.canvasConsistent === null &&
                  browserSignals.audioConsistent === null
                    ? '—'
                    : [
                        `Canvas ${
                          browserSignals.canvasConsistent === true
                            ? '一致'
                            : browserSignals.canvasConsistent === false
                              ? '防指纹波动(不扣分)'
                              : '—'
                        }`,
                        `Audio ${
                          browserSignals.audioConsistent === true
                            ? '一致'
                            : browserSignals.audioConsistent === false
                              ? '防指纹波动(不扣分)'
                              : '—'
                        }`,
                      ].join(' · ')}
                </dd>
              </div>

              <div className="flex items-baseline justify-between gap-2 py-1.5">
                <dt className="shrink-0" style={{ color: 'var(--ink-muted)' }}>
                  WebGPU 适配器
                </dt>
                <dd
                  className="font-mono-qc m-0 max-w-[68%] truncate text-right text-[11px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {!browserSignals.webgpuInfo
                    ? '—'
                    : !browserSignals.webgpuInfo.supported
                      ? '不可用 / 未启用'
                      : browserSignals.webgpuInfo.isFallbackAdapter
                        ? '软件回退适配器'
                        : [
                            browserSignals.webgpuInfo.vendor,
                            browserSignals.webgpuInfo.architecture,
                          ]
                            .filter(Boolean)
                            .join(' · ') || '硬件适配器可用'}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}
