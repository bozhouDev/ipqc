/**
 * /claude 仪器工作台视图模型（方向 B）：
 * - 同分不同命四连证（人类流量比 / RDAP 双 ISP / /24 邻居污染 / Canvas·Audio 噪声一致性）
 * - 21 项覆盖度体检清单（14 项系统自动实测 + 3 项终端/手机实测 + 4 项人工自查）
 * - 三端路径对照卡片（浏览器 / Claude Code 终端 / 手机 App）
 * - 透明只读终端诊断命令（macOS/Linux + PowerShell + Claude Code 提示词）
 * - 100% 本地报错对照器（零上传、含 429 与 OAuth 反向分诊）
 *
 * 合规与诚实红线：
 * - 所有数值均来自实测数据，缺数时如实标「暂缺 / 未读到」，绝不编造；
 * - 终端、手机回传和人工勾选只计入覆盖度，绝不改动 0–100 网络环境分；
 * - 绝不出现“能用”“保证不封”“保活”“封号概率”或代理客户端名称。
 */
import type { DerivedClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
import {
  countryCodeToZhName,
  formatDisplayIp,
  maskIpsInText,
} from '@/components/ui/theme-tokens';
import type {
  AiEnvironmentAssessment,
  BrowserAuthenticitySignals,
  CliDeepReport,
  CliLinkageFeedback,
  EgressReport,
  EnvironmentReport,
  IpReport,
  MobileSyncReport,
  PlatformVerdict,
} from '@/types/ipqc';
import { buildTriage, STABILITY_GUIDE_PATH, type TriageSymptomId } from './triage';
import {
  classifyDualIsp,
  DUAL_ISP_FAQ_ID,
  type AiExitDrift,
  type AiPageView,
  type AiTone,
} from './view-model';

export const MANUAL_CHECKS_STORAGE_KEY = 'ipqc:claude-manual-checks:v1';

export type ManualCheckId = 'kill_switch' | 'browser_profile' | 'extensions' | 'mobile_vpn';

export interface ManualCheckDef {
  id: ManualCheckId;
  title: string;
  howLead: string;
  howCode?: string;
  howRest: string;
  caution?: string;
}

export const CLAUDE_MANUAL_CHECKS: readonly ManualCheckDef[] = [
  {
    id: 'kill_switch',
    title: '客户端断网保护（Kill Switch）',
    howLead: '怎么确认：在网络客户端设置页确认该开关处于开启状态即可。',
    caution:
      '不建议用「手动断开节点试试」来测试：开着的 Claude 网页、桌面端和终端会立刻改走本地网络发请求，测试本身就可能制造跨区记录。',
    howRest: '',
  },
  {
    id: 'browser_profile',
    title: '独立浏览器 Profile',
    howLead: '怎么确认：在地址栏打开',
    howCode: 'chrome://version',
    howRest: '查看「个人资料路径」；确认该 Profile 专用于日常工作，未与大量无关账号、临时登录态混用。',
  },
  {
    id: 'extensions',
    title: '扩展与第三方 Cookie',
    howLead: '怎么确认：打开',
    howCode: 'chrome://extensions',
    howRest: '核对是否存在改写 UA、时区、WebRTC 或随机改指纹的扩展；同时在浏览器隐私设置中确认未对目标站点开启「阻止所有 Cookie」，避免登录回调或人机验证反复失败。',
  },
  {
    id: 'mobile_vpn',
    title: '手机 App 走系统级网络通道',
    howLead: '怎么确认：在手机系统网络设置中确认处于系统级接管状态。',
    caution:
      '诚实边界：如果移动端按 App 分流，手机浏览器扫码测到的出口不一定等于 Claude App 的实际出口。',
    howRest: '',
  },
];

export type ManualCheckState = Record<ManualCheckId, boolean>;

export const EMPTY_MANUAL_CHECKS: ManualCheckState = {
  kill_switch: false,
  browser_profile: false,
  extensions: false,
  mobile_vpn: false,
};

export function loadManualChecks(): ManualCheckState {
  if (typeof window === 'undefined') return { ...EMPTY_MANUAL_CHECKS };
  try {
    const raw = window.localStorage.getItem(MANUAL_CHECKS_STORAGE_KEY);
    if (!raw) return { ...EMPTY_MANUAL_CHECKS };
    const parsed = JSON.parse(raw) as Partial<Record<ManualCheckId, unknown>>;
    return {
      kill_switch: parsed.kill_switch === true,
      browser_profile: parsed.browser_profile === true,
      extensions: parsed.extensions === true,
      mobile_vpn: parsed.mobile_vpn === true,
    };
  } catch {
    return { ...EMPTY_MANUAL_CHECKS };
  }
}

export function saveManualChecks(state: ManualCheckState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MANUAL_CHECKS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 隐私模式或配额受限时静默降级
  }
}

/* ============================================================================
 * 1. 同分不同命：4 项深层证据卡片
 * ========================================================================== */

export interface EvidenceCardItem {
  id: 'radar' | 'rdap' | 'neighbor' | 'fingerprint';
  tone: AiTone;
  headline: string;
  subtitle: string;
  source: string;
  windowLabel: string;
  cannotTell: string;
  href?: string;
}

