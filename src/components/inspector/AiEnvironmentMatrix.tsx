'use client';

import {
  Activity,
  AlertTriangle,
  ChevronDown,
  Clock,
  Cpu,
  GitFork,
  Globe2,
  History,
  Network,
  Radio,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { useEffect, useState, type ComponentType } from 'react';
import { InfoTip } from '@/components/ui/InfoTip';
import { maskIpsInText } from '@/components/ui/theme-tokens';
import type { AiEnvCheckItem, AiEnvCheckKey } from '@/types/ipqc';

interface AiEnvironmentMatrixProps {
  checks: AiEnvCheckItem[] | null;
  isLoading: boolean;
  isLookup: boolean;
  maskIp?: boolean;
  defaultOpenKey?: AiEnvCheckKey | null;
}

const CHECK_STATUS_META: Record<
  AiEnvCheckItem['status'],
  { label: string; bg: string; color: string; dot: string; border: string }
> = {
  pass: {
    label: '正常',
    bg: 'var(--tone-ok-bg)',
    color: 'var(--tone-ok)',
    dot: 'var(--vivid-tier6)',
    border: 'var(--border-default)',
  },
  notice: {
    label: '提示',
    bg: 'var(--tone-tier4-bg)',
    color: 'var(--tone-tier4)',
    dot: 'var(--vivid-tier4)',
    border: 'var(--border-default)',
  },
  warn: {
    label: '留意',
    bg: 'var(--tone-warn-bg)',
    color: 'var(--tone-warn)',
    dot: 'var(--vivid-tier3)',
    border: 'color-mix(in srgb, var(--tone-warn) 34%, var(--border-default))',
  },
  fail: {
    label: '异常',
    bg: 'var(--tone-bad-bg)',
    color: 'var(--tone-bad)',
    dot: 'var(--vivid-tier1)',
    border: 'color-mix(in srgb, var(--tone-bad) 38%, var(--border-default))',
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

/** 面向非技术用户的简洁大白话短标题 */
const PLAIN_SHORT_TITLES: Record<AiEnvCheckKey, string> = {
  region: '地区支持',
  ip_reputation: 'IP 类型与信誉',
  routing_parity: '线路一致性',
  dns_leak: 'DNS 泄露',
  webrtc_leak: 'WebRTC 泄露',
  ipv6_stack: 'IPv6 双栈',
  locale_timezone: '时区与语言',
  browser_integrity: '浏览器特征',
  ip_stability: '7 日 IP 稳定',
};

const PLACEHOLDER_KEYS: AiEnvCheckKey[] = [
  'region',
  'ip_reputation',
  'routing_parity',
  'dns_leak',
  'webrtc_leak',
  'ipv6_stack',
  'locale_timezone',
  'browser_integrity',
  'ip_stability',
];

export function AiEnvironmentMatrix({
  checks,
  isLoading,
  isLookup,
  maskIp = false,
  defaultOpenKey = null,
}: AiEnvironmentMatrixProps) {
  const [openKey, setOpenKey] = useState<AiEnvCheckKey | null>(defaultOpenKey);
  const readyChecks = !isLoading && checks && checks.length > 0 ? checks : null;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOpenCheck = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: AiEnvCheckKey }>).detail;
      if (detail?.key) {
        setOpenKey(detail.key);
      }
    };
    window.addEventListener('ipqc:open-check', onOpenCheck);
    return () => window.removeEventListener('ipqc:open-check', onOpenCheck);
  }, []);

  const passCount = readyChecks ? readyChecks.filter((c) => c.status === 'pass').length : 0;
  const warnCount = readyChecks
    ? readyChecks.filter((c) => c.status === 'warn' || c.status === 'notice').length
    : 0;
  const failCount = readyChecks ? readyChecks.filter((c) => c.status === 'fail').length : 0;

  return (
    <section
      className="mt-5 rounded-2xl border p-4 sm:p-5"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
      aria-label="环境体检"
      data-replay-block=""
    >
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Activity className="h-4.5 w-4.5" style={{ color: 'var(--active-tone)' }} />
          <h2
            className="m-0 text-[16px] font-bold"
            style={{ color: 'var(--ink-primary)' }}
          >
            环境体检
          </h2>
          <InfoTip
            align="left"
            label="环境体检说明"
            content="共查 9 项：地区、IP 类型、多站点线路一致、DNS/WebRTC/IPv6 防泄露、时区语言、浏览器特征与近期 IP 稳定性。点击任意卡片可展开详情与比对依据。"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
          {isLoading ? (
            <span className="font-mono-qc" style={{ color: 'var(--ink-muted)' }}>
              检测中…
            </span>
          ) : readyChecks ? (
            <>
              {failCount > 0 ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-[2px] font-semibold"
                  style={{ background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' }}
                >
                  <AlertTriangle className="h-3 w-3" />
                  <span>{failCount} 项异常</span>
                </span>
              ) : null}
              {warnCount > 0 ? (
                <span
                  className="rounded-full px-2.5 py-[2px] font-semibold"
                  style={{ background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }}
                >
                  {warnCount} 项留意
                </span>
              ) : null}
              <span
                className="rounded-full px-2.5 py-[2px] font-semibold"
                style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
              >
                {passCount} 项正常
              </span>
              {isLookup ? (
                <span
                  className="rounded-full px-2.5 py-[2px] font-medium"
                  style={{ background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }}
                >
                  本机项未测
                </span>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {/* Airy 3x3 grid: click any tile to expand recommendation & detail */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {readyChecks
          ? readyChecks.map((item) => {
              const st = CHECK_STATUS_META[item.status];
              const Icon = CHECK_ICONS[item.key] ?? ShieldCheck;
              const shortTitle = PLAIN_SHORT_TITLES[item.key] ?? item.title;
              const currentText = maskIpsInText(item.currentValue, maskIp);
              const recommendedText = maskIpsInText(item.recommendedValue, maskIp);
              const detailText = maskIpsInText(item.detail, maskIp);
              const isOpen = openKey === item.key;

              return (
                <div
                  key={item.key}
                  id={`qc-chk-${item.key}`}
                  className="qc-jump rounded-xl border transition-colors"
                  style={{
                    borderColor: isOpen ? 'var(--border-strong)' : st.border,
                    background: 'var(--bg-paper)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setOpenKey(isOpen ? null : item.key)}
                    aria-expanded={isOpen}
                    className="flex w-full cursor-pointer flex-col gap-2.5 p-4 text-left"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                          style={{ background: st.bg, color: st.color }}
                        >
                          <Icon className="h-4 w-4" />
                        </span>
                        <span
                          className="truncate text-[14.5px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {shortTitle}
                        </span>
                      </span>

                      <span
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-[3px] text-[12px] font-semibold whitespace-nowrap"
                        style={{ background: st.bg, color: st.color }}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ background: st.dot }}
                        />
                        <span>{st.label}</span>
                      </span>
                    </div>

                    <div className="flex w-full items-center justify-between gap-2">
                      <span
                        className="min-w-0 truncate text-[13.5px]"
                        style={{
                          color:
                            item.status === 'fail'
                              ? 'var(--tone-bad)'
                              : item.status === 'warn'
                                ? 'var(--tone-warn)'
                                : 'var(--ink-secondary)',
                        }}
                        title={currentText}
                      >
                        {currentText}
                      </span>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                        style={{ color: 'var(--ink-muted)' }}
                      />
                    </div>
                  </button>

                  {isOpen ? (
                    <div
                      className="space-y-1.5 border-t px-4 py-3 text-[13px] leading-[1.6]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      <div>
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {item.recommendedLabel ?? '建议'}：
                        </span>
                        {recommendedText}
                      </div>
                      <p className="m-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {detailText}
                      </p>
                      {item.faqAnchor ? (
                        <div className="pt-0.5">
                          <a
                            href={`#${item.faqAnchor.id}`}
                            onClick={(e) => {
                              e.preventDefault();
                              const targetId = item.faqAnchor!.id;
                              if (typeof window !== 'undefined') {
                                window.dispatchEvent(
                                  new CustomEvent('ipqc:open-faq', {
                                    detail: { id: targetId },
                                  }),
                                );
                                const el = document.getElementById(targetId);
                                if (el) {
                                  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                }
                                window.history.replaceState(null, '', `#${targetId}`);
                              }
                            }}
                            className="inline-flex items-center gap-1 text-[12.5px] font-medium underline underline-offset-3 transition-opacity hover:opacity-80"
                            style={{ color: 'var(--active-tone)' }}
                          >
                            <span>{item.faqAnchor.label}</span>
                          </a>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })
          : PLACEHOLDER_KEYS.map((key) => {
              const Icon = CHECK_ICONS[key];
              return (
                <div
                  key={key}
                  className="flex flex-col gap-2 rounded-xl border p-3.5"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span
                        className="flex h-6 w-6 items-center justify-center rounded-md"
                        style={{ background: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <span
                        className="text-[13px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {PLAIN_SHORT_TITLES[key]}
                      </span>
                    </span>
                    <div className="skeleton-shimmer h-4 w-10 rounded-full" />
                  </div>
                  <div className="skeleton-shimmer h-4 w-3/4 rounded" />
                </div>
              );
            })}
      </div>
    </section>
  );
}
