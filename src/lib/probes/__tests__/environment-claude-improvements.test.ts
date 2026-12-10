import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/claude',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import ChatGptPage, { generateMetadata as generateChatGptMetadata } from '@/app/chatgpt/page';
import ClaudePage, { generateMetadata as generateClaudeMetadata } from '@/app/claude/page';
import GeminiPage, { generateMetadata as generateGeminiMetadata } from '@/app/gemini/page';
import { AiEnvironmentMatrix } from '@/components/inspector/AiEnvironmentMatrix';
import {
  CHINESE_SIGNALS_NEUTRAL_NOTE,
  ChineseEnvSignalsCard,
} from '@/components/inspector/ChineseEnvSignalsCard';
import {
  CLAUDE_STATUS_BOUNDARY_NOTE,
  ClaudeStatusCard,
  deriveClaudeStatusView,
  formatStatusTimestamp,
  isValidClaudeStatusPayload,
} from '@/components/inspector/ClaudeStatusCard';
import { UiProvider } from '@/components/layout/ToastProvider';
import { FaqAccordion } from '@/components/ui/FaqAccordion';
import type {
  AiEnvCheckItem,
  ChineseBrowserSignalItem,
  ClaudeServiceStatusPayload,
} from '@/types/ipqc';

function makeClaudeStatusPayload(
  overrides: Partial<ClaudeServiceStatusPayload> = {},
): ClaudeServiceStatusPayload {
  return {
    ok: true,
    sourceUrl: 'https://status.claude.com',
    fetchedAt: '2026-12-10T12:00:00.000Z',
    officialUpdatedAt: '2026-12-10T11:55:00.000Z',
    indicator: 'none',
    description: 'All Systems Operational',
    components: [
      {
        id: 'c1',
        name: 'claude.ai',
        status: 'operational',
        statusLabel: '正常',
        knownStatus: true,
        updatedAt: '2026-12-10T11:55:00.000Z',
        group: false,
      },
      {
        id: 'c2',
        name: 'Claude API (api.anthropic.com)',
        status: 'operational',
        statusLabel: '正常',
        knownStatus: true,
        updatedAt: '2026-12-10T11:55:00.000Z',
        group: false,
      },
    ],
    incidents: [],
    maintenances: [],
    cached: false,
    ...overrides,
  };
}

