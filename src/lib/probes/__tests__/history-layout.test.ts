import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { InspectionWorkbench } from '@/components/inspector/InspectionWorkbench';
import { UiProvider } from '@/components/layout/ToastProvider';
import { computeHistoryDiff } from '../history';
import { createInitialScanState } from '../orchestrator';
import { useIpqcScan } from '../use-ipqc-scan';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('../use-ipqc-scan', () => ({ useIpqcScan: vi.fn() }));

const previous = {
  id: 'old', ip: '52.95.110.1', timestamp: '2026-12-18T10:00:00Z',
  ipType: 'datacenter', ipTypeLabel: '数据中心/机房', score: 72, grade: 'moderate',
  countryCode: 'US', countryName: '美国', asn: 14618, asnOrg: 'Amazon',
  modelVersion: 'v1.7', webrtcHasExtraIp: false,
} as const;

describe('completed scan history comparison', () => {
  it.each(['129.250.35.250', previous.ip])('renders a compact history trigger outside the title row for %s', (ip) => {
    const historyDiff = computeHistoryDiff({
      ...previous, ip, score: 94, grade: 'extremely_clean', ipType: 'business',
      ipTypeLabel: '骨干网', modelVersion: 'v1.8', webrtcHasExtraIp: true,
    }, previous);
    vi.mocked(useIpqcScan).mockReturnValue({
      state: { ...createInitialScanState('self', null), phase: 'complete', historyDiff },
      history: [previous],
    } as ReturnType<typeof useIpqcScan>);
    const html = renderToStaticMarkup(createElement(UiProvider, null,
      createElement(InspectionWorkbench, { heading: 'IP 纯净度检测', subheading: 'IP 纯净度查询与测试' }),
    ));
    const endOfTitle = html.indexOf('</section>', html.indexOf('<h1'));
    expect(endOfTitle).toBeGreaterThan(0);
    const triggerIdx = html.indexOf('class="qc-history-link"');
    expect(triggerIdx).toBeGreaterThan(endOfTitle);
    // 顶部不再铺整行长文案卡，按钮正文只保留轻量「历史对比」，完整摘要挂在 title / aria-label 中
    expect(html).toContain('<span>历史对比</span>');
    expect(html).not.toContain('对比 →');
    for (const text of ['纯净度 72 → 94 分 (+22)', '类型：数据中心/机房 → 骨干网', '新增 WebRTC 额外公网地址', '评分规则已更新']) {
      expect(html).toContain(text);
    }
  });
});
