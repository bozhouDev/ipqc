/**
 * IPQC「网络体检与提速」统一类型契约（真实浏览器探测 + 示例报告 + 复测 + AI 提示词共用）
 *
 * 注意：
 * - 对外展示文案严禁出现任何内部研发代号或术语黑话；
 * - 报告与本地历史类型均不包含公网 IP、Wi-Fi 名称（SSID）或精确地理位置。
 */

export type BoostDimensionKey =
  | 'page_start'
  | 'stability'
  | 'route_health'
  | 'bandwidth'
  | 'bufferbloat';

export type BoostScoreTier = 'excellent' | 'good' | 'fair' | 'poor';

export type BoostTone = 'ok' | 'good' | 'warn' | 'bad' | 'skip';

export type BoostChartTone = 'ok' | 'good' | 'warn' | 'bad';

export type BoostOs = 'macOS' | 'Windows' | 'iOS' | 'Android';

export type BoostBrowser = 'Chrome' | 'Safari' | 'Edge' | 'Firefox' | '浏览器';

export type BoostEnvId = 'home' | 'hotel' | 'corp' | 'hotspot';

export type BoostSymptomId = 'web' | 'meeting' | 'download' | 'single-app';

export type BoostScenarioId =
  | 'hotel-dns'
  | 'proxy-detour'
  | 'ipv6-blackhole'
  | 'upload-bloat'
  | 'healthy';

export type BoostBottleneckKind =
  | 'dns'
  | 'proxy'
  | 'ipv6'
  | 'stability'
  | 'healthy';

export type BoostAiMode = 'agent' | 'chat';

export type BoostBandwidthUnit = 'Mbps' | 'MB/s';

export type BoostRetestOutcome = 'improved' | 'partial' | 'no_change' | 'worse';

export type BoostSimRetestMode = 'improved' | 'no_change' | 'worse';

export type BoostRetestFeedback = '' | 'better' | 'slow';

export type BoostPercentileBasis = 'reference' | 'blended' | 'live';

export interface BoostPercentileInfo {
  /** 超过百分之多少的用户（1–99 整数，永不标 100） */
  percentile: number;
  basis: BoostPercentileBasis;
  /** 匿名真实体检累计次数 */
  sampleCount: number;
  /** 简明口径标签（零黑话），如 "参考公开体验分布" / "结合 N 次匿名体检" / "基于 N 次匿名体检" */
  basisLabel: string;
}

export interface BoostDimensionMeta {
  key: BoostDimensionKey;
  label: string;
  weight: number;
  phase: 'phase1' | 'phase2';
  description: string;
}

export interface BoostScoreTierInfo {
  tier: BoostScoreTier;
  label: string;
  min: number;
  max: number;
  tone: BoostChartTone;
  summary: string;
}

export interface BoostWeightedInput {
  key: BoostDimensionKey;
  score: number | null;
  measured: boolean;
  weight?: number;
}

export interface BoostWeightedSummary {
  totalScore: number | null;
  measuredCount: number;
  measuredWeight: number;
  tier: BoostScoreTier | null;
}

export interface BoostDimensionResult {
  key: BoostDimensionKey;
  label: string;
  weight: number;
  measured: boolean;
  score: number | null;
  source: 'auto' | 'manual' | 'skip';
  /** 报告卡 5 维横向总览中的简短读数 */
  shortReadout: string;
  /** 账单行标题旁摘要读数 */
  summary: string;
  /** 账单展开后的具体依据说明 */
  detail: string;
  /** 账单展开后的网页观测边界说明 */
  boundary: string;
}

export interface BoostManualBandwidthInput {
  down: number;
  up?: number | null;
  unit: BoostBandwidthUnit;
}

export interface BoostManualBandwidthApplied {
  rawDown: number;
  rawUp: number | null;
  unit: BoostBandwidthUnit;
  downMbps: number;
  upMbps: number | null;
  score: number;
}

export interface BoostChartSegment {
  label: string;
  value: number;
  unit: string;
  tone: BoostChartTone;
}

