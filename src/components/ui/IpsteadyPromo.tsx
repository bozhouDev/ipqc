'use client';

import { ArrowRight } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useRef } from 'react';
import { trackEvent } from '@/lib/analytics/client';
import { getActiveExperimentSpec, isRuntimeConfigFailed } from '@/lib/analytics/entry-trial';
import { useExperiment, type ExperimentDecision } from '@/lib/analytics/use-entry-trial';
import { evaluatePromoPresentation } from '@/lib/experiments/promo-gate';
import { DEFAULT_IPSTEADY_HREF } from '@/lib/experiments/schema';
import {
  appendSafePromoUtm,
  DEFAULT_IPSTEADY_CREATIVE,
  DEFAULT_IPSTEADY_PRICE_ANCHOR,
  isAllowedIpsteadyHref,
  resolveIpsteadyDestination,
  resolveIpsteadyPromoDecision,
  type AllowedIpsteadyHref,
  type IpsteadyPromoPage,
  type IpsteadyScenarioId,
  type IpsteadyScenarioOverride,
} from '@/lib/promo/ipsteady-scenarios';
import type {
  AiEnvironmentAssessment,
  IpReport,
  ResidentialEvaluationResult,
} from '@/types/ipqc';

export interface IpsteadyPromoProps {
  page: IpsteadyPromoPage;
  /**
   * 仅当本次实时评分检测全部正常结束后才允许为 true：
   * SSR、刷新、加载中、10 分钟缓存恢复、重测中、域名解析中、降级/离线报告或空分均严格为 false（P0-04）。
   */
  ready: boolean;
  /** 当前检测轮次的本地去重键（仅保留在浏览器内存，绝不上传至 Umami，回应 P1-04） */
  scanRoundKey?: string;
  /** 默认是否使用紧凑条样式（可由 AB 实验 params.style 覆盖） */
  compact?: boolean;
  /** 当前纯净度分（仅用于本机判断是否命中 onlyWhenScoreBelow 阈值，绝不上传） */
  score?: number | null;
  placement?: string;
  /** 本机自检或指定 IP 验货模式（仅用于本机场景匹配，绝不上传） */
  mode?: 'self' | 'lookup';
  /** 当前完整 IP 报告（仅用于本机场景匹配，绝不上传） */
  report?: IpReport | null;
  /** 住宅页最新四关核验结果（仅用于本机场景匹配，绝不上传） */
  residentialResult?: ResidentialEvaluationResult | null;
  /** AI 专页最新环境评估（仅用于本机场景匹配，绝不上传） */
  aiAssessment?: AiEnvironmentAssessment | null;
  /** 首页本机检测到本次重测或换网出口变化（仅用于本机场景匹配，绝不上传） */
  hasRetestOrExitChange?: boolean;
  /** 细分：本次会话主动重测（仅用于本机场景匹配，绝不上传） */
  hasManualRetest?: boolean;
  /** 细分：最近两次本机自检出口 IP 变化（仅用于本机场景匹配，绝不上传） */
  hasExitChange?: boolean;
  /** 可选：由父容器统一调用一次 useExperiment 后透传决策，避免单页多版位重复入组 */
  decisionOverride?: ExperimentDecision;
}

/** 历史旧版全局通用文案集合：线上若仍存旧 JSON 且未显式设为 static，避免盖掉新场景文案 */
const LEGACY_GENERIC_COPY = new Set([
  '独享静态住宅 IP，按月租用',
  '可自选地区和运营商，按时续费保留原 IP。使用前需自备境外网络。',
  '独享静态住宅 IP，按月租用。使用前需自备境外网络。',
  '了解稳稳 IP',
  '了解详情',
]);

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

function pickParamOverride(
  raw: unknown,
  fallback: string,
  forceStatic: boolean,
): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (!forceStatic && LEGACY_GENERIC_COPY.has(trimmed)) return fallback;
  return trimmed;
}

