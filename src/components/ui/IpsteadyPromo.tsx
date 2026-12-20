'use client';

import { ArrowRight } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useRef } from 'react';
import { trackEvent } from '@/lib/analytics/client';
import { getActiveExperimentSpec, isRuntimeConfigFailed } from '@/lib/analytics/entry-trial';
import { useExperiment } from '@/lib/analytics/use-entry-trial';
import { evaluatePromoPresentation } from '@/lib/experiments/promo-gate';
import { DEFAULT_IPSTEADY_HREF } from '@/lib/experiments/schema';

export interface IpsteadyPromoProps {
  page: 'home' | 'claude' | 'residential_ip_check';
  /**
   * 仅当本次实时评分检测全部正常结束后才允许为 true：
   * SSR、刷新、加载中、10 分钟缓存恢复、重测中、指定 IP/域名解析、降级/离线报告或空分均严格为 false（P0-04）。
   */
  ready: boolean;
  /** 当前检测轮次的本地去重键（仅保留在浏览器内存，绝不上传至 Umami，回应 P1-04） */
  scanRoundKey?: string;
  /** 默认是否使用紧凑条样式（可由 AB 实验 params.style 覆盖） */
  compact?: boolean;
  /** 当前纯净度分（仅用于本机判断是否命中 onlyWhenScoreBelow 阈值，绝不上传） */
  score?: number | null;
  placement?: string;
}

const MAX_VIEWED_KEYS = 64;
const viewedPromoKeys = new Set<string>();

function rememberViewedKey(key: string): void {
  if (viewedPromoKeys.size >= MAX_VIEWED_KEYS) {
    const oldest = viewedPromoKeys.values().next().value;
    if (oldest !== undefined) viewedPromoKeys.delete(oldest);
  }
  viewedPromoKeys.add(key);
}

/** 测试用：清理本机曝光去重集合 */
export function resetIpsteadyPromoViewDedupForTests(): void {
  viewedPromoKeys.clear();
}

export function IpsteadyPromo({
  page,
  ready,
  scanRoundKey = '',
  compact = false,
  score = null,
  placement = 'default',
}: IpsteadyPromoProps) {
  const hasFiniteScore = typeof score === 'number' && Number.isFinite(score);
  const eligible = ready && hasFiniteScore;
  const exp = useExperiment('ipsteady_promo', eligible);
  const rootRef = useRef<HTMLElement>(null);

  const spec = getActiveExperimentSpec('ipsteady_promo');
  const params = exp.params;
  const { shouldRender, effectiveCompact, effectiveStyle } = evaluatePromoPresentation({
    ready,
    score,
    compact,
    expReady: exp.ready,
    expFailed: exp.failed || isRuntimeConfigFailed(),
    specEnabled: spec.enabled === true,
    params,
  });

  const headline =
    typeof params.headline === 'string' && params.headline.trim()
      ? params.headline
      : '独享静态住宅 IP，按月租用';
  const body =
    typeof params.body === 'string' && params.body.trim()
      ? params.body
      : '可自选地区和运营商，按时续费保留原 IP。使用前需自备境外网络。';
  const compactBody =
    typeof params.compactBody === 'string' && params.compactBody.trim()
      ? params.compactBody
      : '独享静态住宅 IP，按月租用。使用前需自备境外网络。';
  const cta =
    typeof params.cta === 'string' && params.cta.trim() ? params.cta : '了解稳稳 IP';
  const compactCta =
    typeof params.compactCta === 'string' && params.compactCta.trim()
      ? params.compactCta
      : '了解详情';

  const viewDedupKey = `${page}|${scanRoundKey || 'none'}|${placement}|${exp.experimentKey ?? 'default'}|${exp.arm}`;

  useEffect(() => {
    const el = rootRef.current;
    if (
      !shouldRender ||
      !el ||
      viewedPromoKeys.has(viewDedupKey) ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }
    let inView = false;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!inView || viewedPromoKeys.has(viewDedupKey) || document.hidden) return;
      timer = window.setTimeout(() => {
        if (document.hidden || !inView || !el.isConnected || viewedPromoKeys.has(viewDedupKey)) {
          return;
        }
        rememberViewedKey(viewDedupKey);
        observer.disconnect();
        trackEvent('promo_view', {
          page,
          placement,
          promo: 'ipsteady',
          style: effectiveStyle,
        });
      }, 1000);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        inView = entries[entries.length - 1].intersectionRatio >= 0.5;
        schedule();
      },
      { threshold: 0.5, rootMargin: '-56px 0px 0px' },
    );
    observer.observe(el);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [shouldRender, viewDedupKey, page, placement, effectiveStyle]);

  if (!shouldRender) return null;

  return (
    <aside
      ref={rootRef}
      aria-label="稳稳 IP 推广"
      data-nosnippet=""
      className={
        effectiveCompact
          ? 'mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 py-1 text-[13px]'
          : 'mt-3 grid grid-cols-[1fr_23%] items-center gap-x-3 gap-y-2 overflow-hidden rounded-[14px] border border-[var(--border-default)] bg-[var(--bg-paper)] p-4 md:grid-cols-[20%_1fr_auto] md:gap-x-5 md:gap-y-1 md:p-0'
      }
    >
      {!effectiveCompact && (
        <div className="relative col-start-2 row-span-2 row-start-1 self-stretch overflow-hidden rounded-lg md:col-start-1 md:row-span-3 md:rounded-none">
          <Image
            src="/ipsteady/home.webp"
            alt=""
            fill
            unoptimized
            className="object-cover object-[65%_63%]"
          />
        </div>
      )}
      <div
        className={`flex items-center gap-1.5 font-semibold ${
          effectiveCompact ? '' : 'text-sm md:mt-[18px] md:text-[15px]'
        }`}
      >
        <Image src="/ipsteady/mark.svg" width={20} height={20} alt="" unoptimized />
        稳稳 IP
      </div>
      {!effectiveCompact && (
        <strong className="text-base leading-snug font-semibold lg:text-xl">{headline}</strong>
      )}
      <p
        className={`text-[var(--ink-secondary)] ${
          effectiveCompact
            ? 'max-md:order-last max-md:w-full'
            : 'col-span-full text-[13px] leading-relaxed md:col-span-1 md:mb-[18px] md:text-sm'
        }`}
      >
        {effectiveCompact ? compactBody : body}
      </p>
      <a
        href={DEFAULT_IPSTEADY_HREF}
        target="_blank"
        rel="sponsored noopener noreferrer"
        onClick={() =>
          trackEvent('promo_click', {
            page,
            placement,
            promo: 'ipsteady',
            style: effectiveStyle,
            // P1-05：区分“确认有效曝光（>=1s 可见）后的点击”与“1 秒内快速点击”，避免误算无约束 CTR
            after_view: viewedPromoKeys.has(viewDedupKey),
          })
        }
        className={`inline-flex items-center gap-1.5 justify-self-start font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 ${
          effectiveCompact
            ? 'text-[var(--tone-tier4)] hover:underline max-md:ml-auto'
            : 'rounded-lg bg-[var(--ink-primary)] px-3 py-2 text-[13px] text-[var(--bg-paper)] hover:opacity-85 md:col-start-3 md:row-span-3 md:row-start-1 md:mr-5 md:rounded-[10px] md:px-4 md:py-[11px] md:text-sm'
        }`}
      >
        {effectiveCompact ? compactCta : cta}
        <ArrowRight aria-hidden size={15} />
      </a>
    </aside>
  );
}
