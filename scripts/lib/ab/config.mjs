/**
 * IPQC AB 实验机器可读指标配置与预注册校验（对应 v5 方案第三、四、七节）。
 * 纯 ESM、零外部依赖。
 */

export const SCHEMA_VERSION = 'ab-v5.1';
export const QUERY_VERSION = 'umami-3.5.1-eq-v3';

/** 已知核心实验必须保留的全部必要保护项 ID（防止注册表删除保护项绕过非劣检验，回应 P0-R2-07） */
export const CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT = {
  home_mobile: [
    'home_live_complete',
    'outbound_tool_finished',
    'residential_tool_ready',
    'connectivity_pack_import',
    'home_scan_error',
  ],
  claude_desktop: [
    'claude_live_complete',
    'claude_manual_error_matcher',
    'claude_scan_error',
  ],
  ipsteady_promo: [
    'promo_post_tool_engagement',
    'promo_post_scan_error',
  ],
};

/** 源码 entry-trial.ts 中自动附着 experiment/arm 的 17 个白名单事件 */
export const RELATED_EVENTS = [
  'scan_result',
  'scan_error',
  'ai_nav_click',
  'home_task_click',
  'tool_result',
  'connectivity_pack_import',
  'workbench_tab_switch',
  'cli_cmd_copy',
  'cli_linkage_result',
  'exit_terminal_click',
  'error_matcher_run',
  'availability_details',
  'panel_view',
  'promo_view',
  'promo_click',
  'retest_click',
  'share_modal_open',
];

/** 全部可采集实验事件全集（18 个 = experiment_enter + 17 个自动附着事件） */
export const REQUIRED_EXPERIMENT_EVENTS = ['experiment_enter', ...RELATED_EVENTS];

/** Phase 3 增长与大盘切片扩展事件集 */
export const GROWTH_EXTRA_EVENTS = [
  'scan_completed',
  'scan_first_paint',
  'bookmark_banner_action',
  'share_export',
  'share_modal_open',
  'card_copy',
  'tool_summary_copy',
  'feedback_submit',
  'retest_click',
];

export const ALLOWED_UMAMI_HOST = 'stats.bozhouai.com';
export const ALLOWED_UMAMI_ORIGIN = `https://${ALLOWED_UMAMI_HOST}`;
export const DEFAULT_UMAMI_URL = ALLOWED_UMAMI_ORIGIN;
export const DEFAULT_UMAMI_WEBSITE_ID = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
export const ALLOWED_UMAMI_WEBSITE_IDS = [DEFAULT_UMAMI_WEBSITE_ID];

/**
 * 按当前激活实验清单按需汇总必需事件集（避免把尚未启用的实验事件无谓纳入 3h 预算，回应第五节预算审查）。
 * 当前 2 个实验（home_mobile + claude_desktop）仅拉取 14 个必需事件，150 请求预算留足余量；
 * 仅当 ipsteady_promo 注册进激活清单时才纳入 promo_view / promo_click。
 */
export function collectRequiredEventsForSpecs(specs) {
  const events = new Set(['experiment_enter']);
  const addPredicate = (pred) => {
    if (!pred) return;
    if (Array.isArray(pred.anyOf)) {
      for (const sub of pred.anyOf) addPredicate(sub);
      return;
    }
    if (pred.eventName) events.add(pred.eventName);
  };
  for (const spec of specs ?? []) {
    for (const chk of spec.attachmentChecks ?? []) {
      if (chk?.eventName) events.add(chk.eventName);
    }
    for (const name of spec.expectedCoreEvents ?? []) {
      if (name) events.add(name);
    }
    for (const m of spec.fastSignals ?? []) addPredicate(m?.successPredicate);
    addPredicate(spec.primary?.successPredicate);
    for (const m of spec.secondary ?? []) addPredicate(m?.successPredicate);
    for (const m of spec.guardrails ?? []) addPredicate(m?.successPredicate);
    for (const m of spec.diagnostics ?? []) addPredicate(m?.successPredicate);
  }
  return [...events];
}

/**
 * 机器可读的实验指标注册规范（默认探索批次，正式批次需新建 runId 与 confirmatory 预注册）。
 */
