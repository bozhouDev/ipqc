import { AI_RISK_PLATFORM_WEIGHTS } from '@/lib/scoring/ai-risk-rules';

export function CodexSignalTable() {
  const w = AI_RISK_PLATFORM_WEIGHTS.chatgpt;

  const scenarios = [
    {
      symptom: '网页 ChatGPT 正常但 Codex CLI 报错或超时',
      endpoint: 'chatgpt.com（Cloudflare）vs api.openai.com（Azure）',
      signals: '多域名跨国/同区出口分流、桌面浏览器与终端 CLI 出口 IP 不一致、IPv6 双栈跨区选路',
      rule: `跨国分流 ${w.splitRoutingCrossCountry.delta}（≤${w.splitRoutingCrossCountry.cap}） · 网页/终端不一致 ${w.cliMismatch.delta}（≤${w.cliMismatch.cap}） · IPv6 跨区 ${w.ipv6CrossCountry.delta}（≤${w.ipv6CrossCountry.cap}）`,
    },
    {
      symptom: 'OAuth 登录无响应 / localhost:1455 回调异常',
      endpoint: '浏览器会话 ↔ 本机 127.0.0.1:1455',
      signals: '网页与终端出口分裂、浏览器自动化/时钟矛盾、NO_PROXY 本地环回与 1455 端口占用（本机只读核查）',
      rule: `网页/终端不一致 ${w.cliMismatch.delta}（≤${w.cliMismatch.cap}） · 时钟矛盾 ${w.clockContradiction.delta}（≤${w.clockContradiction.cap}）`,
    },
    {
      symptom: 'Codex 报 403 Forbidden 或地区不支持',
      endpoint: 'api.openai.com/compliance/cookie_requirements',
      signals: '出口归属命中 OpenAI 不支持地区名单、活跃黑名单、商业 VPN 共享出口或接口返回拦截响应',
      rule: `受限地区 ${w.regionUnsupported.delta}（硬上限 ≤${w.regionUnsupported.cap}） · 活跃黑名单 ${w.blacklistActive.delta}（≤${w.blacklistActive.cap}） · 商业 VPN ${w.vpnOrBotProxy.delta}（≤${w.vpnOrBotProxy.cap}） · 接口拦截 ${w.apiBlockedUnknown.delta}（≤${w.apiBlockedUnknown.cap}）`,
    },
    {
      symptom: '429 频控或流式输出中途断开',
      endpoint: 'api.openai.com（长连接 / SSE 流）',
      signals: '高复用公共 VPS 机房段、同 /24 异常邻居高污染密度、ASN 污染密度偏高、7 日出口高频跳变（需先排除账号额度上限）',
      rule: `高复用 VPS ${w.dirtyVps.delta}（≤${w.dirtyVps.cap}） · /24 高污染 ${w.neighborHigh.delta}（≤${w.neighborHigh.cap}） · ASN 高污染 ${w.asnPollutionHigh.delta}（≤${w.asnPollutionHigh.cap}） · 高频跳变 ${w.hoppingHigh.delta}（≤${w.hoppingHigh.cap}）`,
    },
    {
      symptom: '授权阶段频繁 Turnstile 校验或连接重置',
      endpoint: 'chatgpt.com（Cloudflare 边缘）+ 浏览器本地环境',
      signals: '数据中心机房 ASN、自动化控制特征（webdriver/headless）、国外 STUN WebRTC 泄露、受限地区 DNS 泄露',
      rule: `骨干网 ${w.backboneTransit.delta}（不封顶） · 干净机房 ${w.datacenterClean.delta}（≤${w.datacenterClean.cap}） · 自动化特征 ${w.webdriverOrHeadless.delta}（≤${w.webdriverOrHeadless.cap}） · DNS 受限 ${w.dnsLeakUnsupported.delta}（≤${w.dnsLeakUnsupported.cap}） · WebRTC 泄露 ${w.webrtcGlobalLeak.delta}（≤${w.webrtcGlobalLeak.cap}）`,
    },
  ];

  return (
    <div className="panel-surface mt-4 overflow-hidden" data-codex-signal-table="true">
      <div
        className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-3 sm:px-5"
        style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
      >
        <h3 className="font-serif-qc m-0 text-[15.5px] font-bold">
          Codex CLI / App 五类高频异常与公开网络风控信号对照表
        </h3>
        <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          直接读取 OpenAI / ChatGPT 评分权重单一真源
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr
              className="border-b text-left text-[11.5px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-subtle)',
                color: 'var(--ink-muted)',
              }}
            >
              <th className="px-4 py-2.5 font-semibold whitespace-nowrap">常见 Codex 异常现象</th>
              <th className="px-4 py-2.5 font-semibold whitespace-nowrap">涉及链路与端点</th>
              <th className="px-4 py-2.5 font-semibold">IPQC 核查的客观信号</th>
              <th className="px-4 py-2.5 font-semibold">规则权重与上限</th>
            </tr>
          </thead>
          <tbody>
            {scenarios.map((row) => (
              <tr
                key={row.symptom}
                className="border-t"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <td className="px-4 py-2.5 align-top font-semibold">{row.symptom}</td>
                <td
                  className="font-mono-qc px-4 py-2.5 align-top text-[11.5px]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {row.endpoint}
                </td>
                <td className="px-4 py-2.5 align-top" style={{ color: 'var(--ink-secondary)' }}>
                  {row.signals}
                </td>
                <td
                  className="font-mono-qc px-4 py-2.5 align-top text-[11.5px] font-medium"
                  style={{ color: 'var(--tone-warn)' }}
                >
                  {row.rule}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div
        className="border-t px-4 py-2.5 text-[11.5px] leading-[1.6] sm:px-5"
        style={{
          borderColor: 'var(--border-hairline)',
          background: 'var(--bg-elevated)',
          color: 'var(--ink-muted)',
        }}
      >
        边界说明：本表分值实时同步 OpenAI 网络环境评分单一真源；本站仅检查网络与浏览器只读信号，明确不做「降智检测」，亦不代表账号历史、配额或支付状态。
      </div>
    </div>
  );
}
