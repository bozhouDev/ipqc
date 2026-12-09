'use client';

import type { ReactNode } from 'react';
import { maskIpsInText } from '@/components/ui/theme-tokens';

interface VerdictHeadlineProps {
  headline: string;
  loading?: boolean;
  maskIp?: boolean;
}

const HIGHLIGHT_RULES: Array<{ pattern: RegExp; className: string }> = [
  {
    pattern:
      /(极度纯净|非常干净|整体较干净|高度一致|整体一致|挺干净|很干净|未发现明显露馅|低风险|住宅家宽)/g,
    className: 'hl-good',
  },
  {
    pattern:
      /(极高风险|高风险|风险很高|风险偏高|存在高危|明显风险信号|Tor 出口|命中黑名单|严重泄露|严重不一致|WebRTC 暴露了真实出口|WebRTC 暴露了与当前出口不同的公网 IP|重度污染)/g,
    className: 'hl-bad',
  },
  {
    pattern:
      /(纯净度偏杂|中度风控|纯净度中性|轻度风控|纯净度一般|轻微风险信号|数据中心\/机房|机房段|机房属性|机房 IP|商业 VPN|代理节点|广播 IP|有风险|轻度污染|分流差异|出口不同|不同出口)/g,
    className: 'hl-warn',
  },
];

function renderHighlightedSegments(text: string): ReactNode {
  const combined =
    /(极度纯净|非常干净|整体较干净|高度一致|整体一致|挺干净|很干净|未发现明显露馅|低风险|住宅家宽|极高风险|高风险|风险很高|风险偏高|存在高危|明显风险信号|Tor 出口|命中黑名单|严重泄露|严重不一致|WebRTC 暴露了真实出口|WebRTC 暴露了与当前出口不同的公网 IP|重度污染|纯净度偏杂|中度风控|纯净度中性|轻度风控|纯净度一般|轻微风险信号|数据中心\/机房|机房段|机房属性|机房 IP|商业 VPN|代理节点|广播 IP|有风险|轻度污染|分流差异|出口不同|不同出口)/g;

  const parts = text.split(combined);
  return parts.map((part, idx) => {
    if (!part) return null;
    for (const rule of HIGHLIGHT_RULES) {
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(part)) {
        return (
          <em key={idx} className={rule.className}>
            {part}
          </em>
        );
      }
    }
    return <span key={idx}>{part}</span>;
  });
}

export function VerdictHeadline({
  headline,
  loading = false,
  maskIp = false,
}: VerdictHeadlineProps) {
  if (loading) {
    return (
      <div className="space-y-2 py-0.5" aria-label="正在核验网络结论">
        <div className="skeleton-shimmer h-[22px] w-4/5 rounded-md" />
        <div className="skeleton-shimmer h-[18px] w-2/5 rounded-md opacity-75" />
      </div>
    );
  }

  const displayHeadline = maskIpsInText(
    headline || '正在整理核验结论…',
    maskIp,
  );

  return (
    <p
      className="font-serif-qc m-0 text-[16px] leading-[1.48] font-semibold tracking-[-0.015em] text-balance sm:text-[19px]"
      style={{ color: 'var(--ink-primary)' }}
    >
      {renderHighlightedSegments(displayHeadline)}
    </p>
  );
}