describe('Claude page four improvements: UI, SSR, status card, browser signals, and FAQ', () => {
  it('2.1 UI & SSR: AiEnvironmentMatrix renders 比对依据 + FAQ anchor, and /claude SSR has #faq, #faq-claude-code-timezone, and corrected FAQ copy', async () => {
    const checks: AiEnvCheckItem[] = [
      {
        key: 'locale_timezone',
        title: '时区与语言对齐',
        status: 'pass',
        currentValue: 'Asia/Shanghai（中国大陆时区）· ja-JP（时区名不同，当前 UTC 偏移相差不超过 1 小时）',
        recommendedLabel: '比对依据',
        recommendedValue: '出口所在地常用时区 Asia/Tokyo（仅用于比对，无需修改）',
        faqAnchor: {
          id: 'faq-claude-code-timezone',
          label: '查看常见问题「Claude Code 与时区的报道」',
        },
        detail:
          '时区名不同，当前 UTC 偏移相差不超过 1 小时。 当前浏览器时区属于中国大陆时区，网页可以读到这个值。是不是大陆时区本身不扣分；时区和出口所在地时差超过 1 小时的，照常扣 3 分（和语言合计最多扣 5 分）。相关公开报道的背景见常见问题「Claude Code 与时区的报道」。',
      },
    ];

    const matrixHtml = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks,
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'locale_timezone',
      }),
    );

    expect(matrixHtml).toContain('比对依据：');
    expect(matrixHtml).not.toContain('建议：');
    expect(matrixHtml).toContain('出口所在地常用时区 Asia/Tokyo（仅用于比对，无需修改）');
    expect(matrixHtml).toContain('href="#faq-claude-code-timezone"');
    expect(matrixHtml).toContain('查看常见问题「Claude Code 与时区的报道」');

    // /claude SSR HTML & metadata & JSON-LD checks
    const [claudeEl, claudeMeta, chatgptEl, geminiEl] = await Promise.all([
      ClaudePage({ searchParams: Promise.resolve({}) }),
      generateClaudeMetadata({ searchParams: Promise.resolve({}) }),
      ChatGptPage({ searchParams: Promise.resolve({}) }),
      GeminiPage({ searchParams: Promise.resolve({}) }),
    ]);

    const claudeHtml = renderToStaticMarkup(React.createElement(UiProvider, null, claudeEl));
    const chatgptHtml = renderToStaticMarkup(React.createElement(UiProvider, null, chatgptEl));
    const geminiHtml = renderToStaticMarkup(React.createElement(UiProvider, null, geminiEl));

    // FAQ 容器 #faq 与 #faq-claude-code-timezone 锚点存在
    expect(claudeHtml).toContain('id="faq"');
    expect(claudeHtml).toContain('id="faq-claude-code-timezone"');
    expect(chatgptHtml).toContain('id="faq"');
    expect(geminiHtml).toContain('id="faq"');

    // FAQ 更正：第 96 行语言扣分条件 + 方法论页口径 + 2.5 删除「处理干净」
    expect(claudeHtml).toContain('首选语言和出口地区的常用语言不一致时扣 2 分');
    expect(claudeHtml).toContain('国内 STUN 直连分流仅作客观提示（0 扣分），口径说明见方法论页');
    expect(claudeHtml).not.toContain('中文浏览器语言（-2 分）');
    expect(claudeHtml).not.toContain('逐项把严重告警项先处理干净');

    // #faq-claude-code-timezone 来源与红线：不含具体版本号、触发条件与字符替换细节
    expect(claudeHtml).toContain('听说 Claude Code 会根据 Asia/Shanghai 时区做特殊处理');
    expect(claudeHtml).toContain('截至 2026-12，Claude Code 官方更新日志里没有找到相关记载');
    // 时区口径：大陆时区本身不扣分，但时差超过 1 小时的 3 分照常算，不能笼统说"不据此扣分"
    expect(claudeHtml).toContain('本页不会因为浏览器用的是大陆时区就扣分');
    expect(claudeHtml).toContain('照常按公开规则扣 3 分（和语言合计最多扣 5 分）');
    expect(claudeHtml).not.toContain('不据此扣分');
    expect(claudeHtml).not.toMatch(/2\.1\.91|2\.1\.197|2\.1\.341|ANTHROPIC_BASE_URL|撇号/);

    // #faq-dual-isp：只讲口径和怎么分辨，不点名运营商、不说"最适合 / 能用"、不承诺平台认可
    expect(claudeHtml).toContain('id="faq-dual-isp"');
    const dualIspStart = claudeHtml.indexOf('id="faq-dual-isp"');
    const dualIspHtml = claudeHtml.slice(dualIspStart, claudeHtml.indexOf('id="', dualIspStart + 20));
    expect(dualIspHtml).toContain('常说的「双 ISP」是什么？怎么分辨「伪双 ISP」？');
    expect(dualIspHtml).toContain('本站无法确认 Claude 或其他平台实际参考哪些数据，「双 ISP」本身不加分');
    expect(dualIspHtml).toContain('登记信息查不到或证据不足时，页面不写任何双 ISP 字样');
    expect(dualIspHtml).not.toMatch(/AT&(amp;)?T|Verizon|Comcast|最适合|最好|能用|推荐购买/);

    const claudePageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'claude', 'page.tsx'),
      'utf8',
    );
    expect(claudePageSrc).toContain(
      'https://the-decoder.com/hidden-code-in-claude-code-secretly-flagged-chinese-users/',
    );
    expect(claudePageSrc).toContain('https://aiweekly.co/node/4924');
    expect(claudePageSrc).toContain(
      'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md',
    );
    expect(claudePageSrc).toContain("updatedAt: '2026-12'");

    // 2.4 SSR & SEO 验收：首屏 HTML、metadata、JSON-LD 里都没有实时事故内容，也没有写死的「正常」状态卡
    expect(claudeHtml).not.toContain('data-claude-status-card');
    expect(claudeHtml).not.toContain('Claude 官方状态：正常');
    expect(JSON.stringify(claudeMeta)).not.toContain('Claude 官方状态');
    expect(chatgptHtml).not.toContain('data-claude-status-card');
    expect(geminiHtml).not.toContain('data-claude-status-card');

    // /chatgpt 与 /gemini 绝不挂载也不请求 /api/claude-status（源码显式隔离守卫）
    const workbenchSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'inspector', 'AiPlatformWorkbenches.tsx'),
      'utf8',
    );
    expect(workbenchSrc).toContain("mounted && platform === 'claude' ? <ClaudeStatusCard /> : null");
    await Promise.all([
      generateChatGptMetadata({ searchParams: Promise.resolve({}) }),
      generateGeminiMetadata({ searchParams: Promise.resolve({}) }),
    ]);
  });

  it('2.2 ChineseEnvSignalsCard (Plan C): defaults to collapsed, renders 3 states distinctly when opened, and never shows scores/tiers or Claude', () => {
    const sampleSignals: ChineseBrowserSignalItem[] = [
      {
        id: 'chinese_fonts',
        label: '候选中文字体',
        state: 'matched',
        summary: '候选中文字体匹配 2 项（PingFang SC、Hiragino Sans GB）',
        detail: 'Canvas 测宽匹配明细',
        method: 'Canvas measureText',
      },
      {
        id: 'speech_voices',
        label: '浏览器语音列表',
        state: 'unavailable',
        summary: '接口未读到（浏览器未暴露语音列表）',
        detail: '未返回语音列表',
        method: 'window.speechSynthesis.getVoices()',
      },
      {
        id: 'currency_format',
        label: '本机货币格式样例',
        state: 'not_matched',
        summary: '本机格式样例：100 CNY 显示为「CN¥100.00」，100 USD 显示为「$100.00」',
        detail: '未发现中文区域常见币种格式',
        method: 'Intl.NumberFormat',
      },
      {
        id: 'flag_emoji',
        label: '国旗 Emoji 字形宽度推测',
        state: 'not_matched',
        summary: '按字形宽度推测，可显示为彩色国旗字形',
        detail: '宽度接近',
        method: 'Canvas Emoji 宽度比对',
      },
    ];

    // 默认折叠（方案 C）
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(ChineseEnvSignalsCard, { signals: sampleSignals }),
    );
    expect(collapsedHtml).toContain('网页能读到的本机信号');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain(CHINESE_SIGNALS_NEUTRAL_NOTE);

    // 展开态：区分三态、含统一中立说明、不含评分/分档、不含 Claude
    const openHtml = renderToStaticMarkup(
      React.createElement(ChineseEnvSignalsCard, { signals: sampleSignals, defaultOpen: true }),
    );
    expect(openHtml).toContain(CHINESE_SIGNALS_NEUTRAL_NOTE);
    expect(openHtml).toContain('已读到信号');
    expect(openHtml).toContain('接口未读到');
    expect(openHtml).toContain('未发现匹配');
    expect(openHtml).not.toMatch(/claude/i);
    expect(openHtml).not.toMatch(/中国用户评分|卸载|改成英文/);
  });

  it('2.4 ClaudeStatusCard: handles operational, API-only partial_outage, incident-without-title, maintenance, unknown component/status, and fetch failure without misreporting outage', () => {
    // 1. 全部已知且正常（验证服务端返回 API 路径时自动规范化为官方状态网页外链）
    const normalPayload = makeClaudeStatusPayload({
      sourceUrl: 'https://status.claude.com/api/v2/summary.json',
    });
    expect(isValidClaudeStatusPayload(normalPayload)).toBe(true);
    expect(isValidClaudeStatusPayload({ ok: true })).toBe(false);
    expect(isValidClaudeStatusPayload(null)).toBe(false);

    const normalView = deriveClaudeStatusView(normalPayload, false);
    expect(normalView.tone).toBe('ok');
    expect(normalView.headline).toBe('Claude 官方状态：正常');
    expect(normalView.autoExpand).toBe(false);
    expect(normalView.sourceUrl).toBe('https://status.claude.com');

    const normalHtml = renderToStaticMarkup(
      React.createElement(ClaudeStatusCard, {
        initialPayload: normalPayload,
        disableAutoFetch: true,
      }),
    );
    expect(normalHtml).toContain('data-nosnippet');
    expect(normalHtml).toContain('Claude 官方状态：正常');
    expect(normalHtml).toContain(CLAUDE_STATUS_BOUNDARY_NOTE);
    expect(normalHtml).toContain('本站获取时间：');
    expect(normalHtml).toContain('官方更新时间：');
    expect(normalHtml).toContain('href="https://status.claude.com"');
    expect(normalHtml).not.toContain('/api/v2/summary.json');

    // 时间格式化含日期与时区
    const ts = formatStatusTimestamp('2026-12-10T12:00:00.000Z', 'Asia/Shanghai');
    expect(ts).toContain('2026-12-10');
    expect(ts).toMatch(/UTC\+0?8/);

    // 2. 只有 API 部分故障 -> 点名具体组件，不笼统写「Claude 故障」
    const apiOutagePayload = makeClaudeStatusPayload({
      indicator: 'minor',
      components: [
        {
          id: 'c1',
          name: 'claude.ai',
          status: 'operational',
          statusLabel: '正常',
          knownStatus: true,
          updatedAt: '2026-12-10T11:55:00.000Z',
          group: false,
        },
        {
          id: 'c2',
          name: 'Claude API (api.anthropic.com)',
          status: 'partial_outage',
          statusLabel: '部分故障',
          knownStatus: true,
          updatedAt: '2026-12-10T11:55:00.000Z',
          group: false,
        },
      ],
      incidents: [
        {
          id: 'inc-1',
          name: 'Elevated errors on Claude API',
          status: 'investigating',
          impact: 'minor',
          shortlink: 'https://stspg.io/abc123',
          updatedAt: '2026-12-10T11:56:00.000Z',
          startedAt: '2026-12-10T11:50:00.000Z',
        },
      ],
    });
    const apiOutageView = deriveClaudeStatusView(apiOutagePayload, false);
    expect(apiOutageView.tone).toBe('bad');
    expect(apiOutageView.headline).toBe('Claude API (api.anthropic.com) 部分故障');
    expect(apiOutageView.headline).not.toBe('Claude 故障');
    expect(apiOutageView.autoExpand).toBe(true);

    const apiOutageHtml = renderToStaticMarkup(
      React.createElement(ClaudeStatusCard, {
        initialPayload: apiOutagePayload,
        disableAutoFetch: true,
      }),
    );
    expect(apiOutageHtml).toContain('Claude API (api.anthropic.com) 部分故障');
    // 事故标题保留英文原文 + 官方外链，不做机翻
    expect(apiOutageHtml).toContain('Elevated errors on Claude API');
    expect(apiOutageHtml).toContain('https://stspg.io/abc123');

    // 3. 组件异常但没有事故标题（incidents 为空或 name 为 null）-> 照常展示
    const noTitlePayload = makeClaudeStatusPayload({
      components: [
        {
          id: 'c3',
          name: 'Claude Code',
          status: 'degraded_performance',
          statusLabel: '性能下降',
          knownStatus: true,
          updatedAt: '2026-12-10T11:55:00.000Z',
          group: false,
        },
      ],
      incidents: [
        {
          id: 'inc-empty',
          name: null,
          status: 'investigating',
          impact: 'minor',
          shortlink: null,
          updatedAt: null,
          startedAt: null,
        },
      ],
    });
    const noTitleView = deriveClaudeStatusView(noTitlePayload, false);
    expect(noTitleView.tone).toBe('warn');
    expect(noTitleView.headline).toBe('Claude Code 性能下降');

    // 4. 维护中 -> 单独标「维护中」
    const maintPayload = makeClaudeStatusPayload({
      components: [
        {
          id: 'c4',
          name: 'Claude Console',
          status: 'under_maintenance',
          statusLabel: '维护中',
          knownStatus: true,
          updatedAt: '2026-12-10T11:55:00.000Z',
          group: false,
        },
      ],
    });
    const maintView = deriveClaudeStatusView(maintPayload, false);
    expect(maintView.badgeLabel).toBe('维护中');
    expect(maintView.headline).toContain('Claude Console 维护中');

    // 5. 遇到不认识的组件或状态值 -> 原文展示，不报错不隐藏，不误报「正常」
    const unknownStatusPayload = makeClaudeStatusPayload({
      components: [
        {
          id: 'c-new',
          name: 'Claude Experimental Feature',
          status: 'custom_mystery_state',
          statusLabel: 'custom_mystery_state',
          knownStatus: false,
          updatedAt: '2026-12-10T11:55:00.000Z',
          group: false,
        },
      ],
    });
    const unknownView = deriveClaudeStatusView(unknownStatusPayload, false);
    expect(unknownView.headline).not.toBe('Claude 官方状态：正常');
    expect(unknownView.headline).toContain('Claude Experimental Feature');
    expect(unknownView.headline).toContain('custom_mystery_state');
    const unknownHtml = renderToStaticMarkup(
      React.createElement(ClaudeStatusCard, {
        initialPayload: unknownStatusPayload,
        disableAutoFetch: true,
      }),
    );
    expect(unknownHtml).toContain('Claude Experimental Feature');
    expect(unknownHtml).toContain('custom_mystery_state');

    // 6. 获取失败（超时 / 429 / 非 JSON / ok:false）-> 「官方状态暂时无法获取」+ 外链，绝不显示成故障
    const failedPayload = makeClaudeStatusPayload({
      ok: false,
      components: [],
      error: 'timeout',
    });
    const failedView = deriveClaudeStatusView(failedPayload, false);
    expect(failedView.isUnavailable).toBe(true);
    expect(failedView.tone).toBe('neutral');
    expect(failedView.headline).toBe('官方状态暂时无法获取');
    expect(failedView.headline).not.toContain('故障');
    const failedHtml = renderToStaticMarkup(
      React.createElement(ClaudeStatusCard, {
        initialPayload: failedPayload,
        disableAutoFetch: true,
      }),
    );
    expect(failedHtml).toContain('官方状态暂时无法获取');
    expect(failedHtml).toContain('https://status.claude.com');
  });

  it('FaqAccordion renders item id, plain text answer, and reveals sources links + updatedAt when opened by id', () => {
    const items = [
      {
        id: 'faq-first',
        q: '第一个问题',
        a: '第一段纯文本',
      },
      {
        id: 'faq-test-anchor',
        q: '测试问题',
        a: '纯文本回答内容',
        sources: [{ label: '官方日志', url: 'https://example.com/changelog' }],
        updatedAt: '2026-12',
      },
    ];

    const collapsedHtml = renderToStaticMarkup(
      React.createElement(FaqAccordion, { items }),
    );
    expect(collapsedHtml).toContain('id="faq-test-anchor"');
    expect(collapsedHtml).toContain('纯文本回答内容');
    expect(collapsedHtml).not.toContain('https://example.com/changelog');

    const openedByIdHtml = renderToStaticMarkup(
      React.createElement(FaqAccordion, {
        defaultOpenId: 'faq-test-anchor',
        items,
      }),
    );
    expect(openedByIdHtml).toContain('id="faq-test-anchor"');
    expect(openedByIdHtml).toContain('纯文本回答内容');
    expect(openedByIdHtml).toContain('href="https://example.com/changelog"');
    expect(openedByIdHtml).toContain('更新日期：2026-12');
  });
});
