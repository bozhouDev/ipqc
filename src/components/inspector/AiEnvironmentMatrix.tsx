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
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type ComponentType } from 'react';
import { ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import { InfoTip } from '@/components/ui/InfoTip';
import { maskIpsInText } from '@/components/ui/theme-tokens';
import {
  buildApiBlockedActionGuide,
  buildCliMismatchActionGuide,
  buildClockContradictionActionGuide,
  buildDnsActionGuide,
  buildExitReputationActionGuide,
  buildGeolocationActionGuide,
  buildIpv6ActionGuide,
  buildPlatformMismatchActionGuide,
  buildRegionUnsupportedActionGuide,
  buildSplitRoutingActionGuide,
  buildWebdriverActionGuide,
  buildWebRtcActionGuide,
} from '@/lib/probes/action-guides';
import type { ActionGuide, AiEnvCheckItem, AiEnvCheckKey, IpReport } from '@/types/ipqc';

export interface IpReputationGuideContext {
  ipType?: IpReport['ipType'] | null;
  ipTypeReasonCode?: IpReport['ipTypeReasonCode'] | null;
  isDatacenter?: boolean;
  isRelay?: boolean;
  isMobile?: boolean;
  hasBlacklist?: boolean;
}

export interface AiEnvironmentMatrixProps {
  checks: AiEnvCheckItem[] | null;
  isLoading: boolean;
  isLookup: boolean;
  maskIp?: boolean;
  defaultOpenKey?: AiEnvCheckKey | null;
  /** 展开卡内步骤弹窗的「改好了，重新检测」回调 */
  onRetest?: () => void;
  /** 优先使用上层评估已算出的分步指引，未命中时回退到本地精准匹配 */
  actionGuides?: Partial<Record<AiEnvCheckKey, ActionGuide>>;
  /** 当前评估平台名（如 Claude / ChatGPT / Gemini），供兜底指引文案复用 */
  platformName?: string;
  /** 出口 IP 结构化属性上下文，避免把骨干转接网络或未知属性误判成机房网段 */
  ipReputationContext?: IpReputationGuideContext;
  /** 评估器产生的结构化因子 ID 列表，严格区分跨国 IPv6 / 真终端不一致 与 正常双栈 / 未联动 */
  factorIds?: ReadonlySet<string> | readonly string[];
}

/** 判断 IP 信誉项是否为运营商骨干转接网络 */
export function isBackboneTransitEnvCheck(
  item: AiEnvCheckItem,
  ipContext?: IpReputationGuideContext,
): boolean {
  if (item.key !== 'ip_reputation') return false;
  if (ipContext?.ipTypeReasonCode === 'backbone_transit') return true;
  return /骨干转接|骨干网/i.test(`${item.currentValue} ${item.detail}`);
}

/**
 * 为 9 宫格卡片单行副标题生成紧凑摘要：
 * 仅针对 `ip_reputation` 优先保留核心结论（如「骨干转接网络」「广播段(US→JP)」「机房段」），
 * 去掉折叠态下冗长的括号机构名与重复类型前缀，避免超长机构名把主判断截断；
 * 完整机构名与观测值仍完整保留在展开详情与 title 提示中。
 */
export function formatCompactEnvValue(
  item: AiEnvCheckItem,
  maskedCurrentText: string,
): string {
  if (item.key !== 'ip_reputation') return maskedCurrentText;

  // 仅按空格分隔的「 · 」或「 / 」切分，保留「数据中心/机房」「/24 重度污染」中的紧贴斜杠
  const rawParts = maskedCurrentText
    .split(/\s+·\s+|\s+\/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return maskedCurrentText;

  const cleanedParts = rawParts
    .map((part) =>
      // 保留广播国别/邻居计数等短指标，仅压缩类型标签后的长机构名括号
      part.replace(
        /^(骨干转接网络|机房段|外租托管|公共\s*VPS|商业\s*VPN|代理出口)[（(][^）)]+[）)]$/,
        '$1',
      ),
    )
    .filter(Boolean);

  const deduped: string[] = [];
  for (const part of cleanedParts) {
    if (!deduped.includes(part)) deduped.push(part);
  }

  const hasBackbone = deduped.some((p) => p.includes('骨干转接网络'));
  const hasSpecificDc = deduped.some(
    (p) => p === '机房段' || p === '外租托管' || p.startsWith('公共 VPS'),
  );

  const prioritized = deduped.filter((part) => {
    if (
      hasBackbone &&
      /^(商业宽带|企业专线|企业专线\/商业宽带|运营商网络|未确认家宽|骨干转接)$/.test(
        part,
      )
    ) {
      return false;
    }
    if (hasSpecificDc && /^(数据中心|机房|数据中心\/机房)$/.test(part)) {
      return false;
    }
    return true;
  });

  return (prioritized.length > 0 ? prioritized : deduped).join(' · ');
}

function buildExternalAbuseFallbackGuide(): ActionGuide {
  return {
    plainSummary:
      '外部风控源标记了该出口的滥用风险，但当前实时与离线黑名单未见上榜。改浏览器设置无效，按实际使用体验决定是否更换出口。',
    effort: '1 分钟 · 无需改浏览器',
    branches: [
      {
        id: 'exit-external-abuse',
        label: '核对来源或换出口',
        when: '实时黑名单未上榜，但外部风控源有滥用标记',
        verdictBadge: { label: '按实际体验更换干净出口', tone: 'check' },
        steps: [
          {
            title: '核对外部风控标记来源与日常体验',
            detail: '当前实时与离线黑名单未见直接上榜，若日常使用顺畅可先保持观察。',
          },
          {
            title: '若频繁触发人机验证或受限，更换低复用独立出口后回来点「重新检测」',
            detail: '确认外部风控滥用标记消失且综合环境分回升。',
          },
        ],
      },
    ],
    doneWhen: '更换出口后重新检测，外部风控滥用标记消失即可。',
  };
}

/** 根据 9 维体检项的状态与结构化上下文精准匹配分步指引（仅对 fail / warn / notice 生效；未知原因绝不猜测） */
export function resolveEnvCheckActionGuide(
  item: AiEnvCheckItem,
  actionGuides?: Partial<Record<AiEnvCheckKey, ActionGuide>>,
  platformName = '当前平台',
  ipContext?: IpReputationGuideContext,
  factorIds?: ReadonlySet<string> | readonly string[],
): ActionGuide | null {
  if (item.status !== 'fail' && item.status !== 'warn' && item.status !== 'notice') {
    return null;
  }

  const factorSet =
    factorIds instanceof Set
      ? factorIds
      : Array.isArray(factorIds)
        ? new Set(factorIds)
        : null;
  const text = `${item.currentValue} ${item.detail}`;

  // 对 ipv6_stack 与 routing_parity 必须先校验结构化 factorIds，严禁 actionGuides 预映射抢先跳过因子守卫
  if (item.key === 'ipv6_stack') {
    if (factorSet) {
      if (!factorSet.has('ipv6_cross_country')) return null;
      return actionGuides?.ipv6_stack ?? buildIpv6ActionGuide();
    }
    if (item.status === 'fail' && /跨国|跨区|不同国家|不在同一国家/i.test(text)) {
      return actionGuides?.ipv6_stack ?? buildIpv6ActionGuide();
    }
    return null;
  }

  if (item.key === 'routing_parity') {
    if (factorSet) {
      if (factorSet.has('cli_egress_mismatch')) {
        return actionGuides?.routing_parity ?? buildCliMismatchActionGuide();
      }
      if (factorSet.has('split_routing_cross_country')) {
        return (
          actionGuides?.routing_parity ??
          buildSplitRoutingActionGuide(platformName, 'cross_country')
        );
      }
      if (factorSet.has('split_routing_same_country')) {
        return (
          actionGuides?.routing_parity ??
          buildSplitRoutingActionGuide(platformName, 'same_country')
        );
      }
      return null;
    }
    if (/未联动|未核对|尚未|待核对/i.test(text)) return null;
    if (
      (item.status === 'fail' || item.status === 'warn') &&
      /(终端|CLI).*(不一致|不同|冲突)/i.test(text)
    ) {
      return actionGuides?.routing_parity ?? buildCliMismatchActionGuide();
    }
    if (/跨国|不同国家|跨区/i.test(text)) {
      return (
        actionGuides?.routing_parity ??
        buildSplitRoutingActionGuide(platformName, 'cross_country')
      );
    }
    if (/多出口|不同出口|多域名.*分流/i.test(text)) {
      return (
        actionGuides?.routing_parity ??
        buildSplitRoutingActionGuide(platformName, 'same_country')
      );
    }
    return null;
  }

  const mapped = actionGuides?.[item.key];
  if (mapped) return mapped;

  switch (item.key) {
    case 'dns_leak':
      if (/混合|分流|mixed/i.test(text)) return buildDnsActionGuide('mixed_split');
      if (/中国|大陆|受限|电信|联通|移动/i.test(text)) return buildDnsActionGuide('all_cn');
      return buildDnsActionGuide('cross_region');

    case 'webrtc_leak':
      if (item.status === 'fail') return buildWebRtcActionGuide('global_leak');
      if (/国内\s*STUN/i.test(text)) return buildWebRtcActionGuide('domestic_unproven');
      if (/额外公网|泄露/i.test(text)) return buildWebRtcActionGuide('global_leak');
      return null;

    case 'region':
      if (/接口.*拦截|被拦截|403/i.test(text)) return buildApiBlockedActionGuide(platformName);
      if (/单轨/i.test(text)) return buildRegionUnsupportedActionGuide(platformName, true);
      if (/不支持|受限/i.test(text)) return buildRegionUnsupportedActionGuide(platformName, false);
      return null;

    case 'ip_reputation': {
      // 骨干转接网络、私密转发、移动蜂窝等非机房属性绝不套用机房整改指引
      if (isBackboneTransitEnvCheck(item, ipContext)) return null;
      if (
        ipContext?.isRelay ||
        ipContext?.isMobile ||
        /私密转发|Private Relay|移动蜂窝|CGNAT/i.test(text)
      ) {
        return null;
      }
      if (/Tor/i.test(text)) return buildExitReputationActionGuide('tor');
      if (/外部风控源标滥用|外部源标滥用/i.test(text) && !/黑名单|DROP/i.test(text)) {
        return buildExternalAbuseFallbackGuide();
      }
      if (/黑名单|DROP|滥用/i.test(text)) return buildExitReputationActionGuide('blacklist');
      if (/VPN|代理/i.test(text)) return buildExitReputationActionGuide('vpn');
      if (/邻居/i.test(text)) return buildExitReputationActionGuide('neighbor');
      if (/广播/i.test(text)) return buildExitReputationActionGuide('broadcast');
      const confirmedDatacenter =
        Boolean(ipContext?.isDatacenter || ipContext?.ipType === 'datacenter') ||
        /机房|数据中心|外租托管|公共\s*VPS|云主机/i.test(text);
      if (confirmedDatacenter && !ipContext?.hasBlacklist) {
        return buildExitReputationActionGuide('datacenter');
      }
      return null;
    }

    case 'browser_integrity':
      if (/时钟|Date|Intl/i.test(text)) return buildClockContradictionActionGuide();
      if (/webdriver|自动化|无头/i.test(text)) return buildWebdriverActionGuide();
      if (/定位/i.test(text)) return buildGeolocationActionGuide();
      if (/UA|平台|系统|不一致|冲突|矛盾/i.test(text)) {
        return buildPlatformMismatchActionGuide();
      }
      return null;

    case 'locale_timezone':
      if (item.status === 'fail' || /时钟|矛盾|冲突|Date.*Intl/i.test(text)) {
        return buildClockContradictionActionGuide();
      }
      return null;

    case 'ip_stability':
      return buildExitReputationActionGuide('hopping');

    default:
      return null;
  }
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
    color: 'var(--ink-secondary)',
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
  onRetest,
  actionGuides,
  platformName = '当前平台',
  ipReputationContext,
  factorIds,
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

  const failCount = readyChecks ? readyChecks.filter((c) => c.status === 'fail').length : 0;
  const warnCount = readyChecks ? readyChecks.filter((c) => c.status === 'warn').length : 0;
  const noticeCount = readyChecks ? readyChecks.filter((c) => c.status === 'notice').length : 0;
  const unknownCount = readyChecks ? readyChecks.filter((c) => c.status === 'unknown').length : 0;
  const passCount = readyChecks ? readyChecks.filter((c) => c.status === 'pass').length : 0;

  const activeItem =
    readyChecks && openKey ? (readyChecks.find((c) => c.key === openKey) ?? null) : null;

  const renderDetailPanel = (
    targetItem: AiEnvCheckItem,
    variant: 'mobile-inline' | 'desktop-drawer',
  ) => {
    const st = CHECK_STATUS_META[targetItem.status];
    const Icon = CHECK_ICONS[targetItem.key] ?? ShieldCheck;
    const shortTitle = PLAIN_SHORT_TITLES[targetItem.key] ?? targetItem.title;
    const currentText = maskIpsInText(targetItem.currentValue, maskIp);
    const compactCurrentText = formatCompactEnvValue(targetItem, currentText);
    const recommendedText = maskIpsInText(targetItem.recommendedValue, maskIp);
    const detailText = maskIpsInText(targetItem.detail, maskIp);
    const isBackbone = isBackboneTransitEnvCheck(targetItem, ipReputationContext);
    const guide = resolveEnvCheckActionGuide(
      targetItem,
      actionGuides,
      platformName,
      ipReputationContext,
      factorIds,
    );
    const isDesktop = variant === 'desktop-drawer';

    return (
      <div
        id={isDesktop ? 'qc-env-detail-drawer' : `qc-env-mobile-detail-${targetItem.key}`}
        data-env-detail={variant}
        role="region"
        aria-label={`${shortTitle} 详情与处理指引`}
        className={
          isDesktop
            ? 'mt-3 hidden rounded-xl border p-4 text-[13px] leading-[1.65] sm:block'
            : 'border-t px-4 py-3 text-[13px] leading-[1.65] sm:hidden'
        }
        style={{
          borderColor: isDesktop ? 'var(--border-strong)' : 'var(--border-hairline)',
          background: 'var(--bg-paper)',
          color: 'var(--ink-secondary)',
        }}
      >
        {isDesktop ? (
          <div
            className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b pb-2.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                style={{ background: st.bg, color: st.color }}
              >
                <Icon className="h-3.5 w-3.5" />
              </span>
              <strong className="text-[14px] font-bold" style={{ color: 'var(--ink-primary)' }}>
                {shortTitle}
              </strong>
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-[2px] text-[11.5px] font-semibold"
                style={{ background: st.bg, color: st.color }}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: st.dot }} />
                <span>{st.label}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setOpenKey(null)}
              className="inline-flex min-h-[40px] cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors hover:bg-[var(--bg-subtle)] sm:min-h-[32px]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <span>收起</span>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        <div className="space-y-1.5">
          {isDesktop || compactCurrentText !== currentText ? (
            <div>
              <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                当前观测：
              </span>
              {currentText}
            </div>
          ) : null}
          <div>
            <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {targetItem.recommendedLabel ?? '建议'}：
            </span>
            {recommendedText}
          </div>
          <p className="m-0 text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
            {detailText}
          </p>

          {targetItem.faqAnchor ? (
            <div className="pt-0.5">
              <a
                href={`#${targetItem.faqAnchor.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  const targetId = targetItem.faqAnchor!.id;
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
                className="inline-flex min-h-[40px] items-center gap-1 text-[12.5px] font-medium underline underline-offset-3 transition-opacity hover:opacity-80 sm:min-h-0"
                style={{ color: 'var(--active-tone)' }}
              >
                <span>{targetItem.faqAnchor.label}</span>
              </a>
            </div>
          ) : null}

          {isBackbone && !guide ? (
            <div className="qc-env-backbone-note">
              <span>当前是运营商骨干网，仅凭这项无法判断是否家庭宽带。</span>
              <Link href="/residential-ip-check" className="qc-env-inline-link">
                核验家宽 →
              </Link>
            </div>
          ) : null}

          {guide ? (
            <div className="pt-1">
              <ActionGuideTrigger
                title={maskIpsInText(targetItem.title || shortTitle, maskIp)}
                guide={guide}
                tone={targetItem.status === 'fail' ? 'bad' : 'warn'}
                observed={currentText}
                onRetest={onRetest}
              />
            </div>
          ) : null}
        </div>
      </div>
    );
  };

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
            content="共查 9 项：地区、IP 类型、多站点线路一致、DNS/WebRTC/IPv6 防泄露、时区语言、浏览器特征与近期 IP 稳定性。点击任意卡片可在下方展开详情与处理指引。"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
          {isLoading ? (
            <span className="font-mono-qc" style={{ color: 'var(--ink-secondary)' }}>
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
              {noticeCount > 0 ? (
                <span
                  className="rounded-full px-2.5 py-[2px] font-semibold"
                  style={{ background: 'var(--tone-tier4-bg)', color: 'var(--tone-tier4)' }}
                >
                  {noticeCount} 项提示
                </span>
              ) : null}
              {unknownCount > 0 ? (
                <span
                  className="rounded-full px-2.5 py-[2px] font-medium"
                  style={{ background: 'var(--tone-neutral-bg)', color: 'var(--ink-secondary)' }}
                >
                  {unknownCount} 项未测
                </span>
              ) : null}
              {passCount > 0 ? (
                <span
                  className="rounded-full px-2.5 py-[2px] font-semibold"
                  style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
                >
                  {passCount} 项正常
                </span>
              ) : null}
              {isLookup && unknownCount === 0 ? (
                <span
                  className="rounded-full px-2.5 py-[2px] font-medium"
                  style={{ background: 'var(--tone-neutral-bg)', color: 'var(--ink-secondary)' }}
                >
                  本机项未测
                </span>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {/* Uniform 3x3 grid on desktop (detail opens below grid); mobile (< sm) expands inline directly under tapped card */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {readyChecks
          ? readyChecks.map((item) => {
              const st = CHECK_STATUS_META[item.status];
              const Icon = CHECK_ICONS[item.key] ?? ShieldCheck;
              const shortTitle = PLAIN_SHORT_TITLES[item.key] ?? item.title;
              const currentText = maskIpsInText(item.currentValue, maskIp);
              const compactCurrentText = formatCompactEnvValue(item, currentText);
              const isOpen = openKey === item.key;

              return (
                <div
                  key={item.key}
                  id={`qc-chk-${item.key}`}
                  className="qc-jump flex flex-col overflow-hidden rounded-xl border transition-colors"
                  style={{
                    borderColor: isOpen ? 'var(--active-tone)' : st.border,
                    background: isOpen
                      ? 'color-mix(in srgb, var(--active-tone) 4%, var(--bg-paper))'
                      : 'var(--bg-paper)',
                    boxShadow: isOpen
                      ? '0 0 0 1px color-mix(in srgb, var(--active-tone) 26%, transparent)'
                      : undefined,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setOpenKey(isOpen ? null : item.key)}
                    aria-expanded={isOpen}
                    aria-controls={
                      isOpen
                        ? `qc-env-mobile-detail-${item.key} qc-env-detail-drawer`
                        : undefined
                    }
                    className="flex min-h-[88px] w-full flex-1 cursor-pointer flex-col justify-between gap-2.5 p-4 text-left"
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
                        {compactCurrentText}
                      </span>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                        style={{ color: isOpen ? 'var(--active-tone)' : 'var(--ink-secondary)' }}
                      />
                    </div>
                  </button>

                  {isOpen ? renderDetailPanel(item, 'mobile-inline') : null}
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
                        style={{ background: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}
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

      {/* Desktop/Tablet Full-Width Detail Drawer for Selected Tile */}
      {activeItem ? renderDetailPanel(activeItem, 'desktop-drawer') : null}
    </section>
  );
}
