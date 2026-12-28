/**
 * Codex CLI / Codex App 本地只读报错归因引擎（纯前端静态规则 + 检测信号联动，零上传）。
 *
 * 严格遵循边界声明：
 * - 仅针对网络出口、本地环回端口、Shell 环境变量、多域名分流与浏览器环境提供客观排查；
 * - 不涉及账号历史、订阅额度、支付资料或所谓「降智检测」；
 * - 绝不包含任何第三方代理客户端名称或代理配置教程。
 */

import { maskIpsInText } from '@/components/ui/theme-tokens';
import type {
  AiEnvCheckKey,
  AiEnvironmentAssessment,
  CliLinkageFeedback,
  PlatformVerdict,
} from '@/types/ipqc';

export type CodexSymptomId =
  | 'oauth_1455'
  | 'region_403'
  | 'web_ok_cli_fail'
  | 'rate_limit_429'
  | 'turnstile_reset';

export interface CodexCauseItem {
  title: string;
  layer: string;
  detail: string;
}

export interface CodexReadOnlyStep {
  title: string;
  detail: string;
  command?: string;
}

export interface CodexSymptomDef {
  id: CodexSymptomId;
  shortLabel: string;
  tag: string;
  title: string;
  summary: string;
  causes: readonly CodexCauseItem[];
  readOnlySteps: readonly CodexReadOnlyStep[];
  linkedCheckKeys: readonly AiEnvCheckKey[];
  highlightCliLinkage: boolean;
  boundaryNote: string;
}

export interface CodexLiveSignal {
  id: string;
  label: string;
  value: string;
  tone: 'ok' | 'warn' | 'bad' | 'neutral';
  target: 'cli' | 'matrix' | 'check';
  checkKey?: AiEnvCheckKey;
}

