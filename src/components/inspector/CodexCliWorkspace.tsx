'use client';

import {
  Check,
  ClipboardCopy,
  GitFork,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import {
  buildCodexAgentPrompt,
  CliLinkageWidget,
} from '@/components/ui/CliLinkageWidget';
import type { CliLinkageFeedback } from '@/types/ipqc';

export interface CodexCliWorkspaceProps {
  mounted: boolean;
  browserIp: string | null;
  browserGeo: string | null;
  browserScore: number | null;
  browserGradeLabel: string | null;
  maskIp: boolean;
  onLinkageResult: (feedback: CliLinkageFeedback) => void;
}

const READONLY_TERMINAL_CHECKS = [
  {
    id: 'ipqc-text',
    label: '终端出口纯净度报告（只读）',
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
    id: 'shell-proxy-env',
    label: '核查 Shell 大小写环境变量与 NO_PROXY',
    command: 'env | grep -i proxy',
    note: '核对 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY 及 NO_PROXY 是否包含 localhost,127.0.0.1（若只需查变量名避免打印值，改用 printenv | cut -d= -f1 | grep -iE \'^(https?|all|no)_proxy$\'）。',
  },
] as const;

export function CodexCliWorkspace({
  mounted,
  browserIp,
  browserGeo,
  browserScore,
  browserGradeLabel,
  maskIp,
  onLinkageResult,
}: CodexCliWorkspaceProps) {
  const { showToast } = useUi();
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (id: string, command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopiedId(id);
      showToast('已复制只读终端命令');
      setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1800);
    } catch {
      showToast('无法访问剪贴板，请手动选中复制', 'info');
    }
  };

  return (
    <section
      id="codex-cli-linkage"
      data-codex-cli-workspace="true"
      aria-label="网页 vs Codex CLI 终端出口只读联动与终端核对命令"
      className="mt-5 rounded-2xl border p-4 sm:p-5"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
    >
      <div className="mb-3.5 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Terminal className="h-4.5 w-4.5 shrink-0" style={{ color: 'var(--active-tone)' }} />
            <h2
              className="m-0 text-[16px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              网页 vs Codex CLI 终端出口只读联动
            </h2>
            <span
              className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                background: 'var(--tone-tier4-bg)',
                color: 'var(--tone-tier4)',
              }}
            >
              默认展开 · 实时回写评分
            </span>
          </div>
          <p
            className="m-0 mt-1 text-[12.5px] leading-[1.6]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <code className="font-mono-qc">chatgpt.com</code> 网页端走 Cloudflare，而 Codex CLI 请求的{' '}
            <code className="font-mono-qc">api.openai.com</code> 走 Azure 基础设施且读取当前 Shell 环境变量；直接在此核对双端出口一致性，结果自动回写到上方环境评估。
          </p>
        </div>

        <Link
          href="/cli"
          className="shrink-0 text-[12.5px] font-medium whitespace-nowrap underline underline-offset-4 transition-colors hover:text-[var(--ink-primary)]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          完整终端对比页 →
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Live Browser vs Codex CLI Comparison Widget */}
        <div
          className="min-w-0 rounded-xl border p-4 lg:col-span-7"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
          }}
        >
          {mounted ? (
            <CliLinkageWidget
              platform="chatgpt"
              browserIp={browserIp}
              browserGeo={browserGeo}
              browserScore={browserScore}
              browserGradeLabel={browserGradeLabel}
              maskIp={maskIp}
              variant="full"
              autoStart
              onLinkageResult={onLinkageResult}
              agentPromptLabel="复制给 Codex"
              agentPromptToastLabel="已复制给 Codex 的只读核对指令（2 分钟内有效）"
              buildAgentPrompt={buildCodexAgentPrompt}
              hideDirectProbe
            />
          ) : (
            <div className="flex flex-col gap-3">
              <div className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                对比<strong>浏览器</strong>与<strong>Codex CLI 终端</strong>访问{' '}
                <code className="font-mono-qc">ipqc.cc</code> 时的出口 IP，临时会话 2 分钟内有效，仅发送只读 HTTP GET 请求。
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div
                  className="rounded-xl border p-3.5"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                  }}
                >
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    网页出口（当前浏览器）
                  </div>
                  <div
                    aria-hidden="true"
                    data-nosnippet
                    className="skeleton-shimmer mt-2 h-5 w-32 rounded"
                  />
                  <div
                    aria-hidden="true"
                    data-nosnippet
                    className="skeleton-shimmer mt-2 h-3.5 w-24 rounded"
                  />
                </div>
                <div
                  className="rounded-xl border p-3.5"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                  }}
                >
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    终端出口（Codex CLI）
                  </div>
                  <div
                    className="font-mono-qc mt-2 text-[15px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    —.—.—.—
                  </div>
                  <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    页面就绪后自动生成一次性只读对比命令
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right: Read-only Terminal Quick Commands */}
        <div
          className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border p-4 lg:col-span-5"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
          }}
        >
          <div className="space-y-3">
            <div className="flex items-center gap-1.5 text-[13px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              <GitFork className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--active-tone)' }} />
              <span>Codex 终端只读核对命令</span>
            </div>

            {READONLY_TERMINAL_CHECKS.map((item) => {
              const isCopied = copiedId === item.id;
              return (
                <div
                  key={item.id}
                  className="rounded-lg border p-2.5"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    background: 'var(--bg-elevated)',
                  }}
                >
                  <div
                    className="text-[12px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {item.label}
                  </div>
                  <div
                    className="mt-1.5 flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <code
                      className="font-mono-qc min-w-0 flex-1 text-[11.5px] break-all"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {item.command}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopy(item.id, item.command)}
                      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded border px-2 text-[11px] font-semibold transition-colors hover:border-[var(--border-strong)]"
                      style={{
                        borderColor: isCopied ? 'var(--tone-ok)' : 'var(--border-default)',
                        background: isCopied ? 'var(--tone-ok-bg)' : 'var(--bg-elevated)',
                        color: isCopied ? 'var(--tone-ok)' : 'var(--ink-primary)',
                      }}
                    >
                      {isCopied ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <ClipboardCopy className="h-3 w-3" />
                      )}
                      <span>{isCopied ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                  <p
                    className="m-0 mt-1.5 text-[11px] leading-[1.55]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {item.note}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
