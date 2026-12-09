'use client';

import {
  Activity,
  AlertTriangle,
  Clock,
  Cpu,
  GitFork,
  Globe2,
  HelpCircle,
  History,
  Network,
  Radio,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { maskIpsInText } from '@/components/ui/theme-tokens';
import type { AiEnvCheckItem, AiEnvCheckKey } from '@/types/ipqc';

interface AiEnvironmentMatrixProps {
  checks: AiEnvCheckItem[] | null;
  isLoading: boolean;
  isLookup: boolean;
  maskIp?: boolean;
}

const CHECK_STATUS_META: Record<
  AiEnvCheckItem['status'],
  { label: string; bg: string; color: string; dot: string; border: string }
> = {
  pass: {
    label: '通过',
    bg: 'var(--tone-ok-bg)',
    color: 'var(--tone-ok)',
    dot: 'var(--vivid-tier6)',
    border: 'color-mix(in srgb, var(--tone-ok) 24%, var(--border-default))',
  },
  notice: {
    label: '提示',
    bg: 'var(--tone-tier4-bg)',
    color: 'var(--tone-tier4)',
    dot: 'var(--vivid-tier4)',
    border: 'color-mix(in srgb, var(--tone-tier4) 26%, var(--border-default))',
  },
  warn: {
    label: '留意',
    bg: 'var(--tone-warn-bg)',
    color: 'var(--tone-warn)',
    dot: 'var(--vivid-tier3)',
    border: 'color-mix(in srgb, var(--tone-warn) 30%, var(--border-default))',
  },
  fail: {
    label: '高危',
    bg: 'var(--tone-bad-bg)',
    color: 'var(--tone-bad)',
    dot: 'var(--vivid-tier1)',
    border: 'color-mix(in srgb, var(--tone-bad) 36%, var(--border-default))',
  },
  unknown: {
    label: '未测',
    bg: 'var(--tone-neutral-bg)',
    color: 'var(--tone-neutral)',
    dot: 'var(--vivid-tier0)',
    border: 'var(--border-default)',
  },
};

const CHECK_ICONS: Record<AiEnvCheckKey, ComponentType<{ className?: string }>> = {
  region: Globe2,
  ip_reputation: ShieldCheck,
  routing_parity: GitFork,
  dns_leak: Network,
  webrtc_leak: Radio,
  ipv6_stack: Wifi,
  locale_timezone: Clock,
  browser_integrity: Cpu,
  ip_stability: History,
};

const PLACEHOLDER_TITLES: Array<{ key: AiEnvCheckKey; title: string }> = [
  { key: 'region', title: '地区合规性' },
  { key: 'ip_reputation', title: '出口 IP 信誉与类型' },
  { key: 'routing_parity', title: '多域名与终端出口一致性' },
  { key: 'dns_leak', title: 'DNS 解析位置' },
  { key: 'webrtc_leak', title: 'WebRTC 公网地址' },
  { key: 'ipv6_stack', title: 'IPv6 双栈暴露' },
  { key: 'locale_timezone', title: '时区与语言对齐' },
  { key: 'browser_integrity', title: '浏览器环境一致性' },
  { key: 'ip_stability', title: '7 日出口 IP 稳定性' },
];

export function AiEnvironmentMatrix({
  checks,
  isLoading,
  isLookup,
  maskIp = false,
}: AiEnvironmentMatrixProps) {
  const readyChecks = !isLoading && checks && checks.length > 0 ? checks : null;

  const passCount = readyChecks ? readyChecks.filter((c) => c.status === 'pass').length : 0;
  const warnCount = readyChecks
    ? readyChecks.filter((c) => c.status === 'warn' || c.status === 'notice').length
    : 0;
  const failCount = readyChecks ? readyChecks.filter((c) => c.status === 'fail').length : 0;

  return (
    <section
      className="mt-4 rounded-xl border p-4"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
      aria-label="整体环境核查：当前 vs 建议"
    >
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
          <h2
            className="m-0 text-[13.5px] font-bold"
            style={{ color: 'var(--ink-primary)' }}
          >
            整体环境核查 · 当前 vs 建议
          </h2>
          <span
            className="font-mono-qc rounded-md px-1.5 py-[1px] text-[10.5px]"
            style={{ background: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
          >
            {readyChecks ? `${readyChecks.length} 维` : '9 维'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {isLoading ? (
            <span className="font-mono-qc" style={{ color: 'var(--ink-muted)' }}>
              全维通道核验中…
            </span>
          ) : readyChecks ? (
            <>
              {failCount > 0 ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-[2px] font-semibold"
                  style={{ background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' }}
                >
                  <AlertTriangle className="h-3 w-3" />
                  <span>{failCount} 项高危</span>
                </span>
              ) : null}
              {warnCount > 0 ? (
                <span
                  className="rounded-full px-2 py-[2px] font-semibold"
                  style={{ background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }}
                >
                  {warnCount} 项留意/提示
                </span>
              ) : null}
              <span
                className="rounded-full px-2 py-[2px] font-semibold"
                style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
              >
                {passCount} 项通过
              </span>
              {isLookup ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-[2px] font-medium"
                  style={{ background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }}
                >
                  <HelpCircle className="h-3 w-3" />
                  <span>本机项未测</span>
                </span>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {/* 2-col responsive grid on md+, 1-col mobile */}
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
        {readyChecks
          ? readyChecks.map((item) => {
              const st = CHECK_STATUS_META[item.status];
              const Icon = CHECK_ICONS[item.key] ?? ShieldCheck;
              const currentText = maskIpsInText(item.currentValue, maskIp);
              const recommendedText = maskIpsInText(item.recommendedValue, maskIp);
              const detailText = maskIpsInText(item.detail, maskIp);

              return (
                <article
                  key={item.key}
                  className="flex flex-col justify-between gap-2 rounded-lg border p-3 transition-colors"
                  style={{
                    borderColor: st.border,
                    background: 'var(--bg-paper)',
                  }}
                >
                  {/* Card Header: Icon + Title + Status Pill */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                        style={{ background: st.bg, color: st.color }}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <h3
                        className="m-0 truncate text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {item.title}
                      </h3>
                    </div>

                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-[2px] text-[10.5px] font-semibold whitespace-nowrap"
                      style={{ background: st.bg, color: st.color }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ background: st.dot }}
                      />
                      <span>{st.label}</span>
                    </span>
                  </div>

                  {/* Side-by-side Current vs Recommended */}
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <div
                      className="rounded-md border px-2.5 py-1.5"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <div
                        className="text-[10px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        当前
                      </div>
                      <div
                        className="mt-0.5 text-[11.5px] leading-[1.42] font-semibold break-words"
                        style={{
                          color:
                            item.status === 'fail'
                              ? 'var(--tone-bad)'
                              : item.status === 'warn'
                                ? 'var(--tone-warn)'
                                : item.status === 'unknown'
                                  ? 'var(--ink-muted)'
                                  : 'var(--ink-primary)',
                        }}
                      >
                        {currentText}
                      </div>
                    </div>

                    <div
                      className="rounded-md border px-2.5 py-1.5"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <div
                        className="text-[10px] font-medium"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        建议
                      </div>
                      <div
                        className="mt-0.5 text-[11.5px] leading-[1.42] font-medium break-words"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {recommendedText}
                      </div>
                    </div>
                  </div>

                  {/* Crisp 1-line Diagnostic Detail */}
                  <p
                    className="m-0 text-[11.5px] leading-[1.5]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {detailText}
                  </p>
                </article>
              );
            })
          : PLACEHOLDER_TITLES.map((ph) => {
              const Icon = CHECK_ICONS[ph.key];
              return (
                <div
                  key={ph.key}
                  className="flex flex-col gap-2 rounded-lg border p-3"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="flex h-6 w-6 items-center justify-center rounded-md"
                        style={{
                          background: 'var(--bg-subtle)',
                          color: 'var(--ink-muted)',
                        }}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <span
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {ph.title}
                      </span>
                    </div>
                    <span className="skeleton-shimmer h-4 w-10 rounded-full" />
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="skeleton-shimmer h-10 rounded-md" />
                    <div className="skeleton-shimmer h-10 rounded-md" />
                  </div>
                  <div className="skeleton-shimmer h-3.5 w-4/5 rounded" />
                </div>
              );
            })}
      </div>
    </section>
  );
}