export function buildEvidenceCards(input: {
  report: IpReport | null;
  browserSignals: BrowserAuthenticitySignals | null | undefined;
  isScanning: boolean;
  maskIp?: boolean;
}): EvidenceCardItem[] {
  const { report, browserSignals, isScanning, maskIp = false } = input;

  // ① Cloudflare Radar ASN 人类流量占比
  const humanRatio = report?.asnTraffic?.humanRatio;
  const windowDays = report?.asnTraffic?.windowDays ?? 30;
  let radar: EvidenceCardItem;
  if (typeof humanRatio === 'number' && Number.isFinite(humanRatio)) {
    const pct = Math.round(Math.max(0, Math.min(1, humanRatio)) * 100);
    radar = {
      id: 'radar',
      tone: pct >= 70 ? 'ok' : pct >= 40 ? 'warn' : 'bad',
      headline: `人类流量 ${pct}%`,
      subtitle: 'Cloudflare Radar',
      source: report?.asnTraffic?.source || 'Cloudflare Radar 公开 ASN 流量构成（人类 / 自动化）',
      windowLabel: `近 ${windowDays} 天滚动`,
      cannotTell:
        '这是整个 ASN 的聚合占比，不是这一个 IP 的独有指标；比例高低也推不出账号会不会被要求额外验证。',
    };
  } else {
    radar = {
      id: 'radar',
      tone: 'neutral',
      headline: isScanning ? '人类流量 核验中' : '人类流量 暂缺',
      subtitle: 'Cloudflare Radar',
      source: 'Cloudflare Radar 公开 ASN 流量构成（需完整在线情报返回）',
      windowLabel: '近 30 天滚动',
      cannotTell:
        '当前离线快检或上游未返回该 ASN 的公开流量占比，不代表好也不代表坏，仅按实测缺省呈现。',
    };
  }

  // ② RDAP 真家宽 / 双 ISP / 机房登记核实
  const dualIsp = classifyDualIsp(report);
  let rdapHeadline = isScanning ? 'RDAP 核实中' : '归属 待核实';
  let rdapTone: AiTone = 'neutral';
  let rdapHref: string | undefined;
  if (report) {
    if (dualIsp === 'pseudo') {
      rdapHeadline = '外租托管 · 伪双 ISP';
      rdapTone = 'bad';
      rdapHref = `#${DUAL_ISP_FAQ_ID}`;
    } else if (dualIsp === 'verified' && report.ipType === 'residential') {
      rdapHeadline = '真家宽 · 双 ISP';
      rdapTone = 'ok';
      rdapHref = `#${DUAL_ISP_FAQ_ID}`;
    } else if (dualIsp === 'verified') {
      rdapHeadline = '运营商双 ISP';
      rdapTone = 'ok';
      rdapHref = `#${DUAL_ISP_FAQ_ID}`;
    } else if (report.ipType === 'residential') {
      rdapHeadline = '住宅家宽';
      rdapTone = 'ok';
    } else if (report.ipType === 'datacenter') {
      rdapHeadline = '机房段';
      rdapTone = 'bad';
    } else if (report.ipType === 'mobile') {
      rdapHeadline = '移动宽带';
      rdapTone = 'warn';
    } else {
      rdapHeadline = report.ipTypeLabel;
      rdapTone = report.ipType === 'education' || report.ipType === 'business' ? 'ok' : 'neutral';
    }
  }
  const rdap: EvidenceCardItem = {
    id: 'rdap',
    tone: rdapTone,
    headline: rdapHeadline,
    subtitle: 'RDAP 登记核实',
    source: report?.registry?.directRegistrant?.name
      ? `RDAP 直接登记主体：${report.registry.directRegistrant.name}（结合子段外租与 PTR 回验）`
      : 'RIR 注册局 RDAP 登记主体 + 子段外租核验 + 正向回验 PTR',
    windowLabel: '实时查询 · 72 小时共享缓存',
    cannotTell:
      '只说明这段地址登记归属哪家机构，说明不了此刻有多少人共用这个出口，也不代表平台一定认可。',
    href: rdapHref,
  };

  // ③ /24 邻居污染
  const nb = report?.neighbor;
  let neighbor: EvidenceCardItem;
  if (!nb || nb.level === 'unknown' || !nb.cidr24) {
    neighbor = {
      id: 'neighbor',
      tone: 'neutral',
      headline: isScanning ? '/24 邻居 核验中' : '/24 邻居 暂缺',
      subtitle: '同段 256 个地址',
      source: '多源公开黑名单与滥用库对同一 /24 网段的命中统计（IPv6 暂不按 /24 统计）',
      windowLabel: '近 30 天滚动',
      cannotTell: '未覆盖该段或属于 IPv6 网段时不做猜测，请结合上方黑名单结果查看。',
    };
  } else {
    const flagged = nb.flaggedCount;
    const displayCidr = maskIpsInText(nb.cidr24, maskIp);
    neighbor = {
      id: 'neighbor',
      tone: flagged === 0 ? 'ok' : flagged <= 3 ? 'warn' : 'bad',
      headline: `/24 邻居 ${flagged} 标记`,
      subtitle: '同段 256 个地址',
      source: `公开黑名单与滥用库对同一 /24（${displayCidr}）内地址的命中数`,
      windowLabel: '近 30 天滚动',
      cannotTell:
        flagged === 0
          ? '同段邻居干净不等于你这个 IP 的历史一定干净，只是少一个连坐疑点。'
          : '同段邻居有标记不等于你当前 IP 一定被拉黑，但共享网段更容易遇到人机验证。',
    };
  }

  // ④ Canvas / Audio 双次噪声一致性（非指纹浏览器检测）
  const cOk = browserSignals?.canvasConsistent ?? null;
  const aOk = browserSignals?.audioConsistent ?? null;
  let fpHeadline = isScanning ? '指纹噪声 核验中' : '指纹噪声 未读到';
  let fpSub = 'Canvas / Audio';
  let fpTone: AiTone = 'neutral';
  if (cOk === false || aOk === false) {
    fpHeadline = 'Canvas/Audio 不一致';
    fpSub = '疑似随机噪声注入';
    fpTone = 'bad';
  } else if (cOk === true && aOk === true) {
    fpHeadline = 'Canvas/Audio 一致';
    fpSub = '非随机噪声指纹浏览器';
    fpTone = 'ok';
  } else if (cOk === true || aOk === true) {
    fpHeadline = cOk === true ? 'Canvas 两次一致' : 'Audio 两次一致';
    fpSub = '已测项未见噪声注入';
    fpTone = 'ok';
  }
  const fingerprint: EvidenceCardItem = {
    id: 'fingerprint',
    tone: fpTone,
    headline: fpHeadline,
    subtitle: fpSub,
    source: '同参数连续绘制两次 Canvas 与两次 Audio 渲染并比对哈希一致性',
    windowLabel: '本次页面实测',
    cannotTell:
      '只能识别“每次随机加噪”这类反指纹改写，识别不了固定模板或内核级改写，也不用于识别具体软件。',
  };

  return [radar, rdap, neighbor, fingerprint];
}

/* ============================================================================
 * 2. 21 项体检清单与覆盖度计算（14 自动 + 3 终端/手机 + 4 人工）
 * ========================================================================== */

export type ChecklistLayer = '网络层' | '浏览器层' | '服务层';

export interface AutoCheckRow {
  id: string;
  layer: ChecklistLayer;
  name: string;
  tone: AiTone;
  value: string;
  measured: boolean;
  /** 特别说明（如中文信号为何测而不扣） */
  note?: string;
  /** 点击跳转目标元素 ID */
  jumpId?: string;
}

export interface InteractivePathCheckRow {
  id: 'term_match' | 'term_env' | 'mobile_match';
  name: string;
  done: boolean;
  tone: AiTone;
  value: string;
  actionTarget: 'term' | 'phone';
  actionLabel: string;
}

export interface ThreePathSummary {
  browser: {
    tone: AiTone;
    headline: string;
    detail: string;
  };
  terminal: {
    checked: boolean;
    tone: AiTone;
    headline: string;
    detail: string;
  };
  mobile: {
    checked: boolean;
    tone: AiTone;
    headline: string;
    detail: string;
  };
  checkedCount: number;
}

export interface ClaudeCheckupModel {
  autoRows: AutoCheckRow[];
  interactiveRows: InteractivePathCheckRow[];
  manualDoneCount: number;
  autoMeasuredCount: number;
  interactiveDoneCount: number;
  coverageDone: number;
  coverageTotal: number;
  issueCount: number;
  paths: ThreePathSummary;
}

function checkStatusToTone(status: string | undefined): AiTone {
  if (status === 'pass') return 'ok';
  if (status === 'warn' || status === 'notice') return 'warn';
  if (status === 'fail') return 'bad';
  return 'neutral';
}

function shortNetLabel(report: IpReport | null): string {
  if (!report) return '';
  switch (report.ipType) {
    case 'residential':
      return '家宽';
    case 'mobile':
      return '移动';
    case 'datacenter':
      return '机房';
    case 'business':
      return '企业';
    case 'education':
      return '教育';
    case 'isp_unverified':
      return '运营商';
    default:
      return report.ipTypeLabel;
  }
}

