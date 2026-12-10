import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/methodology',
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

import MethodologyPage, { metadata as methodologyMetadata } from '@/app/methodology/page';
import PrivacyPage, { metadata as privacyMetadata } from '@/app/privacy/page';
import { TransparencySections } from '@/components/methodology/TransparencySections';

const OWNED_FILES = [
  path.join(process.cwd(), 'src', 'app', 'privacy', 'page.tsx'),
  path.join(process.cwd(), 'src', 'app', 'methodology', 'page.tsx'),
  path.join(process.cwd(), 'src', 'components', 'methodology', 'TransparencySections.tsx'),
  path.join(process.cwd(), 'src', 'components', 'methodology', 'LiveDatasetStatus.tsx'),
];

const COMPETITOR_RE =
  /ippure|ipok|net\.coffee|ipfinal|scamalytics|ipinfo|ipdata|ping0|ipqs|ipqualityscore|ip2proxy|ip2location/i;

const FORBIDDEN_COPY_RES: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: 'version-tag', re: /v1\.\d|ai-v\d/i },
  { name: 'seo-forbidden-promises', re: /能用|保证不封|保活/ },
  { name: 'competitor-names', re: COMPETITOR_RE },
  { name: 'status-1440-claim', re: /1440/ },
  { name: 'webrtc-overclaim', re: /不影响海外站点视图|使用海外 STUN 的网站读不到/ },
  {
    name: 'evasion-advice',
    re: /建议把系统时区改成|把浏览器语言改成英文|卸载中文字体|确认该项转为通过|调整到通过为止/,
  },
  { name: 'identity-fearmonger', re: /你会被 Claude 识别为中国用户|可能导致封号|你可以放心使用/ },
  { name: 'claude-code-version-leak', re: /2\.1\.91|2\.1\.197/ },
  { name: 'probe-as-fact', re: /你的系统是中文|系统货币是人民币/ },
  { name: 'privacy-conflict', re: /不向第三方共享用户数据|也不向第三方出售或共享用户数据/ },
];

