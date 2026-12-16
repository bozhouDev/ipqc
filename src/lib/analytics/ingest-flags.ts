/**
 * Phase 2 通道采集开关：
 * - UMAMI_ERROR_INGEST_ENABLED：经闭集白名单加固与隔离端到端验证后条件开启，仅上报闭集错误类别/代码/受控路径/第一方分片坐标/闭集 tags；
 * - UMAMI_REPLAY_INGEST_ENABLED：会话回放继续保持停采（false），绝不加载 recorder.js 或转发 /api/umami-replay；
 * - 普通页面浏览 PV 与全部转化漏斗事件（type: 'event'）始终不受此开关影响。
 */
export const UMAMI_ERROR_INGEST_ENABLED = true;
export const UMAMI_REPLAY_INGEST_ENABLED = false;