export const CODEX_SYMPTOMS: readonly CodexSymptomDef[] = [
  {
    id: 'oauth_1455',
    shortLabel: 'OAuth 1455 回调失败',
    tag: 'localhost:1455',
    title: 'OAuth 登录无响应 / localhost:1455/auth/callback 回调失败',
    summary:
      'Codex CLI 通过本机浏览器完成 OAuth 授权后，需要回跳到本机 127.0.0.1 / localhost 的 1455 端口；若本地环回被转发、端口被占或会话隔离，回调就会超时或连接被拒。',
    causes: [
      {
        title: 'NO_PROXY 未放行本地环回地址',
        layer: '本地环回与环境变量',
        detail:
          '浏览器或终端设置了全局转发变量，但 NO_PROXY / no_proxy 未包含 localhost 与 127.0.0.1，导致本机回调请求被送往上游链路而非本机监听进程。',
      },
      {
        title: '本机 1455 端口被残留进程占用或受防火墙拦截',
        layer: '本地端口状态',
        detail:
          '上一次未正常退出的 Codex 登录进程或其它本地服务仍占用 1455 端口，导致新的 OAuth 回调监听失败或返回错乱响应。',
      },
      {
        title: '浏览器与终端处于隔离网络或远端 SSH / 容器会话',
        layer: '会话与出口隔离',
        detail:
          '在远端服务器、WSL 隔离网络或容器内执行登录命令时，宿主机浏览器访问 localhost:1455 无法直达容器内进程；或者浏览器与终端出口不同导致授权态异常。',
      },
    ],
    readOnlySteps: [
      {
        title: '只读核查代理与 NO_PROXY 环境变量名',
        detail:
          '先仅查看变量名是否存在（不打印变量值避免暴露凭据），确认是否漏配 NO_PROXY 或存在大小写混用；如需查看具体是否包含 localhost,127.0.0.1，可在可信本机终端核对。',
        command: "printenv | cut -d= -f1 | grep -iE '^(https?|all|no)_proxy$'",
      },
      {
        title: '只读检查本机 1455 端口监听与占用状态',
        detail:
          '在 macOS / Linux 本机终端核对 1455 端口当前监听进程，确认是由本次 Codex 登录进程监听且未被残留进程占用。',
        command: 'lsof -nP -iTCP:1455 -sTCP:LISTEN',
      },
      {
        title: '比对浏览器与 Codex 终端公网出口是否一致',
        detail:
          '使用上方「网页 vs Codex CLI 终端出口只读联动」核对两边出口；若在 SSH 远端或容器内使用，确认官方是否支持设备码登录或需按正常本地环回可达方式访问。',
      },
    ],
    linkedCheckKeys: ['routing_parity', 'browser_integrity'],
    highlightCliLinkage: true,
    boundaryNote:
      '本地端口占用、系统防火墙策略及 SSH/容器拓扑属于本机操作系统范畴，在线检测无法直接读取，请结合上方只读命令在本机核对。',
  },
  {
    id: 'region_403',
    shortLabel: '403 / 地区不支持',
    tag: '403 Forbidden',
    title: '403 Forbidden 或提示地区不支持（unsupported_country_region_territory）',
    summary:
      'OpenAI 返回 403 通常来自两类完全不同的原因：出口归属地位于 OpenAI 不支持地区名单，或出口虽在支持地区但命中黑名单、商业 VPN 与高污染机房 ASN 拦截。',
    causes: [
      {
        title: '出口归属国家命中 OpenAI 不支持地区名单',
        layer: '地区合规层',
        detail:
          'api.openai.com/compliance/cookie_requirements 或 chatgpt.com 边缘节点识别到的出口国家不在 OpenAI 官方支持服务区域内，会在合规层直接拒访。',
      },
      {
        title: '支持地区内命中机房 ASN、商业 VPN 或公开黑名单',
        layer: 'IP 信誉与边缘风控',
        detail:
          '即使出口位于美国、日本或新加坡等支持地区，高复用公共 VPS 机房段、商业 VPN 共享出口或命中活跃黑名单的地址仍可能触发边缘 403 拒绝。',
      },
      {
        title: '终端与网页走了不同地区的出口',
        layer: '终端分流层',
        detail:
          '网页实测显示支持地区，但 Codex CLI 所在终端会话实际落回了受限地区出口或双栈 IPv6 归属到了受限区域。',
      },
    ],
    readOnlySteps: [
      {
        title: '在报错终端直测 OpenAI 合规探测接口',
        detail:
          '直接用终端发送一次只读 GET 请求到 OpenAI 公开合规端点，确认命令行实际出口看到的地区响应状态，而非只看浏览器结果。',
        command: 'curl -sS https://api.openai.com/compliance/cookie_requirements',
      },
      {
        title: '在报错终端获取纯文本出口纯净度报告',
        detail:
          '核对终端出口 IP 归属国、ASN 类型（住宅/机房）、原生或广播登记以及 9 项实时黑名单命中情况；双栈环境可分别用 curl -4 与 curl -6 交叉核对。',
        command: 'curl -s https://ipqc.cc',
      },
      {
        title: '对照上方「地区支持」与「IP 类型与信誉」体检卡',
        detail:
          '若地区合规且未命中黑名单，但接口仍返回 403，需进一步排查组织权限、API Key 作用域或账号状态等服务端原因。',
      },
    ],
    linkedCheckKeys: ['region', 'ip_reputation', 'ipv6_stack'],
    highlightCliLinkage: true,
    boundaryNote:
      '本项仅区分网络出口的地区名单与 IP 信誉/机房特征；API Key 权限范围、组织风控及账号资格需在 OpenAI 官方控制台核查。',
  },
  {
    id: 'web_ok_cli_fail',
    shortLabel: '网页正常但 CLI 报错',
    tag: 'Web vs CLI 分裂',
    title: '网页 ChatGPT 正常但 Codex CLI 报错、挂起或连接超时',
    summary:
      'chatgpt.com（Cloudflare 边缘）与 api.openai.com（Azure 基础设施）承载链路不同，且桌面浏览器与终端 Shell 各自遵循不同的网络环境设置，极易出现单侧正常、单侧失败的分裂现象。',
    causes: [
      {
        title: 'chatgpt.com（Cloudflare）与 api.openai.com（Azure）分流不一致',
        layer: '多域名承载分裂',
        detail:
          '访问网页聊天走 Cloudflare 边缘节点，而 Codex CLI 发往 api.openai.com 与 platform.openai.com 的请求走 Azure 链路；按域名分流或路由异常会导致两边落入不同出口或单侧超时。',
      },
      {
        title: 'Shell 大小写环境变量缺失或仅单侧生效',
        layer: 'Shell 环境变量',
        detail:
          '桌面浏览器读取系统级网络设置，但 Node.js / Rust / curl 等命令行进程常依赖当前 Shell 的 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY（且部分工具严格区分大小写），新开终端或子 Shell 容易未继承。',
      },
      {
        title: 'IPv4 与 IPv6 双栈优先级差异',
        layer: '双栈选路',
        detail:
          '部分命令行客户端在双栈环境下优先尝试 IPv6，而浏览器回退到了 IPv4；若 IPv6 出口不可达或跨区，CLI 就会表现为连接超时或地区报错。',
      },
    ],
    readOnlySteps: [
      {
        title: '先运行上方「网页 vs Codex CLI 终端出口只读联动」',
        detail:
          '复制 2 分钟有效的只读 curl 对比命令到报错终端执行，10 秒确认终端访问 ipqc.cc 与浏览器访问是否落在同一个出口 IP。',
      },
      {
        title: '只读核查当前 Shell 代理变量与大小写成对情况',
        detail:
          '仅输出变量名以避免泄露敏感凭据，确认 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY 及对应小写变量是否按预期存在，以及是否遗漏 NO_PROXY。',
        command: "printenv | cut -d= -f1 | grep -iE '^(https?|all|no)_proxy$'",
      },
      {
        title: '分别验证终端 IPv4 与 IPv6 出口归属',
        detail:
          '分别使用 -4 与 -6 强制指定协议族做只读查询，排查是否因 IPv6 优先选路导致 CLI 超时或跨区。',
        command: 'curl -4 -s https://ipqc.cc && curl -6 -s https://ipqc.cc',
      },
    ],
    linkedCheckKeys: ['routing_parity', 'ipv6_stack', 'dns_leak'],
    highlightCliLinkage: true,
    boundaryNote:
      '本页仅提供只读对比与环境核查命令，不改动任何本机环境变量或网络配置，也不提供任何代理工具配置教程。',
  },
  {
    id: 'rate_limit_429',
    shortLabel: '429 限流 / 断流',
    tag: '429 / SSE 中断',
    title: '429 限流提示或长对话流式输出（SSE）中途断开',
    summary:
      '429 首先要区分账号额度/并发限制与网络侧共享出口污染；而流式中断则需同时排查同 /24 邻段信誉、出口频繁切换与到 api.openai.com 的链路延迟抖动。',
    causes: [
      {
        title: '账号订阅用量上限、RPM/TPM 并发限额或账单额度不足',
        layer: '账号与额度层（非网络层）',
        detail:
          '若返回体包含 insufficient_quota、usage_limit_reached 或明确的 RPM/TPM 提示，根因属于 OpenAI 账号侧额度与并发配额，与出口 IP 无关。',
      },
      {
        title: '高复用共享出口或同 /24 邻段异常邻居密度偏高',
        layer: '共享出口与邻段信誉',
        detail:
          '多人共用的公共机房或商业 VPN 出口在高峰期容易触发边缘频控或连坐降权，导致未达个人限额时也频繁收到 429 或临时拒绝。',
      },
      {
        title: 'api.openai.com 长连接延迟偏高或出口频繁跳变',
        layer: '传输稳定性',
        detail:
          'Codex CLI 依赖较长时间的流式响应连接；若到 api.openai.com 的握手耗时偏高、丢包或中途切换出口 IP，容易引发流式中断与重试循环。',
      },
    ],
    readOnlySteps: [
      {
        title: '先核对报错明细中的错误码（区分额度 vs 频控）',
        detail:
          'insufficient_quota 或订阅窗口限额属于账号配额问题，应先在 OpenAI 官方控制台查看额度与用量，无需反复折腾网络出口。',
      },
      {
        title: '核对上方「IP 类型与信誉」中的同 /24 异常邻居与 ASN 污染',
        detail:
          '查看当前出口是否属于高复用公共 VPS/共享出口，以及同 /24 邻段异常计数和 ASN 污染密度是否偏高。',
      },
      {
        title: '核对上方多域名矩阵中 api.openai.com 响应耗时与 7 日出口稳定性',
        detail:
          '若 api.openai.com 耗时显著高于其它节点或近 7 日频繁切换不同机房出口，建议先在终端用只读请求复测延迟。',
        command:
          'curl -sS -o /dev/null -w "http=%{http_code} ttfb=%{time_starttransfer}s total=%{time_total}s\\n" https://api.openai.com/compliance/cookie_requirements',
      },
    ],
    linkedCheckKeys: ['ip_reputation', 'ip_stability', 'routing_parity'],
    highlightCliLinkage: false,
    boundaryNote:
      '账号配额、组织 Tier、模型并发限制与服务端拥堵均属于 OpenAI 服务侧状态，网络检测无法替代官方账单与用量面板。',
  },
  {
    id: 'turnstile_reset',
    shortLabel: 'Turnstile / 连接重置',
    tag: 'Turnstile / Reset',
    title: '频繁触发 Turnstile 人机校验或 TLS / 连接重置',
    summary:
      '在 Codex App 或浏览器完成 OpenAI 登录授权时，chatgpt.com 的 Cloudflare 边缘会综合评估出口 ASN、黑名单、浏览器自动化特征与 WebRTC/DNS 跨区一致性。',
    causes: [
      {
        title: '机房 ASN、商业 VPN 或公开黑名单触发边缘挑战升级',
        layer: 'IP 信誉层',
        detail:
          'Cloudflare 对公共数据中心段、商业 VPN 出口以及高污染 /24 邻段天然敏感，容易将普通登录请求升级为反复 Turnstile 校验或直接重置连接。',
      },
      {
        title: '浏览器自动化特征、UA/平台冲突或系统时钟矛盾',
        layer: '浏览器环境层',
        detail:
          '存在 navigator.webdriver、无头浏览器标记、UA 与底层平台声明矛盾或本地时钟与网络时间偏差过大时，网页授权流程更容易陷入无限验证循环。',
      },
      {
        title: 'WebRTC 或递归 DNS 跨区泄露导致出口画像矛盾',
        layer: '传输泄露层',
        detail:
          '浏览器通过海外 STUN 暴露了另一公网地址，或递归 DNS 全部落入受限地区解析器，与主出口归属产生明显冲突。',
      },
    ],
    readOnlySteps: [
      {
        title: '逐项核对上方 9 维体检中的 4 个关键信号',
        detail:
          '重点查看「IP 类型与信誉」「浏览器特征」「DNS 泄露」与「WebRTC 泄露」，先定位究竟是机房/黑名单问题还是浏览器本地环境矛盾。',
      },
      {
        title: '检查系统时间自动同步与常规桌面浏览器环境',
        detail:
          '在常规非自动化桌面浏览器中完成 OAuth 登录，核对是否启用了改写 UA/平台属性的扩展，并确认系统时钟与网络时间保持同步。',
      },
      {
        title: '核对 7 日出口稳定性，避免登录前后高频切换出口',
        detail:
          '授权过程若发生出口切换，容易导致会话校验失败或重复弹出 Turnstile 挑战；可结合下方「出口 IP 稳定性历史」核查近期变动记录。',
      },
    ],
    linkedCheckKeys: ['ip_reputation', 'browser_integrity', 'dns_leak', 'webrtc_leak'],
    highlightCliLinkage: false,
    boundaryNote:
      '浏览器本地只读信号仅在你的设备内存完成校验，绝不上传至服务器；本页仅做客观诱因定位，不涉及任何验证干扰或代理配置说明。',
  },
];