export function IpsteadyPromo({
  page,
  ready,
  scanRoundKey = '',
  compact = false,
  score = null,
  placement = 'default',
  mode = 'self',
  report = null,
  residentialResult = null,
  aiAssessment = null,
  hasRetestOrExitChange = false,
  hasManualRetest = false,
  hasExitChange = false,
  decisionOverride,
}: IpsteadyPromoProps) {
  const effectiveScore = score ?? report?.score?.value ?? null;
  const hasFiniteScore = typeof effectiveScore === 'number' && Number.isFinite(effectiveScore);
  const eligible = ready && hasFiniteScore;
  const scenarioCtx = {
    page,
    mode,
    report,
    residentialResult,
    aiAssessment,
    hasRetestOrExitChange,
    hasManualRetest,
    hasExitChange,
  };
  const preDecision = resolveIpsteadyPromoDecision(scenarioCtx);
  const isIssueScenario = preDecision.isIssueScenario;

  const ownExp = useExperiment('ipsteady_promo', decisionOverride ? false : eligible, {
    isIssueScenario,
  });
  const exp = decisionOverride ?? ownExp;
  const rootRef = useRef<HTMLElement>(null);

  const spec = getActiveExperimentSpec('ipsteady_promo');
  const params = exp.params;
  const { shouldRender, effectiveCompact, effectiveStyle } = evaluatePromoPresentation({
    ready,
    score: effectiveScore,
    compact,
    expReady: exp.ready,
    expFailed: exp.failed || isRuntimeConfigFailed(),
    specEnabled: spec.enabled === true,
    triggerMode: spec.triggerMode,
    isIssueScenario,
    params,
  });

  const forceStatic = params.copyMode === 'static';
  const priceAnchor =
    typeof params.priceAnchor === 'string' && params.priceAnchor.trim()
      ? params.priceAnchor.trim()
      : DEFAULT_IPSTEADY_PRICE_ANCHOR;
  const scenarioOverrides =
    params.scenarioOverrides && typeof params.scenarioOverrides === 'object'
      ? (params.scenarioOverrides as Partial<Record<IpsteadyScenarioId, IpsteadyScenarioOverride>>)
      : undefined;

  const contextual = resolveIpsteadyPromoDecision(scenarioCtx, {
    priceAnchor,
    scenarioOverrides,
  });

  const hasScenarioHrefOverride = Boolean(
    scenarioOverrides?.[contextual.scenarioId]?.href &&
      isAllowedIpsteadyHref(scenarioOverrides[contextual.scenarioId]?.href),
  );
  const armHref = isAllowedIpsteadyHref(params.href) ? params.href : null;
  const resolvedBaseHref: AllowedIpsteadyHref = forceStatic
    ? (armHref ?? DEFAULT_IPSTEADY_HREF)
    : hasScenarioHrefOverride
      ? contextual.href
      : armHref && armHref !== DEFAULT_IPSTEADY_HREF
        ? armHref
        : contextual.href;
  const resolvedDestination = resolveIpsteadyDestination(resolvedBaseHref);
  const resolvedCreative = DEFAULT_IPSTEADY_CREATIVE;
  const resolvedHref = appendSafePromoUtm(resolvedBaseHref, {
    runId: spec.runId,
    style: effectiveStyle,
    creative: resolvedCreative,
    arm: exp.enrolled ? exp.arm : 'off',
  });

  const headline = pickParamOverride(params.headline, contextual.headline, forceStatic);
  const body = pickParamOverride(params.body, contextual.body, forceStatic);
  const compactBody = pickParamOverride(params.compactBody, contextual.compactBody, forceStatic);
  const cta = pickParamOverride(params.cta, contextual.cta, forceStatic);
  const compactCta = pickParamOverride(params.compactCta, contextual.compactCta, forceStatic);

  const viewDedupKey = `${page}|${mode}|${scanRoundKey || 'none'}|${placement}|${contextual.scenarioId}|${resolvedCreative}|${exp.experimentKey ?? 'default'}|${exp.arm}`;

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
        // 严格 9 自有键（+ 2 实验字段 = 11 键 <= 12 键上限）
        trackEvent('promo_view', {
          page,
          placement,
          promo: 'ipsteady',
          style: effectiveStyle,
          scenario: contextual.scenarioId,
          mode,
          trigger: contextual.trigger,
          creative: resolvedCreative,
          destination: resolvedDestination,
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
  }, [
    shouldRender,
    viewDedupKey,
    page,
    placement,
    effectiveStyle,
    contextual.scenarioId,
    mode,
    contextual.trigger,
    resolvedCreative,
    resolvedDestination,
  ]);

  if (!shouldRender) return null;

  return (
    <aside
      ref={rootRef}
      aria-label="稳稳 IP 推广"
      data-nosnippet=""
      data-replay-block=""
      data-promo-scenario={contextual.scenarioId}
      data-promo-placement={placement}
      className={
        effectiveCompact
          ? 'mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] border border-[var(--border-default)] bg-[var(--bg-paper)] px-3.5 py-2.5 text-[13px] md:flex-nowrap'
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
        className={`flex shrink-0 items-center gap-1.5 font-semibold ${
          effectiveCompact ? '' : 'text-sm md:mt-[18px] md:text-[15px]'
        }`}
      >
        <Image src="/ipsteady/mark.svg" width={20} height={20} alt="" unoptimized />
        <span>稳稳 IP</span>
        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] leading-none font-medium text-[var(--ink-muted)]">
          推广
        </span>
      </div>
      {!effectiveCompact && (
        <strong className="text-base leading-snug font-semibold lg:text-xl">{headline}</strong>
      )}
      <p
        className={`text-[var(--ink-secondary)] ${
          effectiveCompact
            ? 'min-w-0 flex-1 max-md:order-last max-md:w-full max-md:flex-none'
            : 'col-span-full text-[13px] leading-relaxed md:col-span-1 md:mb-[18px] md:text-sm'
        }`}
      >
        {effectiveCompact ? compactBody : body}
      </p>
      <a
        href={resolvedHref}
        target="_blank"
        rel="sponsored noopener noreferrer"
        onClick={() =>
          // 严格 10 自有键（+ 2 实验字段 = 12 键上限，严禁再增第 11 个自有键）
          trackEvent('promo_click', {
            page,
            placement,
            promo: 'ipsteady',
            style: effectiveStyle,
            scenario: contextual.scenarioId,
            mode,
            trigger: contextual.trigger,
            creative: resolvedCreative,
            destination: resolvedDestination,
            // P1-05：区分“确认有效曝光（>=1s 可见）后的点击”与“1 秒内快速点击”，避免误算无约束 CTR
            after_view: viewedPromoKeys.has(viewDedupKey),
          })
        }
        className={`inline-flex shrink-0 items-center gap-1.5 justify-self-start font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 ${
          effectiveCompact
            ? 'text-[var(--tone-tier4)] hover:underline max-md:ml-auto md:ml-auto'
            : 'rounded-lg bg-[var(--ink-primary)] px-3 py-2 text-[13px] text-[var(--bg-paper)] hover:opacity-85 md:col-start-3 md:row-span-3 md:row-start-1 md:mr-5 md:rounded-[10px] md:px-4 md:py-[11px] md:text-sm'
        }`}
      >
        {effectiveCompact ? compactCta : cta}
        <ArrowRight aria-hidden size={15} />
      </a>
    </aside>
  );
}
