import { getTierMeta } from '@/components/ui/theme-tokens';
import { AI_RISK_TIERS } from '@/lib/scoring/ai-risk-rules';
import { SCORING_CONSTANTS, SCORING_TIERS } from '@/lib/scoring/rules-metadata';

/**
 * 首页三层独立判定流程图解（服务端直出响应式 HTML，随主题与规则元数据同步）
 */
export function ScoringPipelineDiagram() {
  const browserTags = ['WebRTC', 'DNS', 'IPv6', '时区语言'] as const;
  const platformTags = ['Claude', 'ChatGPT', 'Gemini'] as const;

  const principles = [
    {
      dotColor: 'var(--vivid-tier6)',
      text: '三类结论严格拆开',
    },
    {
      dotColor: 'var(--vivid-tier3)',
      text: `证据不足不出分（< ${SCORING_CONSTANTS.minEvidenceCount} 独立源）`,
    },
    {
      dotColor: 'var(--vivid-tier4)',
      text: '仅代表网络层信号',
    },
  ] as const;

  return (
    <figure
      className="panel-surface mt-6 overflow-hidden p-4 sm:p-6"
      aria-label="IPQC 三层独立判定流程示意图"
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
            IPQC 三层独立判定流程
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
            ipqc.cc · 公开规则
          </span>
          <span
            className="font-mono-qc rounded-full border px-2.5 py-0.5 font-medium"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
              color: 'var(--ink-secondary)',
            }}
          >
            三层拆开 · 逐笔溯源
          </span>
        </div>
      </div>

      {/* 3-Column Responsive Pipeline */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_auto_1fr_auto_1fr] lg:items-stretch">
        {/* Layer 1 */}
        <div
          className="flex flex-col justify-between rounded-xl border p-4"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
            borderTopWidth: '3px',
            borderTopColor: 'var(--vivid-tier6)',
          }}
        >
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span
                className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={{
                  background: 'var(--tone-ok-bg)',
                  color: 'var(--tone-ok)',
                }}
              >
                第 1 层 · 服务端核验
              </span>
              <span
                className="font-mono-qc text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {SCORING_TIERS.length} 档纯净度
              </span>
            </div>

            <div
              className="font-serif-qc mb-2.5 text-[15px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              1. IP 本身纯净度
            </div>

            <ul
              className="m-0 space-y-1.5 p-0 text-[12.5px] leading-[1.6]"
              style={{ color: 'var(--ink-secondary)', listStyle: 'none' }}
            >
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier6)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>公开黑名单：</strong>
                  <code className="font-mono-qc">ipsum / bitwire / DROP</code>
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier6)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>同 /24 邻段：</strong>
                  同段污染密度与 ASN 污染率
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier6)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>网络类型：</strong>
                  运营商、骨干网、机房、移动
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier6)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>原生 / 广播：</strong>
                  五大 RIR 登记国交叉比对
                </span>
              </li>
            </ul>
          </div>

          <div className="mt-4 space-y-2.5">
            <div className="grid grid-cols-6 gap-1" aria-label="六档纯净度色阶">
              {SCORING_TIERS.map((tier) => {
                const visual = getTierMeta(tier.grade);
                return (
                  <span
                    key={tier.grade}
                    title={`${tier.label}（${tier.range}）`}
                    className="h-1.5 rounded-full"
                    style={{ background: visual.vividVar }}
                  />
                );
              })}
            </div>
            <div
              className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-paper)',
              }}
            >
              <span style={{ color: 'var(--ink-muted)' }}>输出</span>
              <span
                className="font-mono-qc font-semibold"
                style={{ color: 'var(--tone-ok)' }}
              >
                0–{SCORING_CONSTANTS.baseScore} 分 + 硬上限封顶
              </span>
            </div>
          </div>
        </div>

        {/* Connector 1 -> 2 */}
        <div
          aria-hidden="true"
          className="flex items-center justify-center py-0.5 text-[15px] font-semibold lg:py-0"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span className="hidden lg:inline">→</span>
          <span className="lg:hidden">↓</span>
        </div>

        {/* Layer 2 */}
        <div
          className="flex flex-col justify-between rounded-xl border p-4"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
            borderTopWidth: '3px',
            borderTopColor: 'var(--vivid-tier5)',
          }}
        >
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span
                className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={{
                  background: 'var(--tone-tier5-bg)',
                  color: 'var(--tone-tier5)',
                }}
              >
                第 2 层 · 仅本地计算
              </span>
              <span
                className="font-mono-qc text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                绝不回传
              </span>
            </div>

            <div
              className="font-serif-qc mb-2.5 text-[15px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              2. 浏览器与传输环境
            </div>

            <ul
              className="m-0 space-y-1.5 p-0 text-[12.5px] leading-[1.6]"
              style={{ color: 'var(--ink-secondary)', listStyle: 'none' }}
            >
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier5)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>WebRTC STUN：</strong>
                  海外泄露与国内分流拆开
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier5)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>DNS 递归：</strong>
                  识别跨区解析与受限地区泄露
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier5)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>IPv4 / IPv6：</strong>
                  双栈优先级与出口归属一致
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier5)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>时区与语言：</strong>
                  系统特征与时钟自洽核验
                </span>
              </li>
            </ul>
          </div>

          <div className="mt-4 space-y-2.5">
            <div className="grid grid-cols-4 gap-1.5">
              {browserTags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md border px-1.5 py-1 text-center text-[10.5px] font-medium"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-paper)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  {tag}
                </span>
              ))}
            </div>
            <div
              className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-paper)',
              }}
            >
              <span style={{ color: 'var(--ink-muted)' }}>输出</span>
              <span
                className="font-mono-qc font-semibold"
                style={{ color: 'var(--tone-tier5)' }}
              >
                传输泄露 &amp; 自洽度清单
              </span>
            </div>
          </div>
        </div>

        {/* Connector 2 -> 3 */}
        <div
          aria-hidden="true"
          className="flex items-center justify-center py-0.5 text-[15px] font-semibold lg:py-0"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span className="hidden lg:inline">→</span>
          <span className="lg:hidden">↓</span>
        </div>

        {/* Layer 3 */}
        <div
          className="flex flex-col justify-between rounded-xl border p-4"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
            borderTopWidth: '3px',
            borderTopColor: 'var(--vivid-tier4)',
          }}
        >
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span
                className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={{
                  background: 'var(--tone-tier4-bg)',
                  color: 'var(--tone-tier4)',
                }}
              >
                第 3 层 · 独立专检
              </span>
              <span
                className="font-mono-qc text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                9 维权重
              </span>
            </div>

            <div
              className="font-serif-qc mb-2.5 text-[15px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              3. AI 平台网络层状态
            </div>

            <ul
              className="m-0 space-y-1.5 p-0 text-[12.5px] leading-[1.6]"
              style={{ color: 'var(--ink-secondary)', listStyle: 'none' }}
            >
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier4)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>Claude：</strong>
                  4 域名实测 · 401/403 · 终端对比
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier4)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>ChatGPT：</strong>
                  CF 网页 vs Azure API 分流排查
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier4)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>Gemini：</strong>
                  App / API 双轨名单 · IPv6 权重
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: 'var(--vivid-tier4)' }}
                />
                <span>
                  <strong style={{ color: 'var(--ink-primary)' }}>独立计分：</strong>
                  各站按风控敏感度映射 {AI_RISK_TIERS.length} 档
                </span>
              </li>
            </ul>
          </div>

          <div className="mt-4 space-y-2.5">
            <div className="grid grid-cols-3 gap-1.5">
              {platformTags.map((name) => (
                <span
                  key={name}
                  className="rounded-md px-2 py-1 text-center text-[11px] font-semibold"
                  style={{
                    background: 'var(--tone-tier4-bg)',
                    color: 'var(--tone-tier4)',
                  }}
                >
                  {name}
                </span>
              ))}
            </div>
            <div
              className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-paper)',
              }}
            >
              <span style={{ color: 'var(--ink-muted)' }}>输出</span>
              <span
                className="font-mono-qc font-semibold"
                style={{ color: 'var(--tone-tier4)' }}
              >
                独立风控分 &amp; 先改 3 件事
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Footer Principles */}
      <figcaption
        className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[11.5px]"
        style={{
          borderColor: 'var(--border-default)',
          background: 'var(--bg-elevated)',
        }}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {principles.map((item) => (
            <span
              key={item.text}
              className="inline-flex items-center gap-1.5 font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: item.dotColor }}
              />
              {item.text}
            </span>
          ))}
        </div>
        <span style={{ color: 'var(--ink-muted)' }}>
          账号历史 · 支付资料 · 使用行为另算
        </span>
      </figcaption>
    </figure>
  );
}