const SYMPTOM_PATTERNS: ReadonlyArray<{ id: CodexSymptomId; re: RegExp }> = [
  {
    id: 'oauth_1455',
    re: /1455|auth\/callback|oauth|localhost:1455|127\.0\.0\.1:1455|eaddrinuse|callback|login.*hang|回调/i,
  },
  {
    id: 'region_403',
    re: /\b403\b|forbidden|unsupported[_\s-]?country|region[_\s-]?not[_\s-]?supported|country.*not.*supported|地区不支持|地区受限|cookie_requirements/i,
  },
  {
    id: 'web_ok_cli_fail',
    re: /etimedout|econnrefused|enotfound|fetch failed|timed?\s*out|api\.openai\.com|http_proxy|https_proxy|all_proxy|no_proxy|cli.*报错|终端.*超时|网页正常/i,
  },
  {
    id: 'rate_limit_429',
    re: /\b429\b|rate[_\s-]?limit|too many requests|insufficient_quota|usage_limit|stream.*(?:closed|interrupt|ended)|sse|限流|断流|流式中断/i,
  },
  {
    id: 'turnstile_reset',
    re: /turnstile|captcha|cf-ray|challenge|econnreset|socket hang up|tls|ssl|connection reset|人机|验证循环|连接重置/i,
  },
];