describe('Policy & Methodology docs compliance and SSR rendering', () => {
  it('all owned files pass red-line copy, zero-competitor, and SEO compliance checks', () => {
    for (const filePath of OWNED_FILES) {
      const content = fs.readFileSync(filePath, 'utf8');
      const rel = path.relative(process.cwd(), filePath);
      for (const rule of FORBIDDEN_COPY_RES) {
        expect(content, `${rel} violated ${rule.name}`).not.toMatch(rule.re);
      }
    }
  });

  it('PrivacyPage renders clean SSR HTML with reconciled data flows, 72h shared expiry, and Claude status boundary', () => {
    expect(privacyMetadata.alternates?.canonical).toBe('/privacy');
    const html = renderToStaticMarkup(React.createElement(PrivacyPage));

    // Eliminated conflict & clear core commitment
    expect(html).toContain('绝不出售用户数据');
    expect(html).toContain('共享人数');
    expect(html).toContain('ipquery');
    expect(html).toContain('proxycheck');
    expect(html).toContain('ipapi.is');

    // Three data flows & shared 72h expiry
    expect(html).toContain('访客自查与指定 IP 查询');
    expect(html).toContain('最长 72 小时');
    expect(html).toContain('不累加续期');
    expect(html).toContain('用户主动提交的反馈 / 纠错');
    expect(html).toContain('不发给第三方');
    expect(html).toContain('自有库采集观测');
    expect(html).toContain('不依赖也不记录任何用户查询流量');

    // Claude official status server-side fetch boundary
    expect(html).toContain('status.claude.com/api/v2/summary.json');
    expect(html).toContain('/api/claude-status');
    expect(html).toContain('绝不转发访客 IP');

    // Browser local-only signals promise preserved
    expect(html).toContain('系统时区');
    expect(html).toContain('候选中文字体');
    expect(html).toContain('浏览器语音列表');
    expect(html).toContain('货币格式样例');
    expect(html).toContain('100% 本地处理');
    expect(html).not.toMatch(COMPETITOR_RE);
  });

  it('MethodologyPage and TransparencySections render all Plan A K7 and Plan B Batch 1-3 disclosures cleanly', () => {
    expect(methodologyMetadata.alternates?.canonical).toBe('/methodology');
    const sectionHtml = renderToStaticMarkup(React.createElement(TransparencySections));
    const pageHtml = renderToStaticMarkup(React.createElement(MethodologyPage));

    // Ensure TransparencySections is mounted in MethodologyPage
    expect(pageHtml).toContain('id="ai-boundary-details"');
    expect(pageHtml).toContain('id="webrtc-stun"');
    expect(pageHtml).toContain('id="locale-browser-signals"');
    expect(pageHtml).toContain('id="claude-status-source"');
    expect(pageHtml).toContain('id="external-sources"');
    expect(pageHtml).toContain('id="anonymous-network-display"');
    expect(pageHtml).toContain('id="avastel-type-refinement"');
    expect(pageHtml).toContain('id="own-library"');

    // 1. WebRTC domestic STUN & 6 boundary cases
    expect(sectionHtml).toContain('Google、Cloudflare');
    expect(sectionHtml).toContain('Bilibili、小米、芒果 TV');
    expect(sectionHtml).toContain('有的检测工具');
    expect(sectionHtml).toContain('国外节点无返回，无法对照');
    expect(sectionHtml).toContain('本次尚无可比对的 HTTP 出口地址');
    expect(sectionHtml).toContain('出口在中国大陆，不做国内外分流比对');
    expect(sectionHtml).toContain('协议族不同，未直接比对');
    expect(sectionHtml).toContain('浏览器已禁用 WebRTC');

    // 2. Mainland timezone neutral labeling & 4 browser signals
    expect(sectionHtml).toContain('Etc/GMT-8');
    expect(sectionHtml).toContain('中国大陆时区');
    expect(sectionHtml).toContain('比对依据');
    expect(sectionHtml).toContain('Canvas 2D');
    expect(sectionHtml).toContain('100 CNY');
    expect(sectionHtml).toContain('国旗 Emoji');
    expect(sectionHtml).toContain('接口未读到');
    expect(sectionHtml).toContain('读到了但候选里未发现');
    expect(sectionHtml).toContain('读到了且发现');
    expect(sectionHtml).toContain('不出总分');

    // 3. Claude official service status
    expect(sectionHtml).toContain('status.claude.com/api/v2/summary.json');
    expect(sectionHtml).toContain('单个持续运行的实例，每 60 秒最多向上游发起一次请求');
    expect(sectionHtml).toContain('60 秒错误冷却');
    expect(sectionHtml).toContain('官方状态暂时无法获取');
    expect(sectionHtml).toContain('官方状态正常仅代表服务端当前没有已知故障');

    // 4. External source compliance & proxycheck mapping + 3 VPN labels
    expect(sectionHtml).toContain('已彻底停用');
    expect(sectionHtml).toContain('ipapi.is');
    expect(sectionHtml).toContain('外部来源标注的 VPN');
    expect(sectionHtml).toContain('VPN 服务器入口');
    expect(sectionHtml).toContain('已验证的 VPN 出口');
    expect(sectionHtml).toContain('VPN/机房类泛标');
    expect(sectionHtml).toContain('首月不计分');
    expect(sectionHtml).toContain('risk 分值');
    expect(sectionHtml).toContain('自上游观测时间起最长 72 小时');

    // 5. Anonymous network rows & 4 states
    expect(sectionHtml).toContain('本站名单');
    expect(sectionHtml).toContain('外部来源');
    expect(sectionHtml).toContain('查完未命中');
    expect(sectionHtml).toContain('使用缓存');
    expect(sectionHtml).toContain('按策略跳过');
    expect(sectionHtml).toContain('本次不可用');
    expect(sectionHtml).toContain('今日额度已用完');
    expect(sectionHtml).toContain('未发现 Tor / VPN / 代理');
    expect(sectionHtml).toContain('部分来源本次未查询');

    // 6. avastel 1d & D3 classification refinements
    expect(sectionHtml).toContain('avastel 1 天');
    expect(sectionHtml).toContain('最近 7 天并集');
    expect(sectionHtml).toContain('上游快照日期');
    expect(sectionHtml).toContain('住宅代理的出口可能同时存在正常家庭用户');
    expect(sectionHtml).toContain('运营商网络 · 未确认家宽');
    expect(sectionHtml).toContain('Internet Utilities NA LLC');
    expect(sectionHtml).toContain('运营商网络 · 疑似转租');

    // 7. Own-library isolation & expiry rules
    expect(sectionHtml).toContain('商业源绝不回写自有库');
    expect(sectionHtml).toContain('/v1/whoami');
    expect(sectionHtml).toContain('绝不自动扩散');
    expect(sectionHtml).toContain('/24');
    expect(sectionHtml).toContain('/64');
    expect(sectionHtml).toContain('7 天');
    expect(sectionHtml).toContain('14 天');
    expect(sectionHtml).toContain('30 天');
    expect(sectionHtml).toContain('60 天');
    expect(sectionHtml).toContain('待复核');

    // Rendered HTML must also pass every red-line rule
    for (const rule of FORBIDDEN_COPY_RES) {
      expect(sectionHtml, `rendered TransparencySections violated ${rule.name}`).not.toMatch(rule.re);
    }
  });
});
