'use client';

import { Check, ClipboardCopy, Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import { countryCodeToFlag, isPrivateOrLoopbackIp } from '@/components/ui/theme-tokens';
import { resolveFastPublicIpv4 } from '@/lib/probes/egress';
import type { IpReport, WhoamiResponse } from '@/types/ipqc';

export function CliWorkbenchPageClient() {
  const { showToast } = useUi();
  const [browserIp, setBrowserIp] = useState<string | null>(null);
  const [browserGeo, setBrowserGeo] = useState<string | null>(null);
  const [browserScore, setBrowserScore] = useState<number | null>(null);
  const [browserGradeLabel, setBrowserGradeLabel] = useState<string | null>(null);
  const [copiedQuick, setCopiedQuick] = useState(false);
  const [siteOrigin, setSiteOrigin] = useState('https://ipqc.cc');

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setSiteOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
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
  }, []);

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
    <div className="space-y-5" data-nosnippet>
      {/* Main Comparison Card */}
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