export interface BoostChartBar {
  label: string;
  value: number;
  unit: string;
  tone: BoostChartTone;
  /** 可选显式宽度百分比（0–100）；未传时按同组最大值等比换算 */
  percent?: number;
}

export type BoostReportChart =
  | {
      kind: 'breakdown';
      title: string;
      highlight: string;
      segments: readonly BoostChartSegment[];
    }
  | {
      kind: 'compare';
      title: string;
      highlight: string;
      bars: readonly BoostChartBar[];
    };

export type BoostStepPart =
  | { type: 'text'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'copy'; value: string; label?: string };

export interface BoostStepItem {
  parts: readonly BoostStepPart[];
}

export interface BoostOsGuide {
  id: BoostScenarioId;
  bottleneck: BoostBottleneckKind;
  shortAction: string;
  title: string;
  meta: string;
  desc: string;
  rollback: string;
  moreTip: string;
  steps: Record<BoostOs, readonly BoostStepItem[]>;
  readonlyCmd: Partial<Record<BoostOs, string>>;
}

export interface BoostEnvOption {
  id: BoostEnvId;
  label: string;
  note: string;
  aiContext: string;
  aiRule: string;
}

export interface BoostSymptomOption {
  id: BoostSymptomId;
  label: string;
  aiContext: string;
}

/** 脱敏后的底层量化观测指标（严禁写入任何公网 IP 或个人标识） */
export interface BoostScanMetrics {
  dnsMs: number | null;
  dnsExactTiming: boolean;
  connectMs: number | null;
  ttfbMs: number | null;
  firstByteSamplesMs: number[];
  resolverNames: string[];
  pingSamplesMs: number[];
  pingMedianMs: number | null;
  pingP95Ms: number | null;
  pingJitterMs: number | null;
  pingSpikes: number;
  pingTimeouts: number;
  hasIpv4: boolean;
  hasIntlIpv6: boolean;
  hasDomesticIpv6: boolean;
  ipv6TimeoutMs: number | null;
  ipv6CrossRegion: boolean;
  domesticLatencyMs: number | null;
  intlLatencyMs: number | null;
  domesticDetourSuspected: boolean;
  splitRoutingNormal: boolean;
  reachableEndpoints: number;
  downMbps: number | null;
  upMbps: number | null;
  loadDeltaMs: number | null;
  /** 测速同节点空闲基线延迟（ms，满载延迟必须减去同节点空闲基线） */
  speedIdleMs?: number | null;
  /** 下载满载期间并行 ping 中位延迟（ms） */
  downloadLoadedMs?: number | null;
  /** 上传满载期间并行 ping 中位延迟（ms） */
  uploadLoadedMs?: number | null;
  /** 下载满载相对同节点空闲延迟的额外增幅（ms） */
  downloadDeltaMs?: number | null;
  /** 上传满载相对同节点空闲延迟的额外增幅（ms） */
  uploadDeltaMs?: number | null;
  /** 本次测速总下载字节数 */
  speedDownBytes?: number;
  /** 本次测速总上传字节数 */
  speedUpBytes?: number;
  /** 测速边缘节点机房代号（如 LAX / HKG，不含任何 IP） */
  speedColo?: string | null;
}

export interface BoostReport {
  id: string;
  createdAt: string;
  origin: 'live' | 'preset';
  scenarioId: BoostScenarioId;
  bottleneck: BoostBottleneckKind;
  primaryKey: BoostDimensionKey;
  bottleneckLabel: string;
  headline: string;
  summary: string;
  totalScore: number | null;
  tier: BoostScoreTier | null;
  percentile: BoostPercentileInfo | null;
  measuredCount: number;
  measuredWeight: number;
  dimensions: readonly BoostDimensionResult[];
  chart: BoostReportChart;
  shareRows: ReadonlyArray<readonly [string, string]>;
  includesSpeedTest: boolean;
  /** 用户主动关闭测速（省流模式）跳过带宽与高负载抗压测试 */
  speedTestSkipped?: boolean;
  /** 开启了测速但测速节点不可达或超时导致未测出结果（绝不假冒 0 Mbps） */
  speedTestFailed?: boolean;
  /** 测速节点友好标签，如 "自有测速节点 (HKG)" 或 "Cloudflare 边缘 (LAX)" */
  speedNodeLabel?: string | null;
  manualBandwidth: BoostManualBandwidthApplied | null;
  interruptedByVisibility?: boolean;
  defaultEnvLabel: string;
  metrics: BoostScanMetrics;
}

