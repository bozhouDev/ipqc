import {
  AI_RISK_DISCLAIMER,
  AI_RISK_PLATFORM_WEIGHTS,
  AI_RISK_TIERS,
  type AiRiskColorToken,
} from '@/lib/scoring/ai-risk-rules';

const TIER_TOKEN_STYLES: Record<
  AiRiskColorToken,
  { tone: string; bg: string; border: string }
> = {
  ok: {
    tone: 'var(--tone-tier6)',
    bg: 'var(--tone-tier6-bg)',
    border: 'var(--vivid-tier6)',
  },
  info: {
    tone: 'var(--tone-tier4)',
    bg: 'var(--tone-tier4-bg)',
    border: 'var(--vivid-tier4)',
  },
  warn: {
    tone: 'var(--tone-tier3)',
    bg: 'var(--tone-tier3-bg)',
    border: 'var(--vivid-tier3)',
  },
  danger: {
    tone: 'var(--tone-tier2)',
    bg: 'var(--tone-tier2-bg)',
    border: 'var(--vivid-tier2)',
  },
  critical: {
    tone: 'var(--tone-tier1)',
    bg: 'var(--tone-tier1-bg)',
    border: 'var(--vivid-tier1)',
  },
};

const NINE_DIMENSIONS = [
  {
    title: '地区合规 & 4 域名 trace',
    detail: 'claude.ai / platform / console',
    dot: 'var(--vivid-tier6)',
  },
  {
    title: 'IP 纯净度 & /24 邻段',
    detail: '黑名单 · 家宽/未确认/骨干/机房 · 原生',
    dot: 'var(--vivid-tier6)',
  },
  {
    title: '401 / 403 & 路由一致',
    detail: 'api.anthropic.com 鉴权层探测',
    dot: 'var(--vivid-tier6)',
  },
  {
    title: 'DNS 递归泄露',
    detail: '识别受限地区或跨区解析',
    dot: 'var(--vivid-tier5)',
  },
  {
    title: 'WebRTC STUN 探测',
    detail: '海外泄露扣分 · 国内 0 扣分',
    dot: 'var(--vivid-tier5)',
  },
  {
    title: 'IPv6 双栈优先级',
    detail: '核对 IPv4 / IPv6 出口同区',
    dot: 'var(--vivid-tier5)',
  },
  {
    title: '时区与语言自洽度',
    detail: '中文习惯设上限 · 绝不标红',
    dot: 'var(--vivid-tier4)',
  },
  {
    title: '设备与时钟完整性',
    detail: '查自动化标记与时钟矛盾',
    dot: 'var(--vivid-tier4)',
  },
  {
    title: '7 日出口稳定性',
    detail: '监测机房段高频跨区跳变',
    dot: 'var(--vivid-tier4)',
  },
] as const;

/**
 * Claude IP 检测 9 维风控与终端联动流程图解（服务端直出响应式 HTML，动态同步规则元数据）
 */
