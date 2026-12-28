'use client';

import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCopy,
  RefreshCw,
  Terminal,
  Timer,
} from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { formatDisplayIp, isPrivateOrLoopbackIp } from '@/components/ui/theme-tokens';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';
import { resolveCliEgressRelation } from '@/lib/datasets/ip-utils';
import { ANTHROPIC_DIRECT_CHECK_CMD } from '@/lib/probes/anthropic-probe-cmd';
import type { CliEgressRelation, CliLinkageFeedback, CliSession } from '@/types/ipqc';

type CliLinkagePlatform = 'claude' | 'chatgpt' | 'gemini';

interface CliLinkageWidgetProps {
  platform?: CliLinkagePlatform | null;
  browserIp?: string | null;
  browserGeo?: string | null;
  browserScore?: number | null;
  browserGradeLabel?: string | null;
  maskIp?: boolean;
  variant?: 'full' | 'compact' | 'modal';
  autoStart?: boolean;
  onLinkageResult?: (feedback: CliLinkageFeedback) => void;
  agentPromptLabel?: string;
  agentPromptToastLabel?: string;
  buildAgentPrompt?: (commandText: string) => string;
  hideDirectProbe?: boolean;
}

const PLATFORM_DIRECT_PROBE: Record<
  CliLinkagePlatform,
  {
    name: string;
    command: string;
    description: string;
    toastLabel: string;
  }
> = {
  claude: {
    name: 'Anthropic',
    command: ANTHROPIC_DIRECT_CHECK_CMD,
    description:
      '补充核对（仅核对 Anthropic 本次响应）：按域名分流时，先核对访问 api.anthropic.com 的实时出口 trace，再测鉴权接口状态码（401 仅说明本次无 Key 请求已到达鉴权层，403 仅说明本次请求被拒绝）',
    toastLabel: '已复制 Anthropic 接口核对命令',
  },
  chatgpt: {
    name: 'OpenAI',
    command: 'curl -sS https://api.openai.com/compliance/cookie_requirements',
    description:
      '补充核对（仅核对 OpenAI 合规响应）：用于确认终端或 Codex 访问 OpenAI 接口时的地区放行响应',
    toastLabel: '已复制 OpenAI 接口核对命令',
  },
  gemini: {
    name: 'Gemini',
    command:
      'curl -sS -o /dev/null -w "%{http_code}\\n" "https://generativelanguage.googleapis.com/v1beta/models?key=INVALID_TEST"',
    description:
      '补充核对（仅核对 Gemini API 本次响应）：测试无效占位 Key 时的状态码（400 仅说明本次请求已到达 Google 鉴权层，403 仅说明本次请求被拒绝，需结合出口地区综合判断）',
    toastLabel: '已复制 Gemini 接口核对命令',
  },
};

export function buildClaudeCodePrompt(commandText: string): string {
  return [
    '请在我当前本机终端中于 2 分钟内运行下面这条只读 curl 命令，对比终端与浏览器访问 ipqc.cc 的出口 IP：',
    commandText,
    '说明：此命令仅发送一次只读 GET 查询，不下载也不执行任何远端脚本，不会改动本地配置；令牌 2 分钟后自动失效。',
    '注意：请在本地终端运行；如果将此指令粘贴到云端 Agent（而非本机终端），它测得的是云端 Agent 自己运行环境的出口 IP，而非你的本机出口。',
  ].join('\n');
}