export function buildClaudeCheckupModel(input: {
  report: IpReport | null;
  siteIp?: string | null;
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  egress: EgressReport | null;
  environment: EnvironmentReport | null;
  browserSignals: BrowserAuthenticitySignals | null | undefined;
  drift: AiExitDrift | 'pending' | null | undefined;
  statusView: DerivedClaudeStatusView | null | undefined;
  statusLoading: boolean;
  cliLinkage: CliLinkageFeedback | null | undefined;
  cliDeep: CliDeepReport | null | undefined;
  mobileSync: MobileSyncReport | null | undefined;
  manualChecks: ManualCheckState;
  maskIp: boolean;
  isScanning: boolean;
}): ClaudeCheckupModel {
  const {
    report,
    siteIp = null,
    assessment,
    verdict,
    egress,
    environment,
    browserSignals,
    drift,
    cliLinkage,
    cliDeep,
    mobileSync,
    manualChecks,
    maskIp,
    isScanning,
  } = input;

  const findCheck = (key: string) => assessment?.checks.find((c) => c.key === key);
  const showIp = (ip: string | null | undefined) => (ip ? formatDisplayIp(ip, maskIp) : '—');
  const sanitize = (s: string) => maskIpsInText(s, maskIp);

  const regionChk = findCheck('region');
  const routingChk = findCheck('routing_parity');
  const dnsChk = findCheck('dns_leak');
  const webrtcChk = findCheck('webrtc_leak');
  const v6Chk = findCheck('ipv6_stack');
  const stabChk = findCheck('ip_stability');
  const tzChk = findCheck('locale_timezone');

  const dualIsp = classifyDualIsp(report);
  const netTone: AiTone = !report
    ? 'neutral'
    : dualIsp === 'pseudo' || report.ipType === 'datacenter'
      ? 'bad'
      : report.ipType === 'mobile'
        ? 'warn'
        : 'ok';
  const netVal = !report
    ? isScanning
      ? '检测中…'
      : '未识别'
    : dualIsp === 'pseudo'
      ? '外租托管 · 伪双 ISP'
      : dualIsp === 'verified'
        ? `${report.ipTypeLabel} · 双 ISP 已核实`
        : report.ipTypeLabel;

  // 4 域同出口统计
  const eps = verdict?.endpoints ?? [];
  const reachableEps = eps.filter((e) => e.reachable);
  const primaryClaudeIp = verdict?.seenIp ?? verdict?.targetIp ?? report?.ip ?? null;
  const sameExitEps = primaryClaudeIp
    ? eps.filter((e) => e.ip && e.ip === primaryClaudeIp)
    : [];
  const splitMeasured = eps.length > 0 || Boolean(routingChk && routingChk.status !== 'unknown');
  const splitTone: AiTone = !splitMeasured
    ? 'neutral'
    : verdict?.diagnostics?.routingConsistent === false
      ? 'bad'
      : checkStatusToTone(routingChk?.status);
  const splitVal = !splitMeasured
    ? isScanning
      ? '探测中…'
      : '未测出'
    : verdict?.diagnostics?.routingConsistent === false
      ? `${sameExitEps.length}/${eps.length} 同出口 · 存在分流差异`
      : eps.length > 0 && sameExitEps.length > 0
        ? `${sameExitEps.length}/${eps.length} 同一出口`
        : sanitize(routingChk?.currentValue ?? '线路一致');

  // 出口漂移
  const driftMeasured = Boolean(
    (drift && drift !== 'pending') || (stabChk && stabChk.status !== 'unknown'),
  );
  const driftTone: AiTone =
    drift && drift !== 'pending'
      ? drift.soft
        ? 'bad'
        : drift.kind === 'same'
          ? 'ok'
          : 'warn'
      : checkStatusToTone(stabChk?.status);
  const driftVal =
    drift && drift !== 'pending'
      ? drift.text.replace(/\s*↓$/, '')
      : stabChk && stabChk.status !== 'unknown'
        ? sanitize(stabChk.currentValue)
        : isScanning
          ? '读取历史中…'
          : '首次记录（已留作下次比对基准）';

  // 非指纹浏览器（Canvas / Audio）
  const cOk = browserSignals?.canvasConsistent ?? null;
  const aOk = browserSignals?.audioConsistent ?? null;
  const noiseMeasured = cOk !== null || aOk !== null;
  const noiseTone: AiTone =
    cOk === false || aOk === false ? 'bad' : noiseMeasured ? 'ok' : 'neutral';
  const noiseVal =
    cOk === false || aOk === false
      ? '两次渲染结果不一致，疑似随机噪声注入'
      : cOk === true && aOk === true
        ? 'Canvas 与 Audio 两次结果均一致'
        : noiseMeasured
          ? '已测项两次结果一致'
          : isScanning
            ? '采集中…'
            : '浏览器未开放该接口';

  // 自动化痕迹
  const autoMeasured = Boolean(browserSignals);
  const hasAutoTrace = Boolean(
    browserSignals && (browserSignals.webdriver || browserSignals.headlessHints.length > 0),
  );
  const autoTone: AiTone = !autoMeasured ? 'neutral' : hasAutoTrace ? 'bad' : 'ok';
  const autoVal = !autoMeasured
    ? isScanning
      ? '采集中…'
      : '未读取'
    : hasAutoTrace
      ? `检出 ${[browserSignals?.webdriver ? 'webdriver' : null, ...(browserSignals?.headlessHints ?? [])].filter(Boolean).join(' / ')}`
      : '未发现 webdriver 或无头特征';

  // 时区与出口（显式区分 unknown，不计入已测且不误报一致）
  const tzAlign = environment?.timezoneAlignment;
  const tzAlignKnown = Boolean(tzAlign && tzAlign.status !== 'unknown');
  const tzMeasured = Boolean(tzAlignKnown || (tzChk && tzChk.status !== 'unknown'));
  const tzTone: AiTone = !tzMeasured
    ? 'neutral'
    : tzAlign?.status === 'mismatch'
      ? 'warn'
      : tzAlign?.status === 'aligned' || tzAlign?.status === 'offset-match'
        ? 'ok'
        : checkStatusToTone(tzChk?.status);
  const tzVal = tzAlignKnown && tzAlign
    ? `${tzAlign.browserTimezone ?? '未知'} · ${tzAlign.status === 'mismatch' ? '与出口时差超过 1 小时' : '与出口偏移一致'}`
    : tzChk && tzChk.status !== 'unknown'
      ? sanitize(tzChk.currentValue)
      : isScanning
        ? '比对中…'
        : '暂未能比对时区';

  // 中文信号（测而不扣）
  const cnSignals = environment?.chineseBrowserSignals ?? [];
  const cnMatchedLabels = cnSignals.filter((s) => s.state === 'matched').map((s) => s.label);
  const cnMeasured = cnSignals.length > 0;
  const cnVal = !cnMeasured
    ? isScanning
      ? '采集中…'
      : '未读取'
    : cnMatchedLabels.length > 0
      ? `读到 ${cnMatchedLabels.slice(0, 2).join('、')} · 不扣分`
      : '未命中候选中文特征 · 不扣分';

  // UA 与系统平台一致
  const uaMeasured = Boolean(browserSignals && browserSignals.platformConsistency !== 'unknown');
  const uaTone: AiTone = !uaMeasured
    ? 'neutral'
    : browserSignals?.platformConsistency === 'mismatch'
      ? 'bad'
      : 'ok';
  const uaVal = !browserSignals
    ? isScanning
      ? '采集中…'
      : '未读取'
    : browserSignals.platformConsistency === 'mismatch'
      ? browserSignals.platformMismatchDetail ?? 'UA 与平台声明不一致'
      : `${browserSignals.osLabel} · 一致`;

  // api.anthropic.com 鉴权层直连探测（核实当前出口到官方接口是否可达）
  const apiStatus = verdict?.apiProbeStatus;
  const apiCode = verdict?.apiHttpStatus ?? null;
  const apiMeasured = Boolean(apiStatus && apiStatus !== 'unverified');
  const apiTone: AiTone = !apiMeasured
    ? 'neutral'
    : apiStatus === 'pass'
      ? 'ok'
      : apiStatus === 'restricted' || apiStatus === 'blocked'
        ? 'bad'
        : 'warn';
  const apiVal = !apiMeasured
    ? isScanning
      ? '直连探测中…'
      : '未测出'
    : apiStatus === 'pass'
      ? `HTTP ${apiCode ?? 401} · 已到达鉴权层`
      : apiStatus === 'restricted'
        ? `HTTP ${apiCode ?? 403} · 请求被拒绝`
        : apiStatus === 'blocked'
          ? '连接被拦截或不可达'
          : '直连超时或网络异常';

  // 4 域可达与中位耗时（偶数样本取中间两项均值）
  const latencies = reachableEps
    .map((e) => e.latencyMs)
    .filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms))
    .sort((a, b) => a - b);
  const midIdx = Math.floor(latencies.length / 2);
  const medianMs =
    latencies.length === 0
      ? null
      : latencies.length % 2 === 1
        ? latencies[midIdx]
        : (latencies[midIdx - 1] + latencies[midIdx]) / 2;
  const reachMeasured = eps.length > 0;
  const reachTone: AiTone = !reachMeasured
    ? 'neutral'
    : reachableEps.length === eps.length
      ? 'ok'
      : reachableEps.length === 0
        ? 'bad'
        : 'warn';
  const reachVal = !reachMeasured
    ? isScanning
      ? '探测中…'
      : '未探测'
    : `${reachableEps.length}/${eps.length} 可达${medianMs !== null ? ` · 中位 ${Math.round(medianMs)}ms` : ''}`;

  const autoRows: AutoCheckRow[] = [
    {
      id: 'region',
      layer: '网络层',
      name: '地区支持',
      measured: Boolean(regionChk && regionChk.status !== 'unknown'),
      tone: checkStatusToTone(regionChk?.status),
      value: sanitize(regionChk?.currentValue ?? (isScanning ? '检测中…' : '待核验')),
      jumpId: 'qc-chk-region',
    },
    {
      id: 'split',
      layer: '网络层',
      name: '4 个 Claude 域名同出口',
      measured: splitMeasured,
      tone: splitTone,
      value: splitVal,
      jumpId: 'qc-chk-routing_parity',
    },
    {
      id: 'nettype',
      layer: '网络层',
      name: '网络类型（RDAP 核实）',
      measured: Boolean(report),
      tone: netTone,
      value: netVal,
      jumpId: 'qc-chk-ip_reputation',
    },
    {
      id: 'dns',
      layer: '网络层',
      name: 'DNS 解析出口',
      measured: Boolean(dnsChk && dnsChk.status !== 'unknown'),
      tone: checkStatusToTone(dnsChk?.status),
      value: sanitize(dnsChk?.currentValue ?? (isScanning ? '探测中…' : '未测出')),
      jumpId: 'qc-chk-dns_leak',
    },
    {
      id: 'webrtc',
      layer: '网络层',
      name: 'WebRTC 本机地址',
      measured: Boolean(webrtcChk && webrtcChk.status !== 'unknown'),
      tone: checkStatusToTone(webrtcChk?.status),
      value: sanitize(webrtcChk?.currentValue ?? (isScanning ? '探测中…' : '未测出')),
      jumpId: 'qc-chk-webrtc_leak',
    },
    {
      id: 'v6',
      layer: '网络层',
      name: 'IPv6 另一栈出口',
      measured: Boolean((v6Chk && v6Chk.status !== 'unknown') || egress),
      tone: v6Chk ? checkStatusToTone(v6Chk.status) : egress?.hasIpv6 ? 'warn' : 'ok',
      value: v6Chk
        ? sanitize(v6Chk.currentValue)
        : egress
          ? egress.hasIpv6
            ? `有 IPv6 出口 (${showIp(egress.ipv6)})`
            : '无 IPv6 出口'
          : isScanning
            ? '探测中…'
            : '未测出',
      jumpId: 'qc-chk-ipv6_stack',
    },
    {
      id: 'drift',
      layer: '网络层',
      name: '出口稳定性与漂移',
      measured: driftMeasured || Boolean(report),
      tone: driftTone,
      value: driftVal,
      jumpId: 'qc-chk-ip_stability',
    },
    {
      id: 'noise',
      layer: '浏览器层',
      name: '非指纹浏览器（Canvas / Audio）',
      measured: noiseMeasured,
      tone: noiseTone,
      value: noiseVal,
      jumpId: 'qc-chk-browser_integrity',
    },
    {
      id: 'auto',
      layer: '浏览器层',
      name: '自动化痕迹（webdriver 等）',
      measured: autoMeasured,
      tone: autoTone,
      value: autoVal,
      jumpId: 'qc-chk-browser_integrity',
    },
    {
      id: 'tz',
      layer: '浏览器层',
      name: '时区与出口',
      measured: tzMeasured,
      tone: tzTone,
      value: tzVal,
      jumpId: 'qc-chk-locale_timezone',
    },
    {
      id: 'cn',
      layer: '浏览器层',
      name: '中文信号（字体 / 语音 / 货币）',
      measured: cnMeasured,
      tone: 'neutral',
      value: cnVal,
      note: '为什么不扣分：海外华人、留学生的电脑同样有中文字体和中文语言，单凭这些判断不了什么。我们照样测、照样列出来，但不计分。',
      jumpId: 'qc-chk-locale_timezone',
    },
    {
      id: 'ua',
      layer: '浏览器层',
      name: 'UA 与系统平台一致',
      measured: uaMeasured,
      tone: uaTone,
      value: uaVal,
      jumpId: 'qc-chk-browser_integrity',
    },
    {
      id: 'api_auth',
      layer: '服务层',
      name: 'api.anthropic.com 鉴权层直连',
      measured: apiMeasured,
      tone: apiTone,
      value: apiVal,
      jumpId: 'qc-eps-claude',
    },
    {
      id: 'reach',
      layer: '服务层',
      name: '4 域可达与耗时',
      measured: reachMeasured,
      tone: reachTone,
      value: reachVal,
      jumpId: 'qc-eps-claude',
    },
  ];

  // ---- 终端 / 手机层（3 项，严格按同一目标域名比对，不混用本站出口与 Claude 出口）----
  const browserClaudeIp = verdict?.seenIp ?? verdict?.targetIp ?? report?.ip ?? null;
  const browserSiteIp = siteIp ?? cliLinkage?.browserIp ?? report?.ip ?? null;
  const browserClaudeCc = verdict?.seenCountry ?? report?.geo.primary.countryCode ?? null;

  const hasTermApiTrace = Boolean(cliDeep?.anthropicIp);
  const hasTermSiteOnly = !hasTermApiTrace && Boolean(cliLinkage?.cliIp);
  const termDone = hasTermApiTrace || hasTermSiteOnly;

  let termMatchTone: AiTone = 'neutral';
  let termMatchVal = '';
  let termShortHeadline = '未核对';
  let termDetailLine = '终端不一定和浏览器走同一条出口';

  if (hasTermApiTrace && cliDeep?.anthropicIp) {
    const apiIp = cliDeep.anthropicIp;
    const sameClaude = Boolean(browserClaudeIp && apiIp === browserClaudeIp);
    const sameLoc = Boolean(
      !sameClaude && cliDeep.anthropicLoc && browserClaudeCc && cliDeep.anthropicLoc === browserClaudeCc,
    );
    termMatchTone = !browserClaudeIp ? 'neutral' : sameClaude ? 'ok' : sameLoc ? 'warn' : 'bad';
    termMatchVal = !browserClaudeIp
      ? `终端 api.anthropic.com 出口 ${showIp(apiIp)}`
      : sameClaude
        ? `api.anthropic.com 出口与浏览器一致 (${showIp(apiIp)})`
        : `出口冲突：终端 ${showIp(apiIp)}${cliDeep.anthropicLoc ? ` (${cliDeep.anthropicLoc})` : ''}，浏览器为 ${showIp(browserClaudeIp)}`;
    termShortHeadline = !browserClaudeIp
      ? `${cliDeep.anthropicLoc || '已测'} · API 出口`
      : sameClaude
        ? `${cliDeep.anthropicLoc || browserClaudeCc || ''} · 与浏览器一致`.replace(/^ · /, '')
        : sameLoc
          ? `${cliDeep.anthropicLoc} · 同区不同 IP`
          : `${cliDeep.anthropicLoc || '跨出口'} · 出口冲突`;
    termDetailLine = `api.anthropic.com 出口 ${showIp(apiIp)}${cliDeep.anthropicColo ? ` · ${cliDeep.anthropicColo}` : ''}`;
  } else if (hasTermSiteOnly && cliLinkage?.cliIp) {
    const cliSiteIp = cliLinkage.cliIp;
    const rel = cliLinkage.egressRelation;
    const sameSite = rel === 'exact' || Boolean(browserSiteIp && cliSiteIp === browserSiteIp);
    const dualStack = rel === 'dual_stack_same_asn';
    termMatchTone = sameSite ? 'ok' : dualStack ? 'warn' : 'bad';
    termMatchVal = sameSite
      ? `本站出口一致 (${showIp(cliSiteIp)}) · 未测 api.anthropic.com`
      : dualStack
        ? `本站同网段不同栈 (${showIp(cliSiteIp)}) · 未测 api.anthropic.com`
        : `本站出口不同 (${showIp(cliSiteIp)}) · 未测 api.anthropic.com`;
    termShortHeadline = sameSite
      ? '本站出口一致（未测 API）'
      : dualStack
        ? '本站同网段不同栈'
        : '本站出口不一致';
    termDetailLine = `访问本站出口 ${showIp(cliSiteIp)}（极简核对未测 api.anthropic.com）`;
  }

  // 直连探测与代理变量：客观陈述观测到的直连出口与布尔项，绝不臆断 TUN 已接管
  const deepDone = Boolean(cliDeep);
  const directCn = cliDeep?.noproxyCountryCode === 'CN';
  const directMatchesBrowser = Boolean(
    cliDeep?.noproxyIp && browserClaudeIp && cliDeep.noproxyIp === browserClaudeIp,
  );
  const npMissing = cliDeep?.noProxyHasLocalhost === false;
  const baseNonOfficial = cliDeep?.baseUrlIsOfficial === false;
  const deepTone: AiTone = !deepDone
    ? 'neutral'
    : directCn || baseNonOfficial
      ? 'bad'
      : npMissing
        ? 'warn'
        : directMatchesBrowser
          ? 'ok'
          : 'neutral';
  const deepParts: string[] = [];
  if (cliDeep) {
    if (cliDeep.noproxyIp) {
      if (directCn) {
        deepParts.push(`直连本站落回中国大陆 (${showIp(cliDeep.noproxyIp)})`);
      } else if (directMatchesBrowser) {
        deepParts.push(`直连本站与浏览器出口一致 (${showIp(cliDeep.noproxyIp)})`);
      } else {
        const place = cliDeep.noproxyCountryName || cliDeep.noproxyCountryCode;
        deepParts.push(
          `直连本站观测到 ${showIp(cliDeep.noproxyIp)}${place ? ` (${place})` : ''}`,
        );
      }
    }
    if (cliDeep.noProxyHasLocalhost !== null && cliDeep.noProxyHasLocalhost !== undefined) {
      deepParts.push(cliDeep.noProxyHasLocalhost ? 'NO_PROXY 含 localhost ✓' : 'NO_PROXY 未含 localhost');
    }
    if (cliDeep.baseUrlIsOfficial !== null && cliDeep.baseUrlIsOfficial !== undefined) {
      deepParts.push(cliDeep.baseUrlIsOfficial ? '接口地址为默认或官方 ✓' : '接口地址非官方 ⚠');
    }
  }

  // 手机端比对：区分「有 claude.ai trace」与「仅测到本站出口」，缺地区时不误判跨区
  const hasMobileClaude = Boolean(mobileSync?.mobileClaudeIp);
  const mobileEffectiveIp = mobileSync?.mobileClaudeIp ?? mobileSync?.mobileIp ?? null;
  const mobileDone = Boolean(mobileEffectiveIp);
  const mobileTargetRefIp = hasMobileClaude ? browserClaudeIp : browserSiteIp;
  const mobileTargetRefCc = hasMobileClaude
    ? browserClaudeCc
    : (report?.geo.primary.countryCode ?? null);
  const mobileObsCc = hasMobileClaude
    ? (mobileSync?.mobileClaudeCountry ?? null)
    : (mobileSync?.mobileCountryCode ?? null);

  let mobileTone: AiTone = 'neutral';
  let mobileShort = '未测';
  let mobileDetailLine = '扫码在手机上测一次，结果合并到这里';
  if (mobileDone && mobileEffectiveIp) {
    const exactSame = Boolean(mobileTargetRefIp && mobileEffectiveIp === mobileTargetRefIp);
    const ccBothKnown = Boolean(mobileObsCc && mobileTargetRefCc);
    const sameCountry = ccBothKnown && mobileObsCc === mobileTargetRefCc;
    const diffCountry = ccBothKnown && mobileObsCc !== mobileTargetRefCc;

    if (exactSame) {
      mobileTone = 'ok';
      mobileShort = hasMobileClaude
        ? `${mobileObsCc ? `${mobileObsCc} · ` : ''}与电脑 Claude 一致`
        : `${mobileObsCc ? `${mobileObsCc} · ` : ''}本站出口一致`;
    } else if (sameCountry) {
      mobileTone = 'warn';
      mobileShort = `${mobileObsCc} · 同区不同 IP`;
    } else if (diffCountry) {
      mobileTone = 'bad';
      mobileShort = `${mobileObsCc} · 与电脑跨区`;
    } else {
      mobileTone = 'neutral';
      mobileShort = mobileObsCc ? `${mobileObsCc} · 仅测到手机出口` : '已回传 · 地区未知';
    }
    mobileDetailLine = hasMobileClaude
      ? `手机 claude.ai 出口 ${showIp(mobileEffectiveIp)}（前提：系统级通道）`
      : `仅测到手机访问本站出口 ${showIp(mobileEffectiveIp)}（未读到 claude.ai）`;
  }

  const interactiveRows: InteractivePathCheckRow[] = [
    {
      id: 'term_match',
      name: 'Claude Code 出口与浏览器一致',
      done: termDone,
      tone: termMatchTone,
      value: termMatchVal,
      actionTarget: 'term',
      actionLabel: '去跑命令',
    },
    {
      id: 'term_env',
      name: '终端代理变量与直连观测',
      done: deepDone,
      tone: deepTone,
      value: deepParts.join(' · ') || '已回传',
      actionTarget: 'term',
      actionLabel: '去跑命令',
    },
    {
      id: 'mobile_match',
      name: '另一台设备的浏览器出口',
      done: mobileDone,
      tone: mobileTone,
      value: mobileDone ? `${mobileShort} (${showIp(mobileEffectiveIp)})` : '',
      actionTarget: 'phone',
      actionLabel: '跨设备核对',
    },
  ];

  // ---- 三端路径卡摘要 ----
  const cc = verdict?.seenCountry ?? report?.geo.primary.countryCode ?? null;
  const browserHeadline = !report
    ? isScanning
      ? '检测中…'
      : '暂未识别'
    : verdict?.diagnostics?.routingConsistent === false
      ? `${cc ?? ''} · 分流不一致 · ${sameExitEps.length}/${eps.length} 同出口`.replace(/^ · /, '')
      : `${[cc, shortNetLabel(report)].filter(Boolean).join(' ')} · ${
          eps.length > 0 ? `${reachableEps.length}/${eps.length} 域可达` : '已识别'
        }`;
  const browserDetail = !report
    ? '正在并发探测 4 个 Claude 核心域名出口'
    : verdict?.diagnostics?.routingConsistent === false
      ? `主出口与 Claude 域名出口不同，建议看下方「4 域名实测」`
      : eps.length > 0
        ? `${sameExitEps.length}/${eps.length} 个 Claude 域名走同一出口 ${showIp(primaryClaudeIp)}`
        : `当前出口 ${showIp(report.ip)}`;
  const browserTone: AiTone = !report
    ? 'neutral'
    : verdict?.status === 'unsupported' || verdict?.diagnostics?.routingConsistent === false
      ? 'bad'
      : report.ipType === 'datacenter' || verdict?.status === 'risky'
        ? 'warn'
        : 'ok';

  const paths: ThreePathSummary = {
    browser: {
      tone: browserTone,
      headline: browserHeadline,
      detail: browserDetail,
    },
    terminal: {
      checked: termDone,
      tone: termMatchTone,
      headline: termShortHeadline,
      detail: termDetailLine,
    },
    mobile: {
      checked: mobileDone,
      tone: mobileTone,
      headline: mobileShort,
      detail: mobileDetailLine,
    },
    checkedCount: 1 + (termDone ? 1 : 0) + (mobileDone ? 1 : 0),
  };

  const autoMeasuredCount = autoRows.filter((r) => r.measured).length;
  const interactiveDoneCount = interactiveRows.filter((r) => r.done).length;
  const manualDoneCount = CLAUDE_MANUAL_CHECKS.filter((c) => manualChecks[c.id]).length;
  const coverageTotal = autoRows.length + interactiveRows.length + CLAUDE_MANUAL_CHECKS.length; // 14 + 3 + 4 = 21
  const coverageDone = autoMeasuredCount + interactiveDoneCount + manualDoneCount;
  const issueCount =
    autoRows.filter((r) => r.tone === 'warn' || r.tone === 'bad').length +
    interactiveRows.filter((r) => r.done && (r.tone === 'warn' || r.tone === 'bad')).length;

  return {
    autoRows,
    interactiveRows,
    manualDoneCount,
    autoMeasuredCount,
    interactiveDoneCount,
    coverageDone,
    coverageTotal,
    issueCount,
    paths,
  };
}