export function ClaudeCheckFlowDiagram() {
  const cliMismatch = AI_RISK_PLATFORM_WEIGHTS.claude.cliMismatch;

  return (
    <figure
      className="panel-surface mt-5 overflow-hidden p-4 sm:p-6"
      aria-label="Claude IP 检测 9 维核查与 Claude Code 终端联动示意图"
    >
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border"
            style={{
              background: '#1A1916',
              borderColor: 'var(--border-default)',
            }}
          >
            <svg viewBox="0 0 64 64" width="18" height="18" fill="none">
              <circle cx="28" cy="28" r="14" stroke="#F5F2EB" strokeWidth="6.5" />
              <line
                x1="18.5"
                y1="18.5"
                x2="49"
                y2="49"
                stroke="#D9483B"
                strokeWidth="7"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <h3
            className="font-serif-qc m-0 text-[15.5px] font-bold sm:text-[16.5px]"
            style={{ color: 'var(--ink-primary)' }}
          >
            Claude IP 检测 9 维风控与终端联动架构
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span
            className="font-mono-qc rounded-full px-2.5 py-0.5 font-semibold"
            style={{
              background: 'var(--tone-ok-bg)',
              color: 'var(--tone-ok)',
            }}
          >
            公开风控规则
          </span>
          <span
            className="font-mono-qc rounded-full border px-2.5 py-0.5 font-medium"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
              color: 'var(--ink-secondary)',
            }}
          >
            ipqc.cc/claude
          </span>
        </div>
      </div>

      {/* Main Responsive Row: 9-Dimension Grid + Dual-Path Linkage */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1.65fr_auto_1fr] lg:items-stretch">
        {/* Left: 9-Dimension Matrix */}
        <div
          className="rounded-xl border p-3.5 sm:p-4"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span
              className="text-[13.5px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              浏览器端 9 维核查矩阵
            </span>
            <span
              className="font-mono-qc rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                background: 'var(--tone-ok-bg)',
                color: 'var(--tone-ok)',
              }}
            >
              4 域名 trace + 401/403 + 防泄露 + 自洽
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
            {NINE_DIMENSIONS.map((dim) => (
              <div
                key={dim.title}
                className="rounded-lg border px-2.5 py-2"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                }}
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: dim.dot }}
                  />
                  <span style={{ color: 'var(--ink-primary)' }}>{dim.title}</span>
                </div>
                <div
                  className="mt-0.5 text-[11px] leading-[1.45]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {dim.detail}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Connector */}
        <div
          aria-hidden="true"
          className="flex items-center justify-center py-0.5 text-[16px] font-bold lg:py-0"
          style={{ color: 'var(--tone-ok)' }}
        >
          <span className="hidden lg:inline">⇄</span>
          <span className="lg:hidden">⇅</span>
        </div>

        {/* Right: Claude Code CLI Dual-Path Linkage */}
        <div
          className="flex flex-col justify-between rounded-xl border p-3.5 sm:p-4"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span
                className="text-[13.5px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                Claude Code 终端只读联动
              </span>
              <span
                className="font-mono-qc rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={{
                  background: 'var(--tone-ok-bg)',
                  color: 'var(--tone-ok)',
                }}
              >
                双端一致性
              </span>
            </div>

            <div
              className="rounded-lg border px-3 py-2.5 font-mono text-[11.5px] leading-[1.6]"
              style={{
                background: '#0D1117',
                borderColor: 'var(--border-strong)',
                color: '#E6EDF3',
              }}
            >
              <div style={{ color: '#6EE7B7' }}>
                $ 只读临时命令（2 分钟有效 · 不下载脚本）
              </div>
              <div className="mt-0.5 break-all">
                curl -s &quot;https://ipqc.cc/cli?t=...&quot;
              </div>
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <div
                className="rounded-lg border px-2.5 py-2"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                }}
              >
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  浏览器出口 IP
                </div>
                <div
                  className="font-mono-qc mt-0.5 text-[12.5px] font-bold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  198.51.100.••
                </div>
              </div>
              <div
                className="rounded-lg border px-2.5 py-2"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                }}
              >
                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  终端 CLI 出口
                </div>
                <div
                  className="font-mono-qc mt-0.5 text-[12.5px] font-bold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  198.51.100.••
                </div>
              </div>
            </div>
          </div>

          <div className="mt-2.5 space-y-1.5 text-[11.5px]">
            <div
              className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 font-semibold"
              style={{
                background: 'var(--tone-ok-bg)',
                color: 'var(--tone-ok)',
              }}
            >
              <span>双端出口一致</span>
              <span className="font-mono-qc">0 扣分 · 实时回写</span>
            </div>
            <div
              className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 font-semibold"
              style={{
                background: 'var(--tone-tier2-bg)',
                color: 'var(--tone-tier2)',
              }}
            >
              <span>双端路由分裂</span>
              <span className="font-mono-qc">
                {cliMismatch.delta} 分
                {typeof cliMismatch.cap === 'number'
                  ? ` · 硬上限 ≤ ${cliMismatch.cap}`
                  : ''}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom: 5-Tier Risk Scale */}
      <div
        className="mt-3 rounded-xl border p-3.5"
        style={{
          borderColor: 'var(--border-default)',
          background: 'var(--bg-elevated)',
        }}
      >
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <span
            className="text-[12.5px] font-bold"
            style={{ color: 'var(--ink-primary)' }}
          >
            {AI_RISK_TIERS.length} 档风控标尺
          </span>
          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {AI_RISK_DISCLAIMER}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {AI_RISK_TIERS.map((tier) => {
            const st = TIER_TOKEN_STYLES[tier.colorToken];
            return (
              <div
                key={tier.tier}
                className="rounded-lg border px-3 py-2"
                style={{
                  borderColor: 'var(--border-default)',
                  background: st.bg,
                  borderLeftWidth: '3px',
                  borderLeftColor: st.border,
                }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span
                    className="text-[12px] font-bold"
                    style={{ color: st.tone }}
                  >
                    {tier.label}
                  </span>
                  <span
                    className="font-mono-qc text-[11px] font-semibold"
                    style={{ color: st.tone }}
                  >
                    {tier.range}
                  </span>
                </div>
                <div
                  className="mt-0.5 text-[11px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {tier.banLikelihoodLabel}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </figure>
  );
}
