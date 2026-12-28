'use client';

import {
  ArrowUpRight,
  Check,
  ClipboardCopy,
  Info,
  Lock,
  Search,
  Stethoscope,
  Terminal,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import {
  buildCodexLiveSignals,
  CODEX_SYMPTOMS,
  matchCodexErrorText,
  type CodexLiveSignal,
  type CodexSymptomId,
} from '@/lib/codex/error-matcher';
import type {
  AiEnvironmentAssessment,
  CliLinkageFeedback,
  PlatformVerdict,
} from '@/types/ipqc';

export interface CodexErrorMatcherProps {
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  cliLinkage: CliLinkageFeedback | null;
  maskIp: boolean;
  mounted?: boolean;
}

const SIGNAL_TONE_STYLE: Record<
  CodexLiveSignal['tone'],
  { bg: string; color: string; dot: string }
> = {
  ok: { bg: 'var(--tone-ok-bg)', color: 'var(--tone-ok)', dot: 'var(--vivid-tier6)' },
  warn: { bg: 'var(--tone-warn-bg)', color: 'var(--tone-warn)', dot: 'var(--vivid-tier3)' },
  bad: { bg: 'var(--tone-bad-bg)', color: 'var(--tone-bad)', dot: 'var(--vivid-tier1)' },
  neutral: { bg: 'var(--tone-neutral-bg)', color: 'var(--ink-secondary)', dot: 'var(--vivid-tier0)' },
};

export function CodexErrorMatcher({
  assessment,
  verdict,
  cliLinkage,
  maskIp,
  mounted = true,
}: CodexErrorMatcherProps) {
  const { showToast } = useUi();
  const [selectedId, setSelectedId] = useState<CodexSymptomId>('oauth_1455');
  const [rawQuery, setRawQuery] = useState('');
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const matchedIds = useMemo(() => matchCodexErrorText(rawQuery), [rawQuery]);
  const activeId: CodexSymptomId =
    matchedIds.length > 0 && !matchedIds.includes(selectedId) ? matchedIds[0] : selectedId;
  const activeSymptom =
    CODEX_SYMPTOMS.find((item) => item.id === activeId) ?? CODEX_SYMPTOMS[0];

  const liveSignals = useMemo(
    () =>
      mounted
        ? buildCodexLiveSignals(activeSymptom.id, {
            assessment,
            verdict,
            cliLinkage,
            maskIp,
          })
        : [],
    [activeSymptom.id, assessment, cliLinkage, maskIp, mounted, verdict],
  );

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      showToast('已复制只读排查命令');
      setTimeout(() => {
        setCopiedCmd((cur) => (cur === cmd ? null : cur));
      }, 1800);
    } catch {
      showToast('无法访问剪贴板，请手动选中复制', 'info');
    }
  };

  const handleJumpSignal = (signal: CodexLiveSignal) => {
    if (typeof window === 'undefined') return;
    if (signal.target === 'cli') {
      document
        .getElementById('codex-cli-linkage')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (signal.target === 'matrix') {
      document
        .getElementById('codex-domain-matrix')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (signal.target === 'check' && signal.checkKey) {
      window.dispatchEvent(
        new CustomEvent('ipqc:open-check', { detail: { key: signal.checkKey } }),
      );
      document
        .getElementById(`qc-chk-${signal.checkKey}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  return (
    <section
      id="codex-error-matcher"
      data-codex-error-matcher="true"
      data-replay-block=""
      aria-label="Codex CLI 与 Codex App 高频报错本地归因器"
      className="mt-5 rounded-2xl border p-4 sm:p-5"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Stethoscope className="h-4.5 w-4.5 shrink-0" style={{ color: 'var(--active-tone)' }} />
            <h2
              className="m-0 text-[16px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              Codex 报错本地归因排查器
            </h2>
            <span
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                background: 'var(--tone-ok-bg)',
                color: 'var(--tone-ok)',
              }}
            >
              <Lock className="h-3 w-3" />
              <span>100% 本地只读 · 零上传</span>
            </span>
          </div>
          <p className="m-0 mt-1 text-[12.5px] leading-[1.55]" style={{ color: 'var(--ink-secondary)' }}>
            选择你在 Codex CLI 或 Codex App 遇到的报错症状，或在下方粘贴关键词做纯本地对照；结果自动联动上方实测信号。
          </p>
        </div>
      </div>

      {/* Local Keyword Filter (100% local, zero upload) */}
      <div className="mt-3.5" data-replay-block="">
        <label htmlFor="codex-error-local-input" className="sr-only">
          粘贴 Codex 报错关键词（纯本地匹配，零上传）
        </label>
        <div
          className="flex items-center gap-2 rounded-xl border px-3 py-2"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
          }}
        >
          <Search className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          <input
            id="codex-error-local-input"
            type="text"
            value={rawQuery}
            onChange={(e) => setRawQuery(e.target.value)}
            placeholder="可选：粘贴报错片段（如 localhost:1455、403、429、ETIMEDOUT、Turnstile），仅在本机匹配"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-[var(--ink-muted)]"
            style={{ color: 'var(--ink-primary)' }}
            autoComplete="off"
            spellCheck={false}
          />
          {rawQuery ? (
            <button
              type="button"
              onClick={() => setRawQuery('')}
              aria-label="清空报错关键词"
              className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        {rawQuery.trim() ? (
          <div className="mt-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
            {matchedIds.length > 0 ? (
              <span>
                本地匹配到 <strong>{matchedIds.length}</strong> 类症状，已在下方高亮：
                {matchedIds
                  .map((id) => CODEX_SYMPTOMS.find((s) => s.id === id)?.shortLabel)
                  .filter(Boolean)
                  .join('、')}
              </span>
            ) : (
              <span>
                未命中特定关键词，可直接点选下方 5 类高频症状核对；注意仅支持网络与环境层排查。
              </span>
            )}
          </div>
        ) : null}
      </div>

      {/* 5 Symptom Selector Tabs */}
      <div
        role="tablist"
        aria-label="Codex 5 类高频报错症状"
        className="mt-3.5 flex flex-wrap gap-2"
      >
        {CODEX_SYMPTOMS.map((item) => {
          const isSelected = activeSymptom.id === item.id;
          const isMatched = matchedIds.includes(item.id);
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`codex-symptom-panel-${item.id}`}
              id={`codex-symptom-tab-${item.id}`}
              onClick={() => setSelectedId(item.id)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-left text-[12.5px] font-semibold transition-all"
              style={
                isSelected
                  ? {
                      borderColor: 'var(--active-tone)',
                      background: 'color-mix(in srgb, var(--active-tone) 10%, var(--bg-paper))',
                      color: 'var(--ink-primary)',
                    }
                  : isMatched
                    ? {
                        borderColor: 'color-mix(in srgb, var(--tone-warn) 55%, var(--border-default))',
                        background: 'var(--tone-warn-bg)',
                        color: 'var(--ink-primary)',
                      }
                    : {
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-paper)',
                        color: 'var(--ink-secondary)',
                      }
              }
            >
              <span>{item.shortLabel}</span>
              <span
                className="font-mono-qc rounded px-1.5 py-[1px] text-[10.5px] font-medium"
                style={{
                  background: isSelected ? 'var(--bg-elevated)' : 'var(--bg-subtle)',
                  color: 'var(--ink-muted)',
                }}
              >
                {item.tag}
              </span>
            </button>
          );
        })}
      </div>

      {/* Active Symptom Detail Panel */}
      <div
        role="tabpanel"
        id={`codex-symptom-panel-${activeSymptom.id}`}
        aria-labelledby={`codex-symptom-tab-${activeSymptom.id}`}
        className="mt-4 rounded-xl border p-4"
        style={{
          borderColor: 'var(--border-default)',
          background: 'var(--bg-paper)',
        }}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3
            className="font-serif-qc m-0 text-[15.5px] font-bold"
            style={{ color: 'var(--ink-primary)' }}
          >
            {activeSymptom.title}
          </h3>
        </div>
        <p
          className="m-0 mt-1.5 text-[12.5px] leading-[1.65]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          {activeSymptom.summary}
        </p>

        {/* Live Scan Linkage Strip (client-only once mounted) */}
        {liveSignals.length > 0 ? (
          <div
            data-nosnippet
            data-replay-block=""
            className="mt-3.5 rounded-lg border p-3"
            style={{
              borderColor: 'var(--border-hairline)',
              background: 'var(--bg-elevated)',
            }}
          >
            <div
              className="mb-2 text-[11.5px] font-semibold"
              style={{ color: 'var(--ink-muted)' }}
            >
              本页实时检测信号联动（点击定位对应检测项）
            </div>
            <div className="flex flex-wrap gap-2">
              {liveSignals.map((sig) => {
                const st = SIGNAL_TONE_STYLE[sig.tone];
                return (
                  <button
                    key={sig.id}
                    type="button"
                    onClick={() => handleJumpSignal(sig)}
                    className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-[12px] transition-colors hover:border-[var(--border-strong)]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-paper)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: st.dot }}
                    />
                    <span className="shrink-0 font-semibold">{sig.label}：</span>
                    <span
                      className="truncate font-medium"
                      style={{ color: st.color }}
                      title={sig.value}
                    >
                      {sig.value}
                    </span>
                    <ArrowUpRight
                      className="h-3 w-3 shrink-0"
                      style={{ color: 'var(--ink-muted)' }}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Causes + Read-Only Steps 2-Column Grid */}
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Causes */}
          <div className="min-w-0 space-y-2.5">
            <div
              className="text-[12.5px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              常见客观成因拆解
            </div>
            <ul className="m-0 list-none space-y-2.5 p-0">
              {activeSymptom.causes.map((cause) => (
                <li
                  key={cause.title}
                  className="rounded-lg border p-3"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    background: 'var(--bg-elevated)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span
                      className="text-[13px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {cause.title}
                    </span>
                    <span
                      className="rounded px-1.5 py-[1px] text-[10.5px] font-medium"
                      style={{
                        background: 'var(--bg-subtle)',
                        color: 'var(--ink-muted)',
                      }}
                    >
                      {cause.layer}
                    </span>
                  </div>
                  <p
                    className="m-0 mt-1 text-[12px] leading-[1.6]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {cause.detail}
                  </p>
                </li>
              ))}
            </ul>
          </div>

          {/* Read-only Steps */}
          <div className="min-w-0 space-y-2.5">
            <div
              className="text-[12.5px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              只读排查顺序（不改动本机配置）
            </div>
            <ol className="m-0 list-none space-y-2.5 p-0">
              {activeSymptom.readOnlySteps.map((step, idx) => {
                const isCopied = Boolean(step.command && copiedCmd === step.command);
                return (
                  <li
                    key={step.title}
                    className="rounded-lg border p-3"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-elevated)',
                    }}
                  >
                    <div className="flex items-start gap-2">
                      <span
                        className="font-mono-qc mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                        style={{
                          background: 'var(--bg-subtle)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        {idx + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div
                          className="text-[13px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {step.title}
                        </div>
                        <p
                          className="m-0 mt-1 text-[12px] leading-[1.6]"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {step.detail}
                        </p>
                        {step.command ? (
                          <div
                            className="mt-2 flex flex-col gap-2 rounded-lg border px-2.5 py-1.5 sm:flex-row sm:items-center sm:justify-between"
                            style={{
                              borderColor: 'var(--border-default)',
                              background: 'var(--bg-paper)',
                            }}
                          >
                            <code
                              className="font-mono-qc w-full text-[11.5px] break-all sm:w-auto sm:min-w-0 sm:flex-1"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {step.command}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopyCommand(step.command!)}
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
                        ) : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>

        {/* Boundary Note */}
        <div
          className="mt-3.5 flex items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px] leading-[1.55]"
          style={{
            borderColor: 'var(--border-hairline)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-muted)',
          }}
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            <strong style={{ color: 'var(--ink-secondary)' }}>诊断边界：</strong>
            {activeSymptom.boundaryNote}
          </span>
        </div>
      </div>

      <div
        className="mt-2.5 flex items-center gap-1.5 text-[11.5px]"
        style={{ color: 'var(--ink-muted)' }}
      >
        <Terminal className="h-3.5 w-3.5 shrink-0" />
        <span>
          仅基于当前网络与浏览器环境层做客观诊断，不涉及账号历史/支付/行为，不做所谓「降智检测」。
        </span>
      </div>
    </section>
  );
}