/** 仅用于 /claude：整合只读终端回传、api.anthropic.com 直测与脱敏环境变量名自查 */
export function buildClaudeCodeDiagnosePrompt(commandText: string): string {
  return [
    '请帮我做一次只读的网络出口核对，2 分钟内完成。全程不要修改任何文件、环境变量、配置或系统设置，也不要安装任何东西。',
    '1. 运行下面这条命令。它把本终端访问 ipqc.cc 的出口回传给我正在看的网页，用来和浏览器的出口对比：',
    commandText,
    '2. 运行下面这条命令，查看本终端访问 api.anthropic.com 时的出口地区，以及不带密钥请求时的状态码：',
    ANTHROPIC_DIRECT_CHECK_CMD,
    '3. 运行下面这条命令。它只列出已设置的变量名，不显示变量值（值里可能含账号或密码），请不要用其他方式输出变量值：',
    "printenv | cut -d= -f1 | grep -iE '^((https?|all|no)_proxy|anthropic_base_url)$'",
    '最后用三行总结：终端访问 ipqc.cc 的出口国家；访问 api.anthropic.com 的出口国家和状态码；第 3 步列出了哪些变量名（没有就写"无"）。只陈述结果，不要给修改建议，我会回网页自己对照。',
    '注意：请在我这台电脑的终端里运行。如果你运行在云端环境，测到的是云端机器的出口，不是我的电脑。',
  ].join('\n');
}

/** 仅用于 /codex：整合只读终端回传、api.openai.com 合规探测与脱敏环境变量名自查 */
export function buildCodexAgentPrompt(commandText: string): string {
  return [
    '请帮我做一次只读的 Codex 网络出口核对，2 分钟内完成。全程不要修改任何文件、环境变量、配置或系统设置，也不要安装任何软件。',
    '1. 运行下面这条命令，将本终端访问 ipqc.cc 的出口回传给我正在看的网页，用于和浏览器出口做只读对比：',
    commandText,
    '2. 运行下面这条命令，核对本终端访问 api.openai.com 时的合规地区响应：',
    'curl -sS https://api.openai.com/compliance/cookie_requirements',
    '3. 运行下面这条命令。它只列出已设置的变量名，不显示变量值（值里可能含凭据），请不要输出变量值：',
    "printenv | cut -d= -f1 | grep -iE '^(https?|all|no)_proxy$'",
    '最后用三行总结：终端访问 ipqc.cc 的出口国家；api.openai.com 合规探测的响应摘要；第 3 步列出了哪些变量名（没有就写"无"）。只陈述结果，不要给修改建议，我会回网页对照。',
    '注意：请在我这台电脑的本地终端里运行。如果你运行在云端沙箱环境，测到的是云端机器的出口，不是我的电脑。',
  ].join('\n');
}