/* ============================================================================
 * 3. 透明只读终端诊断命令（仅客户端调用，绝不进 SSR HTML）
 * ========================================================================== */

export type TerminalOs = 'unix' | 'powershell';
export type TerminalCmdMode = 'simple' | 'deep';

export function buildClaudeCodePrompt(
  command: string,
  mode: TerminalCmdMode = 'deep',
): string {
  if (mode === 'simple') {
    const trimmed = command.trim();
    const quietSimpleCmd = /-o\s+\/dev\/null/.test(trimmed)
      ? trimmed
      : (() => {
          const urlMatch = trimmed.match(/https?:\/\/[^\s"']+/);
          return urlMatch
            ? `curl -fsS -o /dev/null "${urlMatch[0]}" && echo "IPQC 终端出口已回传，请回网页查看结果。"`
            : trimmed;
        })();
    return [
      '请原样在我的本机终端里执行下面这条极简只读核对命令，2 分钟内完成。全程不要修改任何文件、环境变量或系统设置，也不要读取或打印任何环境变量，不要去掉 -o /dev/null（避免把服务端返回的明文 IP 与会话信息打印到对话中）：',
      '',
      quietSimpleCmd,
      '',
      '执行完后只需告诉我是否执行成功即可，不要打印响应原文，也不要自动修改我的配置，我会回到网页查看脱敏对照结果。注意：如果你运行在云端环境，测到的是云端机器的出口，不是我的电脑。',
    ].join('\n');
  }
  return [
    '请原样在我的本机终端里执行下面这段只读核对命令，2 分钟内完成。全程不要修改任何文件、环境变量或系统设置，也不要打印任何环境变量的值（值里可能含账号密码）：',
    '',
    command,
    '',
    '执行完后只把输出告诉我即可，不要自动修改我的配置，我会回到网页对照结果。注意：如果你运行在云端环境，测到的是云端机器的出口，不是我的电脑。',
  ].join('\n');
}

export function buildTerminalDeepCommands(origin: string, token: string): {
  unix: string;
  powershell: string;
  simpleCurl: string;
  claudeCodePrompt: string;
  claudeCodePrompts: {
    simple: string;
    unix: string;
    powershell: string;
  };
} {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const isProdIpqc = cleanOrigin === 'https://ipqc.cc' || cleanOrigin.endsWith('.ipqc.cc');
  const v6Target = isProdIpqc ? 'https://v6.ipqc.cc/api/whoami?f=ip' : `${cleanOrigin}/api/whoami?f=ip`;
  const envBaseKey = ['ANTHROPIC', 'BASE', 'URL'].join('_');

  const unix = [
    `# IPQC · Claude Code 只读核对（令牌 ${token}，2 分钟内有效）`,
    `# 全程只读：不改设置、不下载脚本；全程静默 stderr 避免误印代理凭据；仅回传 5 类检查结果`,
    `T="${token}"`,
    `# ① api.anthropic.com 出口：只取 trace 里的 ip / loc / colo`,
    `A=$(curl -s --max-time 6 https://api.anthropic.com/cdn-cgi/trace 2>/dev/null | grep -E '^(ip|loc|colo)=' | paste -sd'&' - || true)`,
    `# ② 直连本站观测：--noproxy 只打本站（绝不对 Anthropic 使用 --noproxy）`,
    `B=$(curl -s --max-time 5 --noproxy '*' "${cleanOrigin}/api/whoami?f=ip" 2>/dev/null || true)`,
    `# ③ 终端 IPv6 出口（4 秒超时，无 IPv6 记 none）`,
    `C=$(curl -s -6 --max-time 4 "${v6Target}" 2>/dev/null || echo none)`,
    `# ④ 代理变量：只取白名单变量名，不取值`,
    `D=$(printenv | cut -d= -f1 | grep -iE '^((https?|all|no)_proxy|${envBaseKey})$' | paste -sd, - || true)`,
    `# ⑤ 本地计算两个布尔状态（严格校验官方主机名，不上传变量原值）`,
    `E1=$(printf '%s' "$NO_PROXY$no_proxy" | grep -qi localhost && echo 1 || echo 0)`,
    `E2=$(printf '%s' "$${envBaseKey}" | grep -qE '^$|^https://api\\.anthropic\\.com(:443)?(/.*)?$' && echo 1 || echo 0)`,
    `# 回传到本页会话（只含以上 5 类检查结果）`,
    `curl -s -f -X POST "${cleanOrigin}/api/cli-session/$T" \\`,
    `  --data-urlencode "a=$A" --data-urlencode "b=$B" --data-urlencode "c=$C" \\`,
    `  --data-urlencode "d=$D" --data "e1=$E1&e2=$E2" 2>/dev/null || echo "回传失败：请检查网络连接或令牌是否过期"`,
  ].join('\n');

  const powershell = [
    `# IPQC · Claude Code 只读核对（PowerShell 7+ · 令牌 ${token}，2 分钟内有效）`,
    `# 全程只读：不改设置、不下载脚本；异常只印固定提示，避免泄露代理凭据`,
    `$T = '${token}'`,
    `# ① api.anthropic.com 出口：只取 ip / loc / colo`,
    `try { $A = ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 6 https://api.anthropic.com/cdn-cgi/trace).Content -split "\`n" | Where-Object { $_ -match '^(ip|loc|colo)=' }) -join '&' } catch { $A = '' }`,
    `# ② 直连本站观测：-NoProxy 只打本站（绝不对 Anthropic 使用）`,
    `try { $B = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -NoProxy "${cleanOrigin}/api/whoami?f=ip").Content.Trim() } catch { $B = '' }`,
    `# ③ 终端 IPv6 出口`,
    `try { $C = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 4 "${v6Target}").Content.Trim() } catch { $C = 'none' }`,
    `# ④ 代理变量：只取白名单变量名，不取值`,
    `$D = (Get-ChildItem Env: | Where-Object { $_.Name -match '^((https?|all|no)_proxy|${envBaseKey})$' }).Name -join ','`,
    `# ⑤ 本地计算两个布尔状态（严格校验官方主机名）`,
    `$E1 = [int]("$env:NO_PROXY" -match 'localhost')`,
    `$E2 = [int]([string]::IsNullOrEmpty($env:${envBaseKey}) -or ($env:${envBaseKey} -match '^https://api\\.anthropic\\.com(:443)?(/.*)?$'))`,
    `# 回传到本页会话`,
    `try { Invoke-RestMethod -Method Post "${cleanOrigin}/api/cli-session/$T" -Body @{a=$A;b=$B;c=$C;d=$D;e1=$E1;e2=$E2} | Out-Null; Write-Output 'IPQC 终端只读核对已回传到网页。' } catch { Write-Output '回传失败：请检查网络连接或令牌是否过期' }`,
  ].join('\n');

  const simpleUrl = `${cleanOrigin}/cli?t=${token}`;
  const simpleCurl = `curl -s "${simpleUrl}"`;
  const simpleSilentCurl = `curl -fsS -o /dev/null "${simpleUrl}" && echo "IPQC 终端出口已回传，请回网页查看结果。"`;

  const claudeCodePrompts = {
    simple: buildClaudeCodePrompt(simpleSilentCurl, 'simple'),
    unix: buildClaudeCodePrompt(unix, 'deep'),
    powershell: buildClaudeCodePrompt(powershell, 'deep'),
  };
  const claudeCodePrompt = claudeCodePrompts.unix;

  return { unix, powershell, simpleCurl, claudeCodePrompt, claudeCodePrompts };
}

/* ============================================================================
 * 4. 100% 本地报错对照器（零上传，支持 6 类常见报错 + 自由粘贴）
 * ========================================================================== */

export type ErrorPresetId = '403' | 'captcha' | 'cli' | '429' | 'oauth' | 'disabled';

export interface ErrorPresetChip {
  id: ErrorPresetId;
  label: string;
  domId?: string;
  sampleText: string;
  triageSymptom?: TriageSymptomId;
}

export const ERROR_PRESETS: readonly ErrorPresetChip[] = [
  {
    id: '403',
    label: '出现 403',
    domId: 'triage-403',
    triageSymptom: '403',
    sampleText: 'HTTP 403 Forbidden\n{"error":{"type":"forbidden","message":"Request not allowed"}}',
  },
  {
    id: 'captcha',
    label: '老弹人机验证',
    domId: 'triage-captcha',
    triageSymptom: 'captcha',
    sampleText: 'Cloudflare Turnstile: Verify you are human (challenge loop / error 1020)',
  },
  {
    id: 'cli',
    label: 'Claude Code 报错',
    domId: 'triage-cli',
    triageSymptom: 'cli',
    sampleText: 'Claude Code CLI: Unable to connect to api.anthropic.com (ECONNRESET / fetch failed)',
  },
  {
    id: '429',
    label: '429 用量限制',
    sampleText: 'Error 429: You have reached your message limit. Your limit will reset later.',
  },
  {
    id: 'oauth',
    label: 'OAuth 回调卡住',
    sampleText: 'OAuth error: callback did not complete — failed to connect to localhost:54545 (ECONNREFUSED 127.0.0.1)',
  },
  {
    id: 'disabled',
    label: '账号停用提示',
    sampleText: 'Your account has been disabled after an automatic review of your recent activities.',
  },
];

export interface MatchedErrorSignal {
  label: string;
  value: string;
  tone: AiTone;
  jumpId?: string;
  actionTab?: 'paths';
}

export interface MatchedErrorCard {
  id: string;
  title: string;
  layer: string;
  officialTone: AiTone;
  officialText: string;
  signals: MatchedErrorSignal[];
  emptySignalNote?: string;
  links: Array<{ label: string; href: string; external?: boolean }>;
  boundaryNote?: string;
}

export function matchClaudeErrorsLocally(
  rawText: string,
  ctx: {
    phase: 'loading' | 'ready' | 'error';
    isScanning: boolean;
    view: AiPageView;
    assessment: AiEnvironmentAssessment | null;
    verdict: PlatformVerdict | null;
    report: IpReport | null;
    statusView: DerivedClaudeStatusView | null | undefined;
    statusLoading: boolean;
    cliDeep: CliDeepReport | null | undefined;
    maskIp: boolean;
  },
): MatchedErrorCard[] {
  const txt = rawText.trim();
  if (!txt) return [];

  const officialTone: AiTone = ctx.statusLoading
    ? 'neutral'
    : !ctx.statusView || ctx.statusView.isUnavailable
      ? 'neutral'
      : ctx.statusView.tone === 'ok'
        ? 'ok'
        : ctx.statusView.tone === 'bad'
          ? 'bad'
          : 'warn';
  const officialText = ctx.statusLoading
    ? '官方状态获取中…'
    : !ctx.statusView || ctx.statusView.isUnavailable
      ? '官方状态暂不可用，可直接查看 status.claude.com'
      : `Claude 官方状态 · ${ctx.statusView.badgeLabel}`;

  const scanEmptyNote = (scanState: 'scanning' | 'complete' | 'error') =>
    scanState === 'scanning'
      ? '本页仍在检测中，完成后会自动填入相关实测信号…'
      : scanState === 'error'
        ? '本页暂未能识别公网出口，请先检查网络连接后重测。'
        : undefined;

  const results: MatchedErrorCard[] = [];

  // 1. 账号被停用 / 封禁
  if (/disabled|suspended|deactivated|account has been|banned|停用|封禁/i.test(txt)) {
    results.push({
      id: 'disabled',
      title: '账号受限或停用类',
      layer: '账号层（本页网络实测无法解释）',
      officialTone,
      officialText,
      signals: [],
      emptySignalNote: '本页只测网络与浏览器，不对账号状态下结论，也无法通过换出口解除账号停用。',
      links: [
        { label: 'Anthropic 帮助中心 · 账号与申诉', href: 'https://support.claude.com/', external: true },
        { label: '稳定性分层说明', href: `${STABILITY_GUIDE_PATH}#layers` },
      ],
      boundaryNote: '请只走 Anthropic 官方申诉入口；切勿将账号凭证交给任何第三方「解封」服务。',
    });
  }

  // 2. 401 / 403 拒绝访问
  if (/\b40[13]\b|forbidden|not available in your (country|region)|unsupported.?(country|region)|request not allowed|地区不支持/i.test(txt)) {
    const tri = buildTriage({
      symptom: '403',
      phase: ctx.phase,
      isScanning: ctx.isScanning,
      view: ctx.view,
      assessment: ctx.assessment,
      verdict: ctx.verdict,
      statusView: ctx.statusView ?? null,
      statusLoading: ctx.statusLoading,
      maskIp: ctx.maskIp,
    });
    results.push({
      id: 'region403',
      title: '401 / 403 拒绝访问类',
      layer: '地区 / 出口层（需结合正文区分）',
      officialTone: tri.officialState === 'outage' ? 'bad' : tri.officialState === 'ok' ? 'ok' : 'neutral',
      officialText: tri.officialText,
      signals: tri.signals.map((s) => ({
        label: s.name,
        value: s.value,
        tone: s.tone,
        jumpId: s.targetId,
      })),
      emptySignalNote: tri.signals.length === 0 ? scanEmptyNote(tri.scanState) : undefined,
      links: [
        { label: '403 分层排查说明', href: `${STABILITY_GUIDE_PATH}#symptom-403` },
        { label: 'Anthropic 支持地区名单', href: 'https://www.anthropic.com/legal/supported-regions', external: true },
        { label: 'Claude 官方状态页', href: 'https://status.claude.com', external: true },
      ],
      boundaryNote:
        '401/403 必须结合响应正文判断：地区不支持、组织权限异常、Token 失效指向完全不同的层，不能仅靠状态码断定整个 IP 段被封。',
    });
  }

  // 3. 429 用量限制（反向分诊）
  if (/\b429\b|rate.?limit|message limit|usage limit|too many requests|用量|额度|上限/i.test(txt)) {
    results.push({
      id: 'limit429',
      title: '429 用量或频率限制类',
      layer: '用量层（与网络出口无关）',
      officialTone,
      officialText,
      signals: [],
      emptySignalNote: '反向分诊提示：429 / Message limit 属于账号套餐用量或官方限流，切换出口 IP 不会增加额度。',
      links: [
        { label: '429 反向分诊说明', href: `${STABILITY_GUIDE_PATH}#symptom-429` },
        { label: 'Anthropic 用量与套餐说明', href: 'https://support.claude.com/', external: true },
      ],
      boundaryNote: '无需为此反复切换出口 IP；频繁换出口反而会引入不必要的出口漂移记录。',
    });
  }

  // 4. OAuth 回调 / localhost 失败
  if (/oauth|localhost|callback|redirect_uri|127\.0\.0\.1|econnrefused/i.test(txt)) {
    const npStatus = ctx.cliDeep?.noProxyHasLocalhost;
    results.push({
      id: 'oauth',
      title: 'OAuth 本地回调失败类',
      layer: '终端本地回环（localhost）层',
      officialTone,
      officialText,
      signals: [
        npStatus === true
          ? { label: '终端 NO_PROXY', value: '已包含 localhost（终端回传）', tone: 'ok' }
          : npStatus === false
            ? { label: '终端 NO_PROXY', value: '未包含 localhost，可能拦截本地回调', tone: 'warn', actionTab: 'paths' }
            : { label: '终端 NO_PROXY', value: '尚未在终端核对，可切到「三端核对」跑一次只读命令', tone: 'neutral', actionTab: 'paths' },
      ],
      links: [
        { label: 'Claude Code 官方文档', href: 'https://docs.anthropic.com/', external: true },
      ],
      boundaryNote: '登录回调依赖本机 127.0.0.1 / localhost 环回通信，通常与公网出口 IP 质量无关。',
    });
  }

  // 5. 人机验证 / Turnstile / 1020
  if (/captcha|challenge|verify you are human|turnstile|\b1020\b|cloudflare|人机验证/i.test(txt)) {
    const tri = buildTriage({
      symptom: 'captcha',
      phase: ctx.phase,
      isScanning: ctx.isScanning,
      view: ctx.view,
      assessment: ctx.assessment,
      verdict: ctx.verdict,
      statusView: ctx.statusView ?? null,
      statusLoading: ctx.statusLoading,
      maskIp: ctx.maskIp,
    });
    const extraSignals: MatchedErrorSignal[] = tri.signals.map((s) => ({
      label: s.name,
      value: s.value,
      tone: s.tone,
      jumpId: s.targetId,
    }));
    if (ctx.report?.neighbor && ctx.report.neighbor.level !== 'unknown') {
      extraSignals.push({
        label: '/24 邻居标记',
        value: `${ctx.report.neighbor.flaggedCount} 个标记`,
        tone: ctx.report.neighbor.flaggedCount === 0 ? 'ok' : ctx.report.neighbor.flaggedCount <= 3 ? 'warn' : 'bad',
      });
    }
    results.push({
      id: 'captcha',
      title: '人机验证 / 边缘拦截类',
      layer: '边缘信誉与浏览器信号层',
      officialTone: tri.officialState === 'outage' ? 'bad' : tri.officialState === 'ok' ? 'ok' : 'neutral',
      officialText: tri.officialText,
      signals: extraSignals,
      emptySignalNote: extraSignals.length === 0 ? scanEmptyNote(tri.scanState) : undefined,
      links: [
        { label: '人机验证排查说明', href: `${STABILITY_GUIDE_PATH}#symptom-captcha` },
        { label: 'Claude 官方状态页', href: 'https://status.claude.com', external: true },
      ],
      boundaryNote: '共享机房段、邻居标记、随机噪声指纹扩展或频繁换出口都可能提高验证频率，具体触发阈值以边缘服务商规则为准。',
    });
  }

  // 6. Claude Code / 终端连接异常
  if (/claude.?code|econnreset|etimedout|fetch failed|unable to connect|proxy|\bcli\b/i.test(txt)) {
    const tri = buildTriage({
      symptom: 'cli',
      phase: ctx.phase,
      isScanning: ctx.isScanning,
      view: ctx.view,
      assessment: ctx.assessment,
      verdict: ctx.verdict,
      statusView: ctx.statusView ?? null,
      statusLoading: ctx.statusLoading,
      maskIp: ctx.maskIp,
    });
    results.push({
      id: 'cli',
      title: 'Claude Code 终端连接类',
      layer: '终端路由与接口连通层',
      officialTone: tri.officialState === 'outage' ? 'bad' : tri.officialState === 'ok' ? 'ok' : 'neutral',
      officialText: tri.officialText,
      signals: tri.signals.map((s) => ({
        label: s.name,
        value: s.value,
        tone: s.tone,
        jumpId: s.targetId,
      })),
      emptySignalNote: tri.signals.length === 0 ? scanEmptyNote(tri.scanState) : undefined,
      links: [
        { label: '终端割裂排查说明', href: `${STABILITY_GUIDE_PATH}#symptom-cli` },
        { label: 'Claude 官方状态页', href: 'https://status.claude.com', external: true },
      ],
      boundaryNote: '浏览器与终端常走不同出口；建议切到「三端核对」跑一次只读命令核对 api.anthropic.com 出口与代理变量名。',
    });
  }

  return results;
}

export function formatCountryShort(cc: string | null | undefined): string {
  if (!cc) return '';
  return countryCodeToZhName(cc) || cc;
}
