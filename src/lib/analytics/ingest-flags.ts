/**
 * Phase 1 隐私风险应急停采开关（最小可逆急停）：
 * - 仅控制 JS 报错（type: 'error'）与会话回放（recorder.js / /api/umami-replay）两条通道；
 * - 绝不影响普通页面浏览 PV 与全部转化漏斗事件（type: 'event'）。
 */
export const UMAMI_ERROR_INGEST_ENABLED = false;
export const UMAMI_REPLAY_INGEST_ENABLED = false;