/**
 * 100% 本地只读关键字匹配：根据开发者粘贴的报错片段返回命中的症状 ID 列表（最多 5 项，零网络传输）。
 */
export function matchCodexErrorText(rawInput: string): CodexSymptomId[] {
  const trimmed = rawInput.trim();
  if (!trimmed) return [];
  const hits: CodexSymptomId[] = [];
  for (const { id, re } of SYMPTOM_PATTERNS) {
    if (re.test(trimmed)) {
      hits.push(id);
    }
  }
  return hits;
}

function checkStatusToTone(status: string | undefined): CodexLiveSignal['tone'] {
  if (status === 'pass') return 'ok';
  if (status === 'warn' || status === 'notice') return 'warn';
  if (status === 'fail') return 'bad';
  return 'neutral';
}

/**
 * 将当前页面实测结果动态映射到所选 Codex 症状的只读对照信号条（所有含 IP 文本强制脱敏）。
 */
export function buildCodexLiveSignals(
  symptomId: CodexSymptomId,
  input: {
    assessment: AiEnvironmentAssessment | null;
    verdict: PlatformVerdict | null;
    cliLinkage: CliLinkageFeedback | null;
    maskIp: boolean;
  },
): CodexLiveSignal[] {
  const symptom = CODEX_SYMPTOMS.find((item) => item.id === symptomId);
  if (!symptom) return [];

  const { assessment, verdict, cliLinkage, maskIp } = input;
  const m = (text: string) => maskIpsInText(text, maskIp);
  const checkMap = new Map((assessment?.checks ?? []).map((c) => [c.key, c]));
  const signals: CodexLiveSignal[] = [];

  if (symptom.highlightCliLinkage) {
    if (cliLinkage?.status === 'matched') {
      signals.push({
        id: 'cli-linkage',
        label: '网页 vs 终端出口',
        value: '已回传 · 双端出口一致',
        tone: 'ok',
        target: 'cli',
      });
    } else if (cliLinkage?.status === 'mismatch') {
      signals.push({
        id: 'cli-linkage',
        label: '网页 vs 终端出口',
        value:
          cliLinkage.egressRelation === 'dual_stack_same_asn'
            ? '同 ASN 双栈（IPv4/IPv6 分流）'
            : '已回传 · 双端出口不一致',
        tone: 'warn',
        target: 'cli',
      });
    } else {
      signals.push({
        id: 'cli-linkage',
        label: '网页 vs 终端出口',
        value: '尚未运行终端对比（点此去核对）',
        tone: 'neutral',
        target: 'cli',
      });
    }
  }

  const apiEp = verdict?.endpoints?.find((ep) => ep.host === 'api.openai.com') ?? null;
  if (apiEp && (symptomId === 'region_403' || symptomId === 'web_ok_cli_fail' || symptomId === 'rate_limit_429')) {
    const latency =
      typeof apiEp.latencyMs === 'number' && apiEp.latencyMs >= 0
        ? ` · ${apiEp.latencyMs >= 1000 ? `${(apiEp.latencyMs / 1000).toFixed(2)}s` : `${Math.round(apiEp.latencyMs)}ms`}`
        : '';
    signals.push({
      id: 'api-openai',
      label: 'api.openai.com 实测',
      value: `${m(apiEp.detail)}${latency}`,
      tone:
        apiEp.status === 'ok'
          ? 'ok'
          : apiEp.status === 'slow'
            ? 'warn'
            : apiEp.status === 'restricted' || apiEp.status === 'blocked'
              ? 'bad'
              : 'neutral',
      target: 'matrix',
    });
  }

  for (const key of symptom.linkedCheckKeys) {
    const check = checkMap.get(key);
    if (!check) continue;
    signals.push({
      id: `check-${key}`,
      label: check.title,
      value: m(check.currentValue),
      tone: checkStatusToTone(check.status),
      target: 'check',
      checkKey: key,
    });
  }

  return signals;
}