export const DEFAULT_EXPERIMENT_SPECS = [
  {
    id: 'home_mobile',
    name: '手机首页加 Claude 直达入口',
    experimentKey: 'home_mobile_ab',
    runId: 'legacy-v1-exploratory',
    runType: 'exploratory',
    cohortScope: '2026-12-legacy-v1',
    identityStatus: 'UNVERIFIED',
    aaGatePassed: false,
    variantRatio: 0.5,
    interimKillCalibrated: false,
    decisionEnabled: false,
    canShip: false,
    canStatisticalKill: false,
    surface: '中文首页 /（<768px 自检）',
    entryPath: '/',
    t0Iso: '2026-12-20T15:55:00+08:00',
    earliestAssignmentAtIso: '2026-12-20T15:52:07+08:00',
    assignmentTtlHours: 672,
    cacheRetentionDays: 35,
    minDurationHours: 168,
    maxDurationHours: 336,
    targetSamplePerArm: 7515,
    attributionWindowMs: 60 * 60 * 1000,
    expectedCoreEvents: ['scan_result', 'home_task_click', 'ai_nav_click'],
    attachmentChecks: [
      { eventName: 'scan_result', urlPath: '/' },
      { eventName: 'home_task_click', urlPath: '/' },
      { eventName: 'ai_nav_click', urlPath: '/' },
    ],
    fastSignals: [
      {
        id: 'home_result_claude_click',
        label: '新入口直点（home_result）',
        direction: 'higher_is_better',
        denominator: 'entered_sessions',
        decisionRole: 'fast_signal',
        successPredicate: {
          urlPath: '/',
          eventName: 'ai_nav_click',
          where: { from: 'home', to: 'claude', source: 'home_result' },
        },
      },
      {
        id: 'any_home_to_claude_click',
        label: '首页任意入口点进 Claude',
        direction: 'higher_is_better',
        denominator: 'entered_sessions',
        decisionRole: 'fast_signal',
        successPredicate: {
          urlPath: '/',
          eventName: 'ai_nav_click',
          where: { from: 'home', to: 'claude' },
        },
      },
    ],
    primary: {
      id: 'claude_live_complete_60m',
      label: '60m 内到达 /claude 并完成实时检测（live complete）',
      direction: 'higher_is_better',
      denominator: 'matured_entered_sessions',
      nonInferiorityMargin: null,
      minimumBusinessLift: 0.01,
      minimumSamplePerArm: 3900,
      minimumExposureHours: 168,
      baselineRate: 0.0515,
      decisionRole: 'primary',
      successPredicate: {
        urlPath: '/claude',
        eventName: 'scan_result',
        where: { page: 'claude', mode: 'self', source: 'live', result: 'complete' },
      },
    },
    secondary: [
      {
        id: 'claude_cache_display_60m',
        label: '次指标：60m 内 /claude 缓存展示（cache display）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'secondary',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'scan_result',
          where: { page: 'claude', mode: 'self', source: 'cache', result: 'display' },
        },
      },
      {
        id: 'claude_any_report_60m',
        label: '次指标：60m 内 /claude 获得任意报告（live 或 cache）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'secondary',
        successPredicate: {
          anyOf: [
            {
              urlPath: '/claude',
              eventName: 'scan_result',
              where: { page: 'claude', mode: 'self', source: 'live', result: 'complete' },
            },
            {
              urlPath: '/claude',
              eventName: 'scan_result',
              where: { page: 'claude', mode: 'self', source: 'cache', result: 'display' },
            },
          ],
        },
      },
    ],
    guardrails: [
      {
        id: 'home_live_complete',
        label: '首页实时完检率',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.015,
        minimumSamplePerArm: 4948,
        minimumExposureHours: 168,
        baselineRate: 0.9,
        decisionRole: 'required_guardrail',
        successPredicate: {
          urlPath: '/',
          eventName: 'scan_result',
          where: { page: 'home', mode: 'self', source: 'live', result: 'complete' },
        },
      },
      {
        id: 'outbound_tool_finished',
        label: '查分流专项完成率',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.01,
        minimumSamplePerArm: 7515,
        minimumExposureHours: 168,
        baselineRate: 0.065,
        decisionRole: 'required_guardrail',
        successPredicate: {
          eventName: 'tool_result',
          where: { tool: 'ip-outbound-test', state: 'finished' },
        },
      },
      {
        id: 'residential_tool_ready',
        label: '验家宽 ready 率',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.01,
        minimumSamplePerArm: 5200,
        minimumExposureHours: 168,
        baselineRate: 0.043,
        decisionRole: 'required_guardrail',
        successPredicate: {
          eventName: 'tool_result',
          where: { tool: 'residential-ip-check', mode: 'self', state: 'ready' },
        },
      },
      {
        id: 'connectivity_pack_import',
        label: '首页场景包导入率（added > 0）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.01,
        minimumSamplePerArm: 4200,
        minimumExposureHours: 168,
        baselineRate: 0.034,
        decisionRole: 'required_guardrail',
        successPredicate: {
          urlPath: '/',
          eventName: 'connectivity_pack_import',
          where: { added: { gt: 0 } },
        },
      },
      {
        id: 'home_scan_error',
        label: '首页检测报错率（越低越好）',
        direction: 'lower_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.015,
        minimumSamplePerArm: 3900,
        minimumExposureHours: 168,
        baselineRate: 0.015,
        decisionRole: 'required_guardrail',
        successPredicate: {
          eventName: 'scan_error',
          where: { page: 'home', mode: 'self' },
        },
      },
    ],
    diagnostics: [
      {
        id: 'home_outbound_click',
        label: '辅助：首页点「查分流」',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          urlPath: '/',
          eventName: 'home_task_click',
          where: { tool: 'outbound', mode: 'self' },
        },
      },
      {
        id: 'home_residential_click',
        label: '辅助：首页点「验家宽」（受黑名单状态影响）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          urlPath: '/',
          eventName: 'home_task_click',
          where: { tool: 'residential-ip-check', mode: 'self' },
        },
      },
    ],
    manualGates: [
      'UI 回归：360/390px 窄屏布局无遮挡、无横向溢出',
      '切片复核：X 与其他来源、WebView 与普通浏览器、官方状态正常与异常',
    ],
  },
  {
    id: 'claude_desktop',
    name: '电脑端 Claude 页终端核对说明',
    experimentKey: 'claude_desktop_ab',
    runId: 'legacy-v1-exploratory',
    runType: 'exploratory',
    cohortScope: '2026-12-legacy-v1',
    identityStatus: 'UNVERIFIED',
    aaGatePassed: false,
    variantRatio: 0.5,
    interimKillCalibrated: false,
    decisionEnabled: false,
    canShip: false,
    canStatisticalKill: false,
    surface: '中文 /claude（>=768px 自检）',
    entryPath: '/claude',
    t0Iso: '2026-12-20T15:55:00+08:00',
    earliestAssignmentAtIso: '2026-12-20T15:52:07+08:00',
    assignmentTtlHours: 672,
    cacheRetentionDays: 35,
    minDurationHours: 168,
    maxDurationHours: 504,
    targetSamplePerArm: 4948,
    attributionWindowMs: 60 * 60 * 1000,
    expectedCoreEvents: ['scan_result', 'workbench_tab_switch', 'cli_linkage_result'],
    attachmentChecks: [
      { eventName: 'scan_result', urlPath: '/claude' },
      { eventName: 'workbench_tab_switch', urlPath: '/claude' },
      { eventName: 'cli_linkage_result', urlPath: '/claude' },
    ],
    fastSignals: [
      {
        id: 'exit_terminal_click_quick_task',
        label: '快捷任务卡点「核对终端」（source=quick_task，精确口径）',
        direction: 'higher_is_better',
        denominator: 'entered_sessions',
        decisionRole: 'fast_signal',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'exit_terminal_click',
          where: { page: 'claude', source: 'quick_task' },
        },
      },
      {
        id: 'exit_terminal_click_rough',
        label: '终端核对总点击（兼容旧批次，含出口列 exit_column）',
        direction: 'higher_is_better',
        denominator: 'entered_sessions',
        decisionRole: 'fast_signal',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'exit_terminal_click',
          where: { page: 'claude' },
        },
      },
      {
        id: 'workbench_paths_tab_click',
        label: '工作台手动切至多端核对（source=click）',
        direction: 'higher_is_better',
        denominator: 'entered_sessions',
        decisionRole: 'fast_signal',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'workbench_tab_switch',
          where: { page: 'claude', tab: 'paths', source: 'click' },
        },
      },
      {
        id: 'workbench_paths_tab_jump',
        label: '工作台按钮跳转至多端核对（source=jump）',
        direction: 'higher_is_better',
        denominator: 'entered_sessions',
        decisionRole: 'fast_signal',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'workbench_tab_switch',
          where: { page: 'claude', tab: 'paths', source: 'jump' },
        },
      },
      {
        id: 'cli_cmd_copy_workbench',
        label: '中文工作台复制终端命令（source=workbench）',
        direction: 'higher_is_better',
        denominator: 'entered_sessions',
        decisionRole: 'fast_signal',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'cli_cmd_copy',
          where: { page: 'claude', source: 'workbench' },
        },
      },
    ],
    primary: {
      id: 'cli_linkage_workbench_60m',
      label: '60m 内中文工作台收到有效终端回传',
      direction: 'higher_is_better',
      denominator: 'matured_entered_sessions',
      nonInferiorityMargin: null,
      minimumBusinessLift: 0.007,
      minimumSamplePerArm: 3500,
      minimumExposureHours: 168,
      baselineRate: 0.0073,
      decisionRole: 'primary',
      successPredicate: {
        urlPath: '/claude',
        eventName: 'cli_linkage_result',
        where: { page: 'claude', source: 'workbench', kind: ['simple', 'deep'] },
      },
    },
    secondary: [],
    guardrails: [
      {
        id: 'claude_live_complete',
        label: 'Claude 页实时完检率',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.015,
        minimumSamplePerArm: 4948,
        minimumExposureHours: 168,
        baselineRate: 0.9,
        decisionRole: 'required_guardrail',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'scan_result',
          where: { page: 'claude', mode: 'self', source: 'live', result: 'complete' },
        },
      },
      {
        id: 'claude_manual_error_matcher',
        label: '主动报错排查率（manual）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.015,
        minimumSamplePerArm: 3500,
        minimumExposureHours: 168,
        baselineRate: 0.05,
        decisionRole: 'required_guardrail',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'error_matcher_run',
          where: { page: 'claude', lang: 'zh', input_kind: 'manual' },
        },
      },
      {
        id: 'claude_scan_error',
        label: 'Claude 页检测报错率（越低越好）',
        direction: 'lower_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.015,
        minimumSamplePerArm: 3500,
        minimumExposureHours: 168,
        baselineRate: 0.015,
        decisionRole: 'required_guardrail',
        successPredicate: {
          eventName: 'scan_error',
          where: { page: 'claude', mode: 'self' },
        },
      },
    ],
    diagnostics: [
      {
        id: 'availability_details_manual',
        label: '诊断：连接详情主动展开/收起（不含 auto_open）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'availability_details',
          where: { page: 'claude', action: ['open', 'close'] },
        },
      },
      {
        id: 'availability_panel_view',
        label: '诊断：可用性面板曝光（不代表异常提示可见）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          urlPath: '/claude',
          eventName: 'panel_view',
          where: { panel: 'availability' },
        },
      },
    ],
    manualGates: [
      'MANUAL_REGRESSION_REQUIRED：官方异常提示实际可见率与连接详情真实展开/收起可操作性',
      '切片复核：X 与其他来源、WebView 与普通浏览器、官方状态正常与异常',
    ],
  },
  {
    id: 'ipsteady_promo',
    name: 'ipsteady 高分/合格人群策略包对照（50% 价格锚点比价 vs 50% 独享备线升维·问题层常驻响应式基线）',
    experimentKey: 'ipsteady_promo_ab_r004',
    runId: 'r004',
    runType: 'exploratory',
    attributionMode: 'strict',
    triggerMode: 'all_clean_ab',
    cohortScope: '2026-12-promo-r004',
    identityStatus: 'UNVERIFIED',
    aaGatePassed: false,
    variantRatio: 0.5,
    interimKillCalibrated: false,
    decisionEnabled: false,
    canShip: false,
    canStatisticalKill: false,
    surface: '8 个中文页明确合格高分人群（问题层常驻响应式合规基线不入组；高分层全站统一响应式形态，对照价格锚点策略包 vs 独享备线策略包）',
    entryPath: '',
    entryPaths: [
      '/',
      '/claude',
      '/chatgpt',
      '/gemini',
      '/residential-ip-check',
      '/ip-blacklist-check',
      '/native-ip-check',
      '/vps-ip-check',
    ],
    t0Iso: '2026-12-22T17:00:00+08:00',
    earliestAssignmentAtIso: '2026-12-22T17:00:00+08:00',
    assignmentTtlHours: 672,
    cacheRetentionDays: 35,
    minDurationHours: 168,
    maxDurationHours: 336,
    // 探索期观测门槛（按 1.5% -> 2.0% 确证约需 10,795/臂；1,500/臂仅能检验约 +1.52pp 大幅差异，严禁自动宣胜）
    targetSamplePerArm: 1500,
    attributionWindowMs: 3_600_000,
    expectedCoreEvents: ['promo_view'],
    attachmentChecks: [
      { eventName: 'promo_view', armScope: 'both', controlMustBeZero: false },
      { eventName: 'promo_click', armScope: 'both', controlMustBeZero: false },
    ],
    fastSignals: [
      {
        id: 'promo_view_clean_ipsteady',
        label: '高分合格场景 ipsteady 有效曝光率（>=1s 可见，核验两臂曝光对等）',
        direction: 'higher_is_better',
        denominator: 'entered_sessions',
        decisionRole: 'fast_signal',
        successPredicate: {
          eventName: 'promo_view',
          where: { promo: 'ipsteady', scenario: ['clean_price', 'res_pass_price'] },
        },
      },
    ],
    primary: {
      id: 'promo_click_clean_after_view_60m',
      label: '60m 内高分合格场景有效曝光后 ipsteady 点击率（比价策略包 vs 独享备线策略包）',
      direction: 'higher_is_better',
      denominator: 'matured_entered_sessions',
      nonInferiorityMargin: null,
      minimumBusinessLift: 0.005,
      minimumSamplePerArm: 1500,
      minimumExposureHours: 168,
      baselineRate: 0.015,
      decisionRole: 'primary',
      successPredicate: {
        eventName: 'promo_click',
        where: { promo: 'ipsteady', after_view: true, scenario: ['clean_price', 'res_pass_price'] },
      },
    },
    secondary: [
      {
        id: 'promo_click_clean_any_60m',
        label: '次指标：60m 内高分合格场景总点击率（含 1s 内快速点击）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'secondary',
        successPredicate: {
          eventName: 'promo_click',
          where: { promo: 'ipsteady', scenario: ['clean_price', 'res_pass_price'] },
        },
      },
      {
        id: 'promo_click_any_60m',
        label: '次指标（全场景 ITT）：60m 内全部 ipsteady 推广点击率（含入组后换网触发的问题场景）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'secondary',
        successPredicate: {
          eventName: 'promo_click',
          where: { promo: 'ipsteady' },
        },
      },
    ],
    guardrails: [
      {
        id: 'promo_post_tool_engagement',
        label: '口碑护栏：入组后主动点击站内工具/AI 专页探索率（监控相对差异；无损需另行无广告抽检）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.015,
        minimumSamplePerArm: 1500,
        minimumExposureHours: 168,
        baselineRate: 0.15,
        decisionRole: 'required_guardrail',
        successPredicate: {
          anyOf: [
            { eventName: 'home_task_click' },
            { eventName: 'ai_nav_click' },
          ],
        },
      },
      {
        id: 'promo_post_scan_error',
        label: '工程护栏：入组后检测报错率（越低越好）',
        direction: 'lower_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: 0.015,
        minimumSamplePerArm: 1500,
        minimumExposureHours: 168,
        baselineRate: 0.015,
        decisionRole: 'required_guardrail',
        successPredicate: {
          eventName: 'scan_error',
        },
      },
    ],
    diagnostics: [
      {
        id: 'promo_post_retest',
        label: '体验诊断：60m 内主动点击重测率（不含返回本机）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          eventName: 'retest_click',
          where: { mode: ['self', 'lookup'] },
        },
      },
      {
        id: 'promo_post_share_open',
        label: '口碑诊断：60m 内全站成熟入组后续分享/导出弹窗打开率（分母含 4 个无分享入口的地址工具页，仅代表弹窗打开而非完成导出）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          eventName: 'share_modal_open',
        },
      },
      {
        id: 'promo_post_tool_error',
        label: '工程诊断：60m 内地址工具报错率（tool_result state=error）',
        direction: 'lower_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          eventName: 'tool_result',
          where: { state: 'error' },
        },
      },
      {
        id: 'promo_click_clean_price',
        label: '分场景点击：通用高分合格（clean_price）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          eventName: 'promo_click',
          where: { promo: 'ipsteady', scenario: 'clean_price' },
        },
      },
      {
        id: 'promo_click_res_pass_price',
        label: '分场景点击：住宅四关核验通过且高分（res_pass_price）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          eventName: 'promo_click',
          where: { promo: 'ipsteady', scenario: 'res_pass_price' },
        },
      },
      {
        id: 'promo_click_self',
        label: '分模式点击：自检模式（mode=self）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          eventName: 'promo_click',
          where: { promo: 'ipsteady', mode: 'self' },
        },
      },
      {
        id: 'promo_click_lookup',
        label: '分模式点击：指定 IP 验货（mode=lookup）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        decisionRole: 'diagnostic',
        successPredicate: {
          eventName: 'promo_click',
          where: { promo: 'ipsteady', mode: 'lookup' },
        },
      },
    ],
    manualGates: [
      '合规核查：全站不含“交付前自动检测类型/地区/风险分”“不达标自动换”“26 国”“老客 95 折”，统一品牌名 ipsteady',
      '切片复核：基于 experiment_enter 离线拆解 viewport（desktop/mobile）、region_group（cn/non_cn/unknown）与 ipsteady 首次来源注册/净收入辅助表',
      '口碑抽检：两臂全推广告无法独立证无损，探索期紧盯探索率与分享打开率，并按总方案安排无广告留出抽检',
    ],
  },
];

