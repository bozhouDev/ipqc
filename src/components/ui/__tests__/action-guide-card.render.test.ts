import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActionGuideCard, ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import {
  buildApiBlockedActionGuide,
  buildCliMismatchActionGuide,
  buildClockContradictionActionGuide,
  buildDnsActionGuide,
  buildEnCliMismatchActionGuide,
  buildEnClockContradictionActionGuide,
  buildEnDnsActionGuide,
  buildEnGeolocationActionGuide,
  buildEnIpv6ActionGuide,
  buildEnPlatformMismatchActionGuide,
  buildEnWebRtcActionGuide,
  buildExitReputationActionGuide,
  buildGeolocationActionGuide,
  buildIpv6ActionGuide,
  buildPlatformMismatchActionGuide,
  buildRegionUnsupportedActionGuide,
  buildSplitRoutingActionGuide,
  buildWebdriverActionGuide,
  buildWebRtcActionGuide,
} from '@/lib/probes/action-guides';

const FORBIDDEN_ZH_RE =
  /能用|保证不封|保活|必过|露馅|真实出口|规则配置|绕过|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box|小火箭|ANTHROPIC_BASE_URL|转为通过|变为通过|显示通过/i;
const CJK_RE = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

describe('ActionGuideCard & action-guides', () => {
  it('renders DNS guide with clear ON/OFF branches, path breadcrumbs, copyable settings URL, tip, and verify strip', () => {
    const html = renderToStaticMarkup(
      React.createElement(ActionGuideCard, {
        guide: buildDnsActionGuide('all_cn'),
        observed: '域名解析全部经过中国大陆 DNS 服务商（中国电信 DNS、中国联通 DNS）',
        whenToCare: '出口位于海外但所有测试域名仍走国内运营商 DNS 时。',
      }),
    );

    expect(html).toContain('怎么处理 · 分步指引');
    expect(html).toContain('开启 + 选自定义');
    expect(html).toContain('情况 1：浏览器直接改（先试）');
    expect(html).toContain('情况 2：系统已接管 / 打不开网页');
    expect(html).toContain('chrome://settings/security');
    expect(html).toContain('使用安全 DNS');
    expect(html).toContain('复制');
    expect(html).toContain('怎么算修好');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('ActionGuideTrigger renders only a compact trigger button on the main page without bloating initial HTML', () => {
    const html = renderToStaticMarkup(
      React.createElement(ActionGuideTrigger, {
        title: '测试域名全部经过受限地区 DNS 解析器',
        guide: buildDnsActionGuide('all_cn'),
        delta: -24,
        tone: 'bad',
      }),
    );
    expect(html).toContain('怎么改？看步骤');
    expect(html).toContain('1 分钟');
    // 弹窗未打开时，完整步骤列表不应占主页面 DOM 高度
    expect(html).not.toContain('chrome://settings/security');

    const enHtml = renderToStaticMarkup(
      React.createElement(ActionGuideTrigger, {
        title: 'All probe domains resolved via a restricted-region DNS resolver',
        guide: buildEnDnsActionGuide('all_cn'),
        delta: -24,
        tone: 'bad',
        locale: 'en',
      }),
    );
    expect(enHtml).toContain('How to fix');
    expect(enHtml).not.toMatch(CJK_RE);
  });

  it('all Chinese action guides comply with site redlines and provide non-empty steps and verify criteria', () => {
    const guides = [
      buildDnsActionGuide('all_cn'),
      buildDnsActionGuide('mixed_split'),
      buildDnsActionGuide('cross_region'),
      buildWebRtcActionGuide('global_leak'),
      buildWebRtcActionGuide('domestic_unproven'),
      buildIpv6ActionGuide(),
      buildCliMismatchActionGuide(),
      buildClockContradictionActionGuide(),
      buildGeolocationActionGuide(),
      buildPlatformMismatchActionGuide(),
      buildWebdriverActionGuide(),
      buildSplitRoutingActionGuide('Claude', 'cross_country'),
      buildSplitRoutingActionGuide('Claude', 'same_country'),
      buildRegionUnsupportedActionGuide('Claude', false),
      buildRegionUnsupportedActionGuide('Gemini', true),
      buildApiBlockedActionGuide('Claude'),
      buildExitReputationActionGuide('tor'),
      buildExitReputationActionGuide('blacklist'),
      buildExitReputationActionGuide('vpn'),
      buildExitReputationActionGuide('neighbor'),
      buildExitReputationActionGuide('datacenter'),
      buildExitReputationActionGuide('hopping'),
      buildExitReputationActionGuide('broadcast'),
    ];

    for (const guide of guides) {
      expect(guide.branches.length).toBeGreaterThan(0);
      expect(guide.doneWhen.length).toBeGreaterThan(5);
      for (const b of guide.branches) {
        expect(b.steps.length).toBeGreaterThan(0);
      }
      const serialized = JSON.stringify(guide);
      expect(serialized).not.toMatch(FORBIDDEN_ZH_RE);
    }
  });

  it('all English action guides render cleanly with zero CJK characters', () => {
    const enGuides = [
      buildEnDnsActionGuide('all_cn'),
      buildEnDnsActionGuide('mixed_split'),
      buildEnDnsActionGuide('cross_region'),
      buildEnWebRtcActionGuide(),
      buildEnIpv6ActionGuide(),
      buildEnCliMismatchActionGuide(),
      buildEnClockContradictionActionGuide(),
      buildEnGeolocationActionGuide(),
      buildEnPlatformMismatchActionGuide(),
    ];

    for (const guide of enGuides) {
      const html = renderToStaticMarkup(
        React.createElement(ActionGuideCard, {
          guide,
          locale: 'en',
          observed: 'Observed sample',
          whenToCare: 'Relevant scenario',
        }),
      );
      expect(html).toContain('Step-by-step fix');
      expect(html).toContain('Done when');
      expect(html).not.toMatch(CJK_RE);
      expect(JSON.stringify(guide)).not.toMatch(CJK_RE);
    }
  });
});