/* ============================================================================
 * Codex 终端只读核对命令与安全脱敏构造（统一口径，零凭据泄露）
 * ========================================================================== */

export const CODEX_COMPACT_SYMPTOM_LABELS: Readonly<Record<CodexSymptomId, string>> = {
  oauth_1455: 'OAuth 1455',
  region_403: '403 地区',
  web_ok_cli_fail: '网页正常/CLI 报错',
  rate_limit_429: '429 限流',
  turnstile_reset: 'Turnstile',
};

export interface CodexSupplementalCommand {
  id: 'ipqc-text' | 'openai-compliance' | 'shell-proxy-env-names';
  label: string;
  command: string;
  note: string;
}

export const CODEX_SUPPLEMENTAL_COMMANDS: readonly CodexSupplementalCommand[] = [
  {
    id: 'ipqc-text',
    label: '终端出口纯净度报告',
    command: 'curl -s https://ipqc.cc',
    note: '查看终端公网 IP、ASN 类型、归属与黑名单；双栈核对可分别运行 curl -4 -s https://ipqc.cc 与 curl -6 -s https://ipqc.cc。',
  },
  {
    id: 'openai-compliance',
    label: '直测 api.openai.com 合规响应',
    command: 'curl -sS https://api.openai.com/compliance/cookie_requirements',
    note: '核对 Codex CLI 实际访问 api.openai.com 时的地区放行响应，区分地区限制与账号或密钥异常。',
  },
  {
    id: 'shell-proxy-env-names',
    label: '只列代理与 NO_PROXY 变量名（不打印凭据原值）',
    command: "printenv | cut -d= -f1 | grep -iE '^(https?|all|no)_proxy$'",
    note: '仅列出已设置的变量名，不输出代理凭据原值，用于核对大小写变量是否成对及是否遗漏 NO_PROXY。',
  },
];