/**
 * 校验并自动补齐旧版 registry 中缺失的只读体检元数据（绝不篡改已有预注册时间/样本/runId，回应 P0-R2-05）：
 * 推广实验按 (id, runId) 匹配规范，避免把 r002 的新检查强加给历史 r001 批次。
 */
export function ensureSpecCheckMetadata(spec) {
  const warnings = [];
  const defaultMatch = DEFAULT_EXPERIMENT_SPECS.find(
    (d) => d.id === spec?.id && (d.id !== 'ipsteady_promo' || d.runId === spec?.runId),
  );
  const out = structuredClone(spec);
  if (!Array.isArray(out.attachmentChecks) || out.attachmentChecks.length === 0) {
    if (defaultMatch?.attachmentChecks) {
      out.attachmentChecks = structuredClone(defaultMatch.attachmentChecks);
      warnings.push(`${spec.id} 注册表缺少 attachmentChecks，已按当前规范自动补齐`);
    }
  } else if (defaultMatch?.attachmentChecks) {
    const existingKeys = new Set(
      out.attachmentChecks.map((c) => `${c.eventName}|${c.urlPath ?? ''}`),
    );
    for (const reqChk of defaultMatch.attachmentChecks) {
      const k = `${reqChk.eventName}|${reqChk.urlPath ?? ''}`;
      if (!existingKeys.has(k)) {
        out.attachmentChecks.push(structuredClone(reqChk));
        warnings.push(`${spec.id} 注册表缺少必要附着检查 ${reqChk.eventName}@${reqChk.urlPath}，已强制纳入`);
      }
    }
  }
  if (out.variantRatio === undefined) {
    out.variantRatio = 0.5;
  }
  return { spec: out, warnings };
}