export function CliLinkageWidget({
  platform,
  browserIp,
  browserGeo,
  browserScore,
  browserGradeLabel,
  maskIp = false,
  variant = 'full',
  autoStart = true,
  onLinkageResult,
  agentPromptLabel = '复制给 Claude Code',
  agentPromptToastLabel = '已复制给 Claude Code 的对比指令（2 分钟内有效）',
  buildAgentPrompt,
  hideDirectProbe = false,
}: CliLinkageWidgetProps) {
  const { showToast } = useUi();
  const [session, setSession] = useState<CliSession | null>(null);
  const [siteOrigin, setSiteOrigin] = useState('https://ipqc.cc');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedClaudeCode, setCopiedClaudeCode] = useState(false);
  const [copiedAnthropic, setCopiedAnthropic] = useState(false);
  const [stepsExpanded, setStepsExpanded] = useState(true);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const createAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const browserIpRef = useRef(browserIp);
  const browserGeoRef = useRef(browserGeo);
  const onLinkageResultRef = useRef(onLinkageResult);
  browserIpRef.current = browserIp;
  browserGeoRef.current = browserGeo;
  onLinkageResultRef.current = onLinkageResult;
  const pathname = usePathname() || '/cli';
  const analyticsPage = resolveAnalyticsPage(pathname);
  const linkageTrackedTokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setSiteOrigin(window.location.origin);
    }
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const createSession = useCallback(async () => {
    stopPolling();
    createAbortRef.current?.abort();
    const controller = new AbortController();
    createAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setError(null);
    setStepsExpanded(true);
    try {
      const safeBrowserIp = browserIpRef.current?.trim() || undefined;
      const safeCountry = browserGeoRef.current?.trim().slice(0, 32) || undefined;
      const res = await fetch('/api/cli-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
        body: JSON.stringify({
          browserIp: safeBrowserIp,
          browserCountry: safeCountry,
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as CliSession;
      if (seq !== requestSeqRef.current) return;
      setSession(data);
      const expMs = Date.parse(data.expiresAt);
      if (!Number.isNaN(expMs)) {
        setSecondsLeft(Math.max(0, Math.floor((expMs - Date.now()) / 1000)));
      } else {
        setSecondsLeft(120);
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== requestSeqRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError('暂时无法生成对比命令，请稍后重试');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [stopPolling]);

  useEffect(() => {
    if (!autoStart) return;
    void createSession();
    return () => {
      stopPolling();
      createAbortRef.current?.abort();
    };
  }, [autoStart, createSession, stopPolling]);

  // Poll session status every 1.5s while waiting
  useEffect(() => {
    if (!session || session.status !== 'waiting') {
      stopPolling();
      return;
    }

    const token = session.token;
    const poll = async () => {
      try {
        const res = await fetch(`/api/cli-session?t=${encodeURIComponent(token)}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const next = (await res.json()) as CliSession;
        setSession(next);
        if (next.status === 'matched') {
          stopPolling();
          setStepsExpanded(false);
          const rawCurrentBrowserIp = browserIpRef.current ?? next.browserIp;
          const safeCurrentBrowserIp =
            rawCurrentBrowserIp && !isPrivateOrLoopbackIp(rawCurrentBrowserIp)
              ? rawCurrentBrowserIp
              : null;
          const safeCliIp =
            next.cliIp && !isPrivateOrLoopbackIp(next.cliIp) ? next.cliIp : null;

          const egressRelation: CliEgressRelation =
            !safeCurrentBrowserIp || !safeCliIp
              ? 'unknown'
              : next.egressRelation && next.browserIp === safeCurrentBrowserIp
                ? next.egressRelation
                : resolveCliEgressRelation({
                    browserIp: safeCurrentBrowserIp,
                    cliIp: safeCliIp,
                    browserAsn: next.browserAsn,
                    cliAsn: next.cliAsnNumber,
                    browserCountryCode: next.browserCountryCode,
                    cliCountryCode: next.cliCountryCode,
                  });

          const computedSame =
            egressRelation === 'exact'
              ? true
              : egressRelation === 'unknown'
                ? null
                : false;
          if (linkageTrackedTokenRef.current !== next.token) {
            linkageTrackedTokenRef.current = next.token;
            trackEvent('cli_linkage_result', {
              page: analyticsPage,
              same_egress: Boolean(computedSame),
            });
          }
          onLinkageResultRef.current?.({
            status:
              egressRelation === 'unknown'
                ? 'idle'
                : computedSame
                  ? 'matched'
                  : 'mismatch',
            browserIp: safeCurrentBrowserIp,
            cliIp: next.cliIp ?? null,
            egressRelation,
            checkedAt: Date.now(),
          });
          if (egressRelation === 'unknown') {
            showToast('终端已回传：暂缺完整双端公网出口信息，暂不判定是否一致', 'info');
          } else if (egressRelation === 'dual_stack_same_asn') {
            showToast('终端已回传：与网页同属相同 ASN/国家双栈（IPv4/IPv6 分流）', 'warn');
          } else {
            showToast(
              computedSame
                ? '终端已回传：网页和终端使用了同一个出口 IP'
                : '终端已回传：两边访问 ipqc.cc 的出口 IP 不同',
              computedSame ? 'success' : 'warn',
            );
          }
        } else if (next.status === 'expired') {
          stopPolling();
        }
      } catch {
        // 静默等待下一轮轮询
      }
    };

    pollTimerRef.current = setInterval(poll, 1500);
    return () => stopPolling();
  }, [session?.token, session?.status, stopPolling, showToast]);

  // Countdown tick
  useEffect(() => {
    if (!session || session.status !== 'waiting') return;
    const id = setInterval(() => {
      const expMs = Date.parse(session.expiresAt);
      if (Number.isNaN(expMs)) return;
      const left = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left <= 0) {
        setSession((prev) =>
          prev && prev.status === 'waiting' ? { ...prev, status: 'expired' } : prev,
        );
      }
    }, 1000);
    return () => clearInterval(id);
  }, [session?.expiresAt, session?.status]);

  const rawSessionBrowserIp = session?.browserIp ?? null;
  const safeSessionBrowserIp =
    rawSessionBrowserIp && !isPrivateOrLoopbackIp(rawSessionBrowserIp)
      ? rawSessionBrowserIp
      : null;
  const safePropBrowserIp =
    browserIp && !isPrivateOrLoopbackIp(browserIp) ? browserIp : null;
  const effectiveBrowserIp = safePropBrowserIp ?? safeSessionBrowserIp;
  const isMatched = session?.status === 'matched';
  const isExpired = session?.status === 'expired';
  const safeSessionCliIp =
    session?.cliIp && !isPrivateOrLoopbackIp(session.cliIp) ? session.cliIp : null;
  const egressRelation: CliEgressRelation = !isMatched
    ? 'unknown'
    : !effectiveBrowserIp || !safeSessionCliIp
      ? 'unknown'
      : session?.egressRelation && session.browserIp === effectiveBrowserIp
        ? session.egressRelation
        : resolveCliEgressRelation({
            browserIp: effectiveBrowserIp,
            cliIp: safeSessionCliIp,
            browserAsn: session?.browserAsn,
            cliAsn: session?.cliAsnNumber,
            browserCountryCode: session?.browserCountryCode,
            cliCountryCode: session?.cliCountryCode,
          });
  const sameEgress =
    egressRelation === 'exact'
      ? true
      : egressRelation === 'unknown'
        ? null
        : false;

  const commandText = session?.command || `curl -s "${siteOrigin}/cli?t=..."`;
  const directProbe = platform ? PLATFORM_DIRECT_PROBE[platform] : null;
  const directProbeCmd = directProbe?.command ?? '';

  const handleManualRefreshSession = () => {
    trackEvent('cli_session_refresh', { page: analyticsPage });
    void createSession();
  };

  const copyText = async (text: string, which: 'cli' | 'claude-code' | 'direct') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'cli') {
        trackEvent('cli_cmd_copy', { page: analyticsPage, kind: 'curl' });
        setCopiedCmd(true);
        showToast('已复制对比命令（2 分钟内有效）');
        setTimeout(() => setCopiedCmd(false), 1800);
      } else if (which === 'claude-code') {
        trackEvent('cli_cmd_copy', { page: analyticsPage, kind: 'claude_code' });
        setCopiedClaudeCode(true);
        showToast(agentPromptToastLabel);
        setTimeout(() => setCopiedClaudeCode(false), 1800);
      } else if (directProbe) {
        trackEvent('cli_cmd_copy', { page: analyticsPage, kind: 'anthropic_direct' });
        setCopiedAnthropic(true);
        showToast(directProbe.toastLabel);
        setTimeout(() => setCopiedAnthropic(false), 1800);
      }
    } catch {
      showToast('无法访问剪贴板，请手动选中复制', 'info');
    }
  };

  return (
    <div className="flex flex-col gap-3.5" data-replay-block="">
      {/* Scope Statement ABOVE the two cards so users know exactly what is being compared */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 text-[12px]"
        style={{ color: 'var(--ink-secondary)' }}
      >
        <span>
          本次比较的是<strong>访问 ipqc.cc 时</strong>网页与终端各自的出口 IP
        </span>
        {isMatched ? (
          <button
            type="button"
            disabled={loading}
            onClick={handleManualRefreshSession}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            <span>重新对比</span>
          </button>
        ) : null}
      </div>

      {/* Diagnostic Banner Promoted to Top Once Matched */}
      {isMatched ? (
        <div
          className="rounded-xl border px-3.5 py-3 text-[13px] leading-[1.6]"
          style={
            egressRelation === 'unknown'
              ? {
                  background: 'var(--tone-neutral-bg)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--ink-primary)',
                }
              : sameEgress
                ? {
                    background: 'var(--tone-ok-bg)',
                    borderColor: 'color-mix(in srgb, var(--tone-ok) 35%, transparent)',
                    color: 'var(--ink-primary)',
                  }
                : {
                    background: 'var(--tone-warn-bg)',
                    borderColor: 'color-mix(in srgb, var(--tone-warn) 40%, transparent)',
                    color: 'var(--ink-primary)',
                  }
          }
        >
          {egressRelation === 'unknown' ? (
            <>
              <strong style={{ color: 'var(--ink-primary)' }}>已收到终端回传：</strong>
              {session?.cliIp
                ? `终端记录为 ${formatDisplayIp(session.cliIp, maskIp)}，`
                : ''}
              但暂缺完整的双端公网 IP 信息，暂无法判定两边是否一致。
            </>
          ) : sameEgress ? (
            <>
              <strong style={{ color: 'var(--tone-ok)' }}>两边出口相同：</strong>
              网页与终端访问 ipqc.cc 时均通过{' '}
              <code className="font-mono-qc">{formatDisplayIp(session?.cliIp, maskIp)}</code>
              {directProbe
                ? `。若仍怀疑访问目标站点不同，可用下方命令直接核对 ${directProbe.name} 响应。`
                : '。当前网页与本机终端出口一致，无额外终端代理偏差。'}
            </>
          ) : egressRelation === 'dual_stack_same_asn' ? (
            <>
              <strong style={{ color: 'var(--tone-warn)' }}>同运营商双栈（IPv4/IPv6 分流）：</strong>
              网页出口{' '}
              <code className="font-mono-qc">{formatDisplayIp(effectiveBrowserIp, maskIp)}</code>
              {' 与终端出口 '}
              <code className="font-mono-qc">{formatDisplayIp(session?.cliIp, maskIp)}</code>
              {' 分属 IPv4/IPv6，但归属同一 ASN 与同一国家；如需完全消除地址切换，可统一终端与浏览器出栈协议族。'}
            </>
          ) : (
            <>
              <strong style={{ color: 'var(--tone-warn)' }}>两边 IP 不同：</strong>
              网页出口为{' '}
              <code className="font-mono-qc">{formatDisplayIp(effectiveBrowserIp, maskIp)}</code>
              ，终端出口为{' '}
              <code className="font-mono-qc">{formatDisplayIp(session?.cliIp, maskIp)}</code>
              。若这不是你的预期分流，可核查当前终端会话的网络环境设置。
            </>
          )}
        </div>
      ) : null}

      {/* Two-Side Comparison Cards */}
      <div
        className={
          variant === 'compact'
            ? 'grid grid-cols-1 items-center gap-2'
            : 'grid grid-cols-1 items-center gap-2.5 sm:grid-cols-[1fr_auto_1fr]'
        }
      >
        {/* Left: Browser Egress */}
        <div
          className="rounded-xl border p-3.5 transition-colors"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div
            className="flex items-center justify-between gap-2 text-[11.5px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <span>网页出口（当前浏览器）</span>
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{
                background: effectiveBrowserIp ? 'var(--vivid-tier5)' : 'var(--vivid-tier0)',
              }}
            />
          </div>
          <div
            className="font-mono-qc mt-1.5 text-[16px] font-semibold break-all"
            style={{ color: 'var(--ink-primary)' }}
          >
            {formatDisplayIp(effectiveBrowserIp, maskIp)}
          </div>
          <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
            {browserGeo || session?.browserCountry || '当前网页连接出口'}
            {typeof browserScore === 'number'
              ? ` · ${browserScore} 分${browserGradeLabel ? `（${browserGradeLabel}）` : ''}`
              : ''}
          </div>
        </div>

        {/* Center Comparison Pill */}
        <div className="flex flex-col items-center justify-center gap-1.5 py-0.5">
          {variant !== 'compact' ? (
            <svg
              width="72"
              height="14"
              viewBox="0 0 72 14"
              className="hidden sm:block"
              aria-hidden="true"
            >
              <line
                x1="4"
                y1="7"
                x2="68"
                y2="7"
                strokeWidth="2"
                strokeDasharray={isMatched ? 'none' : '5 4'}
                className={!isMatched && !isExpired ? 'animate-cli-dash' : ''}
                style={{
                  stroke: isMatched
                    ? sameEgress
                      ? 'var(--vivid-tier5)'
                      : 'var(--vivid-tier3)'
                    : 'var(--border-strong)',
                }}
              />
            </svg>
          ) : null}
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] font-semibold whitespace-nowrap"
            style={
              isMatched
                ? sameEgress
                  ? { background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }
                  : { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }
                : isExpired
                  ? { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }
                  : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }
            }
          >
            {isMatched ? (
              egressRelation === 'unknown' ? (
                <span>暂缺公网信息</span>
              ) : sameEgress ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>出口相同</span>
                </>
              ) : egressRelation === 'dual_stack_same_asn' ? (
                <>
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>同 ASN 双栈</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>两边 IP 不同</span>
                </>
              )
            ) : isExpired ? (
              <span>命令已过期</span>
            ) : (
              <>
                <span className="animate-breathe h-1.5 w-1.5 rounded-full bg-current" />
                <span>等待终端回传…</span>
              </>
            )}
          </span>
        </div>

        {/* Right: CLI Egress */}
        <div
          className="rounded-xl border p-3.5 transition-all"
          style={{
            borderColor: isMatched
              ? sameEgress
                ? 'var(--tone-ok)'
                : 'var(--tone-warn)'
              : 'var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div
            className="flex items-center justify-between gap-2 text-[11.5px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <span>终端出口（CLI）</span>
            <span
              className={`h-2 w-2 rounded-full ${!isMatched && !isExpired ? 'animate-breathe' : ''}`}
              style={{
                background: isMatched
                  ? sameEgress
                    ? 'var(--vivid-tier5)'
                    : 'var(--vivid-tier3)'
                  : 'var(--vivid-tier0)',
              }}
            />
          </div>
          <div
            className="font-mono-qc mt-1.5 text-[16px] font-semibold break-all"
            style={{ color: 'var(--ink-primary)' }}
          >
            {isMatched && session?.cliIp
              ? formatDisplayIp(session.cliIp, maskIp)
              : '—.—.—.—'}
          </div>
          <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
            {isMatched
              ? [
                  session?.cliCountry,
                  session?.cliIpType,
                  typeof session?.cliScore === 'number' ? `${session.cliScore} 分` : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || '已收到终端连接'
              : '在终端运行下方命令后显示'}
          </div>
        </div>
      </div>

      {/* Collapsible Step 1 once matched so result stays front and center */}
      {isMatched ? (
        <div>
          <button
            type="button"
            onClick={() => setStepsExpanded((v) => !v)}
            aria-expanded={stepsExpanded}
            className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium transition-colors hover:text-[var(--ink-primary)]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <span>{stepsExpanded ? '收起已执行的对比命令' : '查看已执行的对比命令'}</span>
            <ChevronDown
              className="h-3.5 w-3.5 transition-transform duration-200"
              style={{ transform: stepsExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}
            />
          </button>
        </div>
      ) : null}

      {stepsExpanded ? (
        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span
              className="inline-flex items-center gap-1.5 font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              <Terminal className="h-3.5 w-3.5" />
              <span>在终端运行对比命令</span>
              <span className="font-normal text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                （只发一次查询，不执行远端脚本）
              </span>
            </span>
            <div className="flex items-center gap-2">
              {session?.status === 'waiting' ? (
                <span
                  className="font-mono-qc inline-flex items-center gap-1 text-[11px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <Timer className="h-3 w-3" />
                  <span>命令 2 分钟内有效 · 剩 {secondsLeft}s</span>
                </span>
              ) : null}
              <button
                type="button"
                disabled={loading}
                onClick={handleManualRefreshSession}
                className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                <span>{isExpired || isMatched ? '重新生成' : '换一条'}</span>
              </button>
            </div>
          </div>

          <div
            className="flex flex-col gap-2.5 rounded-xl px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-2"
            style={{
              background: 'var(--bg-inverse)',
              color: 'var(--ink-inverse)',
            }}
          >
            <code className="font-mono-qc w-full text-[12.5px] break-all sm:w-auto sm:min-w-0 sm:flex-1">
              {loading ? '正在生成对比命令…' : commandText}
            </code>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={loading || !session}
                onClick={() => copyText(commandText, 'cli')}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11.5px] font-semibold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  background: copiedCmd ? 'var(--tone-ok)' : 'var(--bg-paper)',
                  color: copiedCmd ? '#fff' : 'var(--ink-primary)',
                }}
              >
                {copiedCmd ? <Check className="h-3 w-3" /> : <ClipboardCopy className="h-3 w-3" />}
                <span>{copiedCmd ? '已复制' : '复制命令'}</span>
              </button>
              <button
                type="button"
                disabled={loading || !session}
                onClick={() =>
                  copyText(
                    buildAgentPrompt
                      ? buildAgentPrompt(commandText)
                      : platform === 'claude'
                        ? buildClaudeCodeDiagnosePrompt(commandText)
                        : buildClaudeCodePrompt(commandText),
                    'claude-code',
                  )
                }
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-[11.5px] font-semibold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  borderColor: copiedClaudeCode
                    ? 'var(--tone-ok)'
                    : 'color-mix(in srgb, var(--ink-inverse) 32%, transparent)',
                  background: copiedClaudeCode ? 'var(--tone-ok)' : 'transparent',
                  color: copiedClaudeCode ? '#fff' : 'var(--ink-inverse)',
                }}
              >
                {copiedClaudeCode ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <ClipboardCopy className="h-3 w-3" />
                )}
                <span>{copiedClaudeCode ? '已复制指令' : agentPromptLabel}</span>
              </button>
            </div>
          </div>
          <p
            className="m-0 mt-1.5 text-[11.5px] leading-[1.5]"
            style={{ color: 'var(--ink-muted)' }}
          >
            提示：会话令牌 2 分钟内有效（只读查询，不执行远端脚本）；若将指令粘贴到云端 Agent，其测得的是云端 Agent 自己运行环境的出口 IP，而非你本机出口。
          </p>
          {error ? (
            <p className="m-0 mt-1.5 text-[11.5px]" style={{ color: 'var(--tone-bad)' }}>
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Command 2: Platform-Specific Read-Only Direct Response Check (shown on dedicated AI pages) */}
      {!hideDirectProbe && directProbe && (variant !== 'compact' || isMatched) ? (
        <div
          className="rounded-xl border p-3"
          style={{
            background: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
          }}
        >
          <div
            className="mb-1.5 text-[12px] font-medium"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {directProbe.description}
          </div>
          <div
            className="flex flex-col gap-2 rounded-lg border px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
            style={{
              background: 'var(--bg-paper)',
              borderColor: 'var(--border-default)',
            }}
          >
            <code
              className="font-mono-qc w-full text-[11.5px] break-all sm:w-auto sm:min-w-0 sm:flex-1"
              style={{ color: 'var(--ink-primary)' }}
            >
              {directProbeCmd}
            </code>
            <button
              type="button"
              onClick={() => copyText(directProbeCmd, 'direct')}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-[11.5px] font-semibold transition-colors hover:border-[var(--border-strong)]"
              style={{
                borderColor: copiedAnthropic ? 'var(--tone-ok)' : 'var(--border-default)',
                background: copiedAnthropic ? 'var(--tone-ok-bg)' : 'var(--bg-paper)',
                color: copiedAnthropic ? 'var(--tone-ok)' : 'var(--ink-primary)',
              }}
            >
              {copiedAnthropic ? (
                <Check className="h-3 w-3" />
              ) : (
                <ClipboardCopy className="h-3 w-3" />
              )}
              <span>{copiedAnthropic ? '已复制' : '复制'}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
