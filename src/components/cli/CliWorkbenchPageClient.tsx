'use client';

import { Check, CheckCircle2, ClipboardCopy, RefreshCw, Smartphone, Terminal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import { countryCodeToFlag, isPrivateOrLoopbackIp } from '@/components/ui/theme-tokens';
import { trackEvent } from '@/lib/analytics/client';
import { resolveFastPublicIpv4 } from '@/lib/probes/egress';
import { parseCloudflareTrace } from '@/lib/probes/utils';
import type { IpReport, MobileSyncReport, WhoamiResponse } from '@/types/ipqc';

interface CliWorkbenchPageClientProps {
  mobileToken?: string | null;
}

export function CliWorkbenchPageClient({ mobileToken = null }: CliWorkbenchPageClientProps) {
  const { showToast } = useUi();
  const [browserIp, setBrowserIp] = useState<string | null>(null);
  const [browserGeo, setBrowserGeo] = useState<string | null>(null);
  const [browserScore, setBrowserScore] = useState<number | null>(null);
  const [browserGradeLabel, setBrowserGradeLabel] = useState<string | null>(null);
  const [copiedQuick, setCopiedQuick] = useState(false);
  const [siteOrigin, setSiteOrigin] = useState('https://ipqc.cc');
  const [mobileState, setMobileState] = useState<{
    status: 'idle' | 'syncing' | 'done' | 'error';
    report: MobileSyncReport | null;
    error: string | null;
  }>({ status: mobileToken ? 'syncing' : 'idle', report: null, error: null });

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setSiteOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    // 手机同步模式只跑精简手机同步流，不重复发起桌面全量出口探测与额外会话创建
    if (mobileToken) return;
    let active = true;
    const controller = new AbortController();

    async function loadBrowserEgress() {
      try {
        const whoamiPromise = fetch('/api/whoami', {
          cache: 'no-store',
          signal: controller.signal,
        })
          .then((r) => (r.ok ? (r.json() as Promise<WhoamiResponse>) : null))
          .catch(() => null);

        const fastPublicPromise = resolveFastPublicIpv4({
          signal: controller.signal,
          timeoutMs: 4000,
        }).catch(() => null);

        let resolvedIp: string | null = null;
        const who = await whoamiPromise;
        if (who?.ip && !who.isPrivate && !isPrivateOrLoopbackIp(who.ip)) {
          resolvedIp = who.ip;
          controller.abort();
        } else {
          const fast = await fastPublicPromise;
          if (fast?.ip && !isPrivateOrLoopbackIp(fast.ip)) {
            resolvedIp = fast.ip;
          }
        }

        if (resolvedIp && active) {
          setBrowserIp(resolvedIp);
          const lookupRes = await fetch(
            `/api/ip/${encodeURIComponent(resolvedIp)}?offline=1`,
            { cache: 'no-store' },
          ).catch(() => null);
          if (lookupRes?.ok && active) {
            const rep = (await lookupRes.json()) as IpReport;
            if (!rep.isPrivate && !isPrivateOrLoopbackIp(rep.ip)) {
              const loc = [
                countryCodeToFlag(rep.geo.primary.countryCode),
                rep.geo.primary.countryName || rep.geo.primary.countryCode,
                rep.geo.primary.city,
              ]
                .filter(Boolean)
                .join(' ');
              setBrowserGeo(loc || null);
              setBrowserScore(rep.score.value);
              setBrowserGradeLabel(rep.score.label);
            }
          }
        }
      } catch {
        // 静默兜底，仍允许生成对比命令
      }
    }

    void loadBrowserEgress();
    return () => {
      active = false;
      controller.abort();
    };
  }, [mobileToken]);

  const mobileRetryAbortRef = useRef<AbortController | null>(null);
  const mobileViewTrackedRef = useRef(false);

  useEffect(() => {
    if (!mobileToken || mobileViewTrackedRef.current) return;
    mobileViewTrackedRef.current = true;
    trackEvent('mobile_sync_view', {
      page: 'cli',
      lang: 'zh',
    });
  }, [mobileToken]);

  const runMobileSync = useCallback(async (token: string, externalSignal?: AbortSignal) => {
    mobileRetryAbortRef.current?.abort();
    const controller = new AbortController();
    mobileRetryAbortRef.current = controller;
    if (externalSignal) {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const signal = controller.signal;

    setMobileState({ status: 'syncing', report: null, error: null });
    try {
      // 1. 先查本站 /api/whoami；仅当回传私网/回环时才兜底查外部公网 IPv4
      const whoRes = await fetch('/api/whoami', { cache: 'no-store', signal })
        .then((r) => (r.ok ? (r.json() as Promise<WhoamiResponse>) : null))
        .catch(() => null);

      let mobileIp =
        whoRes?.ip && !whoRes.isPrivate && !isPrivateOrLoopbackIp(whoRes.ip) ? whoRes.ip : null;
      if (!mobileIp && !signal.aborted) {
        const fastRes = await resolveFastPublicIpv4({ signal, timeoutMs: 3500 }).catch(() => null);
        if (fastRes?.ip && !isPrivateOrLoopbackIp(fastRes.ip)) {
          mobileIp = fastRes.ip;
        }
      }

      // 2. 可选探测 claude.ai/cdn-cgi/trace（独立 3.5 秒超时，绝不拖死整条同步流程）
      const traceController = new AbortController();
      signal.addEventListener('abort', () => traceController.abort(), { once: true });
      const traceTimer = window.setTimeout(() => traceController.abort(), 3500);
      let claudeTraceText: string | null = null;
      try {
        const tr = await fetch('https://claude.ai/cdn-cgi/trace', {
          cache: 'no-store',
          signal: traceController.signal,
        });
        if (tr.ok) claudeTraceText = await tr.text();
      } catch {
        claudeTraceText = null;
      } finally {
        window.clearTimeout(traceTimer);
      }

      if (signal.aborted) return;
      const traceParsed = claudeTraceText ? parseCloudflareTrace(claudeTraceText) : null;
      const claudeIp =
        traceParsed?.ip && !isPrivateOrLoopbackIp(traceParsed.ip) ? traceParsed.ip : null;

      const postRes = await fetch(`/api/cli-session/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        cache: 'no-store',
        signal,
        body: JSON.stringify({
          channel: 'mobile',
          mobileIp,
          claudeIp,
          claudeCountry: traceParsed?.loc ?? null,
          claudeColo: traceParsed?.colo ?? null,
        }),
      });

      const payload = (await postRes.json().catch(() => null)) as {
        ok?: boolean;
        mobileSync?: MobileSyncReport;
        error?: string;
      } | null;

      if (!postRes.ok || !payload?.mobileSync) {
        setMobileState({
          status: 'error',
          report: null,
          error: payload?.error ?? '同步失败，令牌可能已过期，请回电脑端刷新二维码重试。',
        });
        return;
      }

      setMobileState({ status: 'done', report: payload.mobileSync, error: null });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setMobileState({
        status: 'error',
        report: null,
        error: '网络请求中断，请确认手机网络正常后重试。',
      });
    }
  }, []);

  useEffect(() => {
    if (!mobileToken) return;
    const controller = new AbortController();
    void runMobileSync(mobileToken, controller.signal);
    return () => controller.abort();
  }, [mobileToken, runMobileSync]);

  const quickCurlCmd = `curl ${siteOrigin}`;

  const copyQuick = async () => {
    try {
      await navigator.clipboard.writeText(quickCurlCmd);
      setCopiedQuick(true);
      showToast('已复制纯文本终端查询命令');
      setTimeout(() => setCopiedQuick(false), 1800);
    } catch {
      showToast('请手动复制命令', 'info');
    }
  };

  return (
    <div className="space-y-5" data-nosnippet data-replay-block="">
      {mobileToken ? (
        <section className="cert-card-surface" aria-label="手机出口同步">
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3 text-[12px]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
            }}
          >
            <div className="flex items-center gap-2 font-semibold">
              <Smartphone className="h-4 w-4" style={{ color: 'var(--tone-ok)' }} />
              <span>手机出口同步 · 会话 {mobileToken}</span>
            </div>
            <button
              type="button"
              onClick={() => void runMobileSync(mobileToken)}
              disabled={mobileState.status === 'syncing'}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-[11.5px] font-medium"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-paper)',
                color: 'var(--ink-secondary)',
              }}
            >
              <RefreshCw className={`h-3 w-3 ${mobileState.status === 'syncing' ? 'animate-spin' : ''}`} />
              <span>重新同步</span>
            </button>
          </div>
          <div className="p-5 sm:p-6">
            {mobileState.status === 'syncing' ? (
              <p className="m-0 text-[13.5px]" style={{ color: 'var(--ink-secondary)' }}>
                正在读取手机当前公网出口与 claude.ai 出口，并同步回电脑端体检台…
              </p>
            ) : mobileState.status === 'done' && mobileState.report ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-[14.5px] font-bold" style={{ color: 'var(--tone-ok)' }}>
                  <CheckCircle2 className="h-4.5 w-4.5" />
                  <span>已同步回电脑端体检台</span>
                </div>
                <div
                  className="grid grid-cols-1 gap-2 rounded-xl border p-3.5 text-[12.5px] sm:grid-cols-2"
                  style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
                >
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      手机访问本站出口
                    </div>
                    <div className="font-mono-qc mt-0.5 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {mobileState.report.mobileIp ?? '未识别'}
                    </div>
                    <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      {[
                        countryCodeToFlag(mobileState.report.mobileCountryCode),
                        mobileState.report.mobileCountry,
                        mobileState.report.mobileIpType,
                      ]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      手机访问 claude.ai 出口
                    </div>
                    <div className="font-mono-qc mt-0.5 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {mobileState.report.mobileClaudeIp ?? '未读到（可能被浏览器跨域限制或不可达）'}
                    </div>
                    <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      {[mobileState.report.mobileClaudeCountry, mobileState.report.mobileClaudeColo]
                        .filter(Boolean)
                        .join(' · ') || '以系统级出口为准'}
                    </div>
                  </div>
                </div>
                <p className="m-0 text-[12px] leading-[1.6]" style={{ color: 'var(--ink-muted)' }}>
                  诚实边界：手机浏览器出口通常等同于系统级 VPN 下的 App 出口；如果你的客户端启用了按 App 分流，请以实际应用分流规则为准。现在可以直接切回电脑端查看三端对照结果。
                </p>
              </div>
            ) : (
              <p className="m-0 text-[13px]" style={{ color: 'var(--tone-bad)' }}>
                {mobileState.error ?? '同步未完成，请回电脑端刷新二维码重试。'}
              </p>
            )}
          </div>
        </section>
      ) : null}

      {/* Main Comparison Card（手机扫码同步模式下不额外自动创建桌面会话） */}
      {!mobileToken ? (
        <section className="cert-card-surface" aria-label="网页和终端是否用了同一个出口">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3 text-[12px]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div className="flex items-center gap-2 font-semibold">
            <Terminal className="h-4 w-4" style={{ color: 'var(--tone-ok)' }} />
            <span>网页和终端是否用了同一个出口</span>
          </div>
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            命令 2 分钟内有效
          </span>
        </div>

        <div className="p-5 sm:p-6">
          <CliLinkageWidget
            browserIp={browserIp}
            browserGeo={browserGeo}
            browserScore={browserScore}
            browserGradeLabel={browserGradeLabel}
            variant="full"
            autoStart
          />
        </div>
      </section>
      ) : null}

      {/* Standalone VPS / Server Plain-Text Curl Command */}
      <div className="panel-surface p-4.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[13.5px] font-semibold">
              <Terminal className="h-4 w-4" style={{ color: 'var(--ink-secondary)' }} />
              <span>无浏览器服务器 / VPS 直接查纯文本报告</span>
            </div>
            <p
              className="m-0 mt-1 text-[12.5px] leading-[1.6]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              在任意服务器直接运行即可拿到当前机器出口的纯净度、类型与归属摘要，也可以附加{' '}
              <code className="font-mono-qc">?ip=地址</code> 查指定 IP。
            </p>
          </div>
          <div
            className="flex items-center gap-2 rounded-[10px] border px-3 py-1.5"
            style={{
              background: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
            }}
          >
            <code className="font-mono-qc text-[12.5px] font-semibold">{quickCurlCmd}</code>
            <button
              type="button"
              onClick={copyQuick}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-[11.5px] font-semibold"
              style={{
                borderColor: copiedQuick ? 'var(--tone-ok)' : 'var(--border-default)',
                background: copiedQuick ? 'var(--tone-ok-bg)' : 'var(--bg-paper)',
                color: copiedQuick ? 'var(--tone-ok)' : 'var(--ink-primary)',
              }}
            >
              {copiedQuick ? <Check className="h-3 w-3" /> : <ClipboardCopy className="h-3 w-3" />}
              <span>{copiedQuick ? '已复制' : '复制'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