/**
 * 预注册硬校验（回应 P0-R3-04、P0-R4-01、P0-10、P0-R2-07、#27）：
 * 确认期实验必须满足严格类型、整周最小/最大时长、完整必要保护项与完整附着检查配置。
 */
export function validatePreRegistration(spec, { checkIdentity = true } = {}) {
  const errors = [];
  if (!spec || typeof spec !== 'object') {
    return { valid: false, errors: ['实验配置为空'] };
  }
  const t0Ms = Date.parse(spec.t0Iso);
  if (!Number.isFinite(t0Ms)) {
    errors.push('缺少合法的 t0Iso');
  }
  if (!spec.earliestAssignmentAtIso) {
    errors.push('缺少 earliestAssignmentAtIso（必须记录真实首次开启分组时间，禁止用 T0 回填）');
  }
  const earliestMs = Date.parse(spec.earliestAssignmentAtIso);
  if (spec.earliestAssignmentAtIso && !Number.isFinite(earliestMs)) {
    errors.push('earliestAssignmentAtIso 不是合法 ISO 时间');
  }
  if (Number.isFinite(t0Ms) && Number.isFinite(earliestMs) && earliestMs > t0Ms) {
    errors.push('earliestAssignmentAtIso 晚于 t0Iso，时间顺序非法');
  }

  // P0-R2-07：严格校验数值类型，拒绝字符串 "0.2" / "abc" 绕过
  const variantRatio = spec.variantRatio === undefined ? 0.5 : spec.variantRatio;
  if (
    typeof variantRatio !== 'number' ||
    !Number.isFinite(variantRatio) ||
    variantRatio <= 0 ||
    variantRatio >= 1
  ) {
    errors.push(`variantRatio 必须为 (0, 1) 内的有限数字，当前为 ${JSON.stringify(spec.variantRatio)}`);
  }

  const ttlH = spec.assignmentTtlHours;
  const maxDurH = spec.maxDurationHours;
  const minDurH = spec.minDurationHours;
  const cacheDays = spec.cacheRetentionDays;

  if (typeof ttlH !== 'number' || !Number.isFinite(ttlH) || ttlH <= 0) {
    errors.push('assignmentTtlHours 必须为正数');
  }
  if (typeof maxDurH !== 'number' || !Number.isFinite(maxDurH) || maxDurH <= 0) {
    errors.push('maxDurationHours 必须为正数');
  }
  if (typeof minDurH !== 'number' || !Number.isFinite(minDurH) || minDurH <= 0) {
    errors.push('minDurationHours 必须为正数');
  }
  if (typeof minDurH === 'number' && typeof maxDurH === 'number' && minDurH > maxDurH) {
    errors.push('minDurationHours 不能大于 maxDurationHours');
  }
  if (typeof cacheDays !== 'number' || !Number.isFinite(cacheDays) || cacheDays <= 0) {
    errors.push('cacheRetentionDays 必须为正数');
  }

  if (
    Number.isFinite(t0Ms) &&
    Number.isFinite(earliestMs) &&
    typeof ttlH === 'number' &&
    typeof maxDurH === 'number'
  ) {
    const ttlExpiresMs = earliestMs + ttlH * 3_600_000;
    const requiredEndMs = t0Ms + (maxDurH + 1) * 3_600_000;
    if (ttlExpiresMs < requiredEndMs) {
      const deficitH = ((requiredEndMs - ttlExpiresMs) / 3_600_000).toFixed(1);
      errors.push(
        `分组有效期不足：earliestAssignmentAt + ${ttlH}h 早于 T0 + maxDurationHours(${maxDurH}h) + 1h，缺口 ${deficitH}h`,
      );
    }
  }

  if (
    Number.isFinite(t0Ms) &&
    Number.isFinite(earliestMs) &&
    typeof cacheDays === 'number' &&
    typeof maxDurH === 'number'
  ) {
    const cacheExpiresMs = earliestMs + cacheDays * 24 * 3_600_000;
    const requiredFreezeMs = t0Ms + (maxDurH + 24) * 3_600_000;
    if (cacheExpiresMs < requiredFreezeMs) {
      const deficitH = ((requiredFreezeMs - cacheExpiresMs) / 3_600_000).toFixed(1);
      errors.push(
        `缓存保留期不足：earliestAssignmentAt + ${cacheDays}d 早于终局对账冻结时间（T0 + ${maxDurH}h + 24h），缺口 ${deficitH}h`,
      );
    }
  }

  if (spec.runType === 'confirmatory') {
    if (checkIdentity && spec.identityStatus !== 'VALIDATED') {
      errors.push(`正式实验要求 identityStatus === 'VALIDATED'，当前为 ${spec.identityStatus ?? 'missing'}`);
    }
    if (!spec.id || typeof spec.id !== 'string') {
      errors.push('正式实验缺少合法 id');
    }
    if (!spec.runId || !/^r\d+$/.test(String(spec.runId))) {
      errors.push(`正式实验 runId 必须为 r+数字（如 r002），当前为 ${spec.runId ?? 'missing'}`);
    }
    const expectedKey = `${spec.id}_ab_${spec.runId}`;
    if (spec.experimentKey !== expectedKey) {
      errors.push(
        `正式实验 experimentKey 必须严格等于 ${expectedKey}，当前为 ${spec.experimentKey ?? 'missing'}`,
      );
    }
    if (spec.aaGatePassed !== true) {
      errors.push('正式实验要求先通过 A/A 验收（aaGatePassed === true）');
    }
    if (typeof minDurH !== 'number' || !Number.isFinite(minDurH) || minDurH < 168 || minDurH % 168 !== 0) {
      errors.push(`正式实验 minDurationHours 必须为 >= 168h 的整周倍数，当前为 ${JSON.stringify(spec.minDurationHours)}`);
    }
    if (typeof maxDurH !== 'number' || !Number.isFinite(maxDurH) || maxDurH < 168 || maxDurH % 168 !== 0) {
      errors.push(`正式实验 maxDurationHours 必须为 >= 168h 的整周倍数，当前为 ${JSON.stringify(spec.maxDurationHours)}`);
    }
    if (
      typeof spec.targetSamplePerArm !== 'number' ||
      !Number.isInteger(spec.targetSamplePerArm) ||
      spec.targetSamplePerArm <= 0
    ) {
      errors.push(`正式实验 targetSamplePerArm 必须为正整数，当前为 ${JSON.stringify(spec.targetSamplePerArm)}`);
    }

    const attachmentChecks = Array.isArray(spec.attachmentChecks) ? spec.attachmentChecks : [];
    const validAttachmentChecks = attachmentChecks.filter(
      (c) =>
        c &&
        typeof c === 'object' &&
        typeof c.eventName === 'string' &&
        c.eventName.trim().length > 0 &&
        (c.urlPath === undefined || c.urlPath === null || typeof c.urlPath === 'string'),
    );
    if (attachmentChecks.length === 0 || validAttachmentChecks.length !== attachmentChecks.length) {
      errors.push('正式实验必须配置非空且结构合法的 attachmentChecks（禁止清空附着检查绕过 Gate 0）');
    }
    if (
      spec.attributionWindowMs !== undefined &&
      spec.attributionWindowMs !== 3_600_000
    ) {
      errors.push(
        `正式实验 attributionWindowMs 当前仅支持 3600000ms（60 分钟成熟窗），当前为 ${JSON.stringify(spec.attributionWindowMs)}`,
      );
    }
    if (
      typeof spec.primary?.minimumSamplePerArm !== 'number' ||
      !Number.isInteger(spec.primary.minimumSamplePerArm) ||
      spec.primary.minimumSamplePerArm <= 0
    ) {
      errors.push(
        `正式实验 primary.minimumSamplePerArm 必须为正整数，当前为 ${JSON.stringify(spec.primary?.minimumSamplePerArm)}`,
      );
    }
    if (
      spec.primary?.baselineRate !== undefined &&
      (typeof spec.primary.baselineRate !== 'number' ||
        !Number.isFinite(spec.primary.baselineRate) ||
        spec.primary.baselineRate < 0 ||
        spec.primary.baselineRate > 1)
    ) {
      errors.push(
        `正式实验 primary.baselineRate 必须为 [0, 1] 数值，当前为 ${JSON.stringify(spec.primary?.baselineRate)}`,
      );
    }

    const requiredGuardrails = (spec.guardrails ?? []).filter(
      (g) => g.decisionRole === 'required_guardrail',
    );
    if (requiredGuardrails.length === 0) {
      errors.push('正式实验必须至少预注册 1 项 required_guardrail 必要保护项');
    }
    const canonicalIds = CANONICAL_REQUIRED_GUARDRAILS_BY_EXPERIMENT[spec.id];
    if (Array.isArray(canonicalIds)) {
      const presentIds = new Set(requiredGuardrails.map((g) => g.id));
      for (const reqId of canonicalIds) {
        if (!presentIds.has(reqId)) {
          errors.push(`正式实验 ${spec.id} 缺少预注册必需保护项：${reqId}`);
        }
      }
    }
    for (const g of requiredGuardrails) {
      if (typeof g.nonInferiorityMargin !== 'number' || !Number.isFinite(g.nonInferiorityMargin) || g.nonInferiorityMargin <= 0) {
        errors.push(`必要保护项 ${g.id ?? 'unknown'} 缺少 > 0 的数值 nonInferiorityMargin`);
      }
      if (
        typeof g.minimumSamplePerArm !== 'number' ||
        !Number.isInteger(g.minimumSamplePerArm) ||
        g.minimumSamplePerArm <= 0
      ) {
        errors.push(`必要保护项 ${g.id ?? 'unknown'} 缺少正整数 minimumSamplePerArm`);
      }
    }
    const reqSamples = [
      typeof spec.primary?.minimumSamplePerArm === 'number' ? spec.primary.minimumSamplePerArm : 0,
      ...requiredGuardrails.map((g) => (typeof g.minimumSamplePerArm === 'number' ? g.minimumSamplePerArm : 0)),
    ];
    const maxReq = Math.max(0, ...reqSamples);
    if (typeof spec.targetSamplePerArm === 'number' && spec.targetSamplePerArm < maxReq) {
      errors.push(`targetSamplePerArm(${spec.targetSamplePerArm}) 小于主指标与全部必要保护项所需最大值(${maxReq})`);
    }
    if (
      typeof spec.primary?.minimumBusinessLift !== 'number' ||
      !Number.isFinite(spec.primary.minimumBusinessLift) ||
      spec.primary.minimumBusinessLift <= 0
    ) {
      errors.push('正式实验必须预注册 > 0 的数值 primary.minimumBusinessLift');
    }
  }

  return { valid: errors.length === 0, errors };
}
