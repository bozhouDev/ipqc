/**
 * Phase 2 通道采集开关（两通道均已通过隔离端到端验证并按主管批复恢复）：
 * - UMAMI_ERROR_INGEST_ENABLED：经闭集白名单加固与隔离端到端验证后恢复，仅上报闭集错误类别/代码/受控路径/第一方分片坐标/闭集 tags；
 * - UMAMI_REPLAY_INGEST_ENABLED：经隔离端到端验证并按主管批复恢复，保持 5% 采样、strict 遮蔽、最长 3 分钟、热图关闭、全站 data-replay-block、服务端属性剥离与敏感页/带参/主动查 IP 不可逆熔断；
 * - 普通页面浏览 PV 与全部转化漏斗事件（type: 'event'）始终不受此开关影响。
 */
export const UMAMI_ERROR_INGEST_ENABLED = true;
export const UMAMI_REPLAY_INGEST_ENABLED = true;