export interface CodexTerminalCommands {
  simpleCurl: string;
  simpleCurlPreview: string;
  codexPrompt: string;
  codexPromptPreview: string;
}

/** 开启打码时，把命令预览里的临时令牌 ?t=xxxx 脱敏显示为 ?t=****（复制仍使用真实命令） */
export function maskCliSessionToken(text: string, maskIp: boolean): string {
  if (!maskIp) return text;
  return text.replace(/([?&]t=)[a-zA-Z0-9_-]+/g, '$1****');
}

/**
 * 构造 Codex 终端核对的两种模式命令：
 * 1) simpleCurl：用户在本地终端运行的单条只读对比 curl；
 * 2) codexPrompt：复制给 Codex 执行的静默指令，强制附带 -o /dev/null，绝不把明文 IP 回显进对话上下文。
 */
export function buildCodexTerminalCommands(
  origin: string,
  token: string,
  maskIp: boolean,
): CodexTerminalCommands {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const endpointUrl = `${cleanOrigin}/cli?t=${token}`;
  const simpleCurl = `curl -s "${endpointUrl}"`;
  const quietCurl = `curl -fsS -o /dev/null "${endpointUrl}" && echo "IPQC 终端出口已回传，请回网页查看结果。"`;

  const codexPrompt = [
    '请原样在我的本机终端里执行下面这条只读核对命令，2 分钟内完成。全程不要修改任何文件、环境变量或系统设置，不要读取或打印任何环境变量原值，也不要去掉 -o /dev/null（避免把服务端返回的明文 IP 与会话信息打印到对话上下文）：',
    '',
    quietCurl,
    '',
    '执行完后只需告诉我是否执行成功即可，不要打印响应原文，也不要自动修改配置，我会回到网页查看脱敏对照结果。注意：如果你运行在云端沙箱环境，测到的是云端机器的出口，不是我的电脑。',
  ].join('\n');

  return {
    simpleCurl,
    simpleCurlPreview: maskCliSessionToken(simpleCurl, maskIp),
    codexPrompt,
    codexPromptPreview: maskCliSessionToken(codexPrompt, maskIp),
  };
}
