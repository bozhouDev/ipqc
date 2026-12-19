import { AI_RISK_PLATFORM_WEIGHTS } from '@/lib/scoring/ai-risk-rules';

export function ChatGptSignalTable() {
  const w = AI_RISK_PLATFORM_WEIGHTS.chatgpt;

  const scenarios = [
    {
      symptom: '反复弹出 Cloudflare Turnstile 人机验证',
      endpoint: 'chatgpt.com（Cloudflare 边缘）',
      signals: '数据中心机房 ASN、高复用公共 VPS 网段、同 /24 邻居高污染密度、所属 ASN 污染密度偏高',
      rule: `骨干网 ${w.backboneTransit.delta}（不封顶） · 机房 ${w.datacenterClean.delta}（≤${w.datacenterClean.cap}） · 高复用 VPS ${w.dirtyVps.delta}（≤${w.dirtyVps.cap}） · /24 高污染 ${w.neighborHigh.delta}（≤${w.neighborHigh.cap}） · ASN 高污染 ${w.asnPollutionHigh.delta}（≤${w.asnPollutionHigh.cap}）`,
    },
    {
      symptom: '访问返回边缘 403 或拒绝服务',
      endpoint: 'chatgpt.com / api.openai.com',
      signals: '命中公开活跃黑名单（IPsum / Bitwire / 实时 DNSBL）、商业 VPN 共享出口、接口返回未明拦截响应',
      rule: `活跃黑名单 ${w.blacklistActive.delta}（≤${w.blacklistActive.cap}） · 商业 VPN ${w.vpnOrBotProxy.delta}（≤${w.vpnOrBotProxy.cap}） · 接口拦截 ${w.apiBlockedUnknown.delta}（≤${w.apiBlockedUnknown.cap}）`,
    },
    {
      symptom: '合规接口提示地区受限',
      endpoint: 'api.openai.com/compliance/cookie_requirements',
      signals: '出口归属国家命中 OpenAI 已知受限地区排除名单，或合规探测返回地区不支持标记',
      rule: `受限地区 ${w.regionUnsupported.delta}（硬上限 ≤${w.regionUnsupported.cap}）`,
    },
    {
      symptom: '网页正常但 Codex CLI / 脚本调用异常',
      endpoint: 'chatgpt.com（Cloudflare）vs api.openai.com（Azure）',
      signals: '多域名跨国出口分流、桌面浏览器出口与终端 CLI 出口 IP 落点不一致',
      rule: `跨国分流 ${w.splitRoutingCrossCountry.delta}（≤${w.splitRoutingCrossCountry.cap}） · 网页/终端不一致 ${w.cliMismatch.delta}（≤${w.cliMismatch.cap}）`,
    },
    {
      symptom: '浏览器端异常拦截或校验升级',
      endpoint: '浏览器本地只读环境',
      signals: '检测到自动化控制特征（navigator.webdriver / 无头模式）或系统时钟与网络时间底层矛盾',
      rule: `自动化特征 ${w.webdriverOrHeadless.delta}（≤${w.webdriverOrHeadless.cap}） · 时钟矛盾 ${w.clockContradiction.delta}（≤${w.clockContradiction.cap}）`,
    },
  ];

  return (
    <div className="panel-surface mt-4 overflow-hidden" data-chatgpt-signal-table="true">
      <div
        className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-3 sm:px-5"
        style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
      >
        <h3 className="font-serif-qc m-0 text-[15.5px] font-bold">
          ChatGPT / Codex 五类高频网络现象与公开风控信号对照表
        </h3>
        <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          直接读取 ChatGPT 评分权重单一真源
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
              <th className="px-4 py-2.5 font-semibold whitespace-nowrap">常见网络层现象</th>
              <th className="px-4 py-2.5 font-semibold whitespace-nowrap">对应端点与承载层</th>
              <th className="px-4 py-2.5 font-semibold">IPQC 检查的客观信号</th>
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
        边界说明：本页仅检查客观网络与浏览器只读信号，明确不做无统计可复现依据的「降智检测」，亦不构成账号安全保证。
      </div>
    </div>
  );
}