export interface BoostRetestComparison {
  before: BoostReport;
  after: BoostReport;
  outcome: BoostRetestOutcome;
  totalDelta: number;
  primaryDelta: number;
  beforePercentile: number | null;
  afterPercentile: number | null;
  kicker: string;
  headline: string;
  summary: string;
  chart: BoostReportChart;
  shareRows: ReadonlyArray<readonly [string, string]>;
  hasExternalLimit: boolean;
}

export interface BoostClientEnv {
  os: BoostOs;
  browser: BoostBrowser;
  isDesktop: boolean;
}

export interface BoostScanStepProgress {
  key: BoostDimensionKey;
  label: string;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'interrupted';
  readout: string;
}

export interface BoostScanProgress {
  percent: number;
  activeKey: BoostDimensionKey | null;
  activeTitle: string;
  steps: readonly BoostScanStepProgress[];
  latestPingMs?: number | null;
  latestDownMbps?: number | null;
  latestUpMbps?: number | null;
  latestLoadDeltaMs?: number | null;
  interruptedByVisibility?: boolean;
}

export interface BoostScanOptions {
  signal?: AbortSignal;
  env?: BoostEnvId | '';
  symptom?: BoostSymptomId | '';
  isRetest?: boolean;
  /** 是否同时执行真实下载、上传与并发高负载抗压测速（默认 true；false 为省流模式，0 测速请求） */
  includeSpeedTest?: boolean;
  /** 可选自定义测速端点根地址（默认读 NEXT_PUBLIC_SPEED_ENDPOINT，未配置则回退 Cloudflare 公共边缘） */
  speedEndpoint?: string;
  /** 并发高负载 ping 采样间隔毫秒（默认 260） */
  speedLoadPingIntervalMs?: number;
  /** 连续稳定 ping 次数（默认 10，范围 6–12） */
  pingCount?: number;
  /** 连续稳定 ping 间隔毫秒（默认 350） */
  pingIntervalMs?: number;
  onProgress?: (progress: BoostScanProgress) => void;
  fetchImpl?: typeof fetch;
  /** 同源极轻 ping 路径，默认 '/api/network-boost/ping' */
  pingBaseUrl?: string;
}

export interface BoostAiPromptInput {
  mode: BoostAiMode;
  report: BoostReport;
  os: BoostOs;
  browser: BoostBrowser;
  env?: BoostEnvId | '';
  symptom?: BoostSymptomId | '';
  retest?: BoostRetestComparison | null;
  feedback?: BoostRetestFeedback;
  slowTarget?: string;
  alreadyTried?: string;
}

export interface BoostAdminNoteInput {
  report: BoostReport;
  os: BoostOs;
  browser: BoostBrowser;
  env?: BoostEnvId | '';
  retest?: BoostRetestComparison | null;
}

export interface BoostHistoryRecord {
  id: string;
  createdAt: string;
  origin: 'live' | 'preset';
  scenarioId: BoostScenarioId;
  bottleneck: BoostBottleneckKind;
  env: BoostEnvId | '';
  envLabel: string;
  os: BoostOs;
  totalScore: number;
  tier: BoostScoreTier;
  measuredCount: number;
  headline: string;
  isRetest: boolean;
  previousScore?: number | null;
  retestOutcome?: BoostRetestOutcome | null;
}

export interface BoostPresetMeta {
  id: BoostScenarioId;
  name: string;
  defaultEnvLabel: string;
  bottleneck: BoostBottleneckKind;
  primaryKey: BoostDimensionKey;
}
