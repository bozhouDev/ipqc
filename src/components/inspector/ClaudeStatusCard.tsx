'use client';

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Info,
  RefreshCw,
  Server,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClaudeServiceStatusPayload,
  ClaudeStatusIncident,
  ClaudeStatusMaintenance,
} from '@/types/ipqc';

const CLAUDE_STATUS_ENDPOINT = '/api/claude-status';
const DEFAULT_STATUS_PAGE_URL = 'https://status.claude.com';
const REFRESH_INTERVAL_MS = 120_000;
const FETCH_TIMEOUT_MS = 8_000;

export const CLAUDE_STATUS_BOUNDARY_NOTE =
  '官方状态正常只代表服务端没有已知故障，不代表你当前的网络环境一定能正常使用。';

export const KNOWN_CLAUDE_STATUS_LABELS: Record<string, string> = {
  operational: '正常',
  degraded_performance: '性能下降',
  partial_outage: '部分故障',
  major_outage: '严重故障',
  under_maintenance: '维护中',
};

export type ClaudeStatusTone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

export interface DerivedClaudeStatusComponent {
  id: string;
  name: string;
  status: string;
  statusLabel: string;
  knownStatus: boolean;
  tone: ClaudeStatusTone;
}

export interface DerivedClaudeStatusView {
  tone: ClaudeStatusTone;
  badgeLabel: string;
  headline: string;
  autoExpand: boolean;
  isUnavailable: boolean;
  sourceUrl: string;
  displayComponents: DerivedClaudeStatusComponent[];
  incidents: ClaudeStatusIncident[];
  maintenances: ClaudeStatusMaintenance[];
}

export function isValidClaudeStatusPayload(
  raw: unknown,
): raw is ClaudeServiceStatusPayload {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  return (
    typeof candidate.ok === 'boolean' &&
    typeof candidate.fetchedAt === 'string' &&
    Array.isArray(candidate.components) &&
    Array.isArray(candidate.incidents) &&
    Array.isArray(candidate.maintenances)
  );
}

export function formatStatusTimestamp(
  iso: string | null | undefined,
  timeZone?: string,
): string {
  if (!iso) return '官方未返回';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'shortOffset',
      ...(timeZone ? { timeZone } : {}),
    }).formatToParts(date);
    const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const y = pick('year');
    const mo = pick('month');
    const d = pick('day');
    const h = pick('hour');
    const mi = pick('minute');
    const s = pick('second');
    const tz = pick('timeZoneName').replace(/^GMT/, 'UTC') || 'UTC';
    if (y && mo && d && h && mi && s) {
      return `${y}-${mo}-${d} ${h}:${mi}:${s} ${tz}`;
    }
  } catch {
    // fallback below
  }
  return date.toISOString();
}

function resolveComponentTone(status: string, knownStatus: boolean): ClaudeStatusTone {
  if (!knownStatus) return 'neutral';
  if (status === 'operational') return 'ok';
  if (status === 'under_maintenance') return 'info';
  if (status === 'degraded_performance') return 'warn';
  if (status === 'partial_outage' || status === 'major_outage') return 'bad';
  return 'neutral';
}

function resolveStatusPageUrl(rawUrl: string | null | undefined): string {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return DEFAULT_STATUS_PAGE_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return DEFAULT_STATUS_PAGE_URL;
    }
    // 后端 sourceUrl 返回 API 端点（如 /api/v2/summary.json）时，外链按钮统一指向面向用户的官方状态网页
    if (parsed.pathname.startsWith('/api/') || parsed.pathname.endsWith('.json')) {
      return parsed.origin;
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return DEFAULT_STATUS_PAGE_URL;
  }
}

export function deriveClaudeStatusView(
  payload: ClaudeServiceStatusPayload | null,
  isLoading: boolean,
): DerivedClaudeStatusView {
  const sourceUrl = resolveStatusPageUrl(payload?.sourceUrl);

  if (isLoading && !payload) {
    return {
      tone: 'neutral',
      badgeLabel: '获取中',
      headline: '正在获取 Claude 官方服务状态…',
      autoExpand: false,
      isUnavailable: false,
      sourceUrl,
      displayComponents: [],
      incidents: [],
      maintenances: [],
    };
  }

  if (!payload || !payload.ok) {
    return {
      tone: 'neutral',
      badgeLabel: '暂不可用',
      headline: '官方状态暂时无法获取',
      autoExpand: false,
      isUnavailable: true,
      sourceUrl,
      displayComponents: [],
      incidents: [],
      maintenances: [],
    };
  }

  const nonGroup = payload.components.filter((c) => !c.group);
  const rawComponents = nonGroup.length > 0 ? nonGroup : payload.components;

  const displayComponents: DerivedClaudeStatusComponent[] = rawComponents.map((c) => {
    const knownStatus =
      c.knownStatus !== false &&
      Object.prototype.hasOwnProperty.call(KNOWN_CLAUDE_STATUS_LABELS, c.status);
    const statusLabel = knownStatus
      ? KNOWN_CLAUDE_STATUS_LABELS[c.status]
      : c.statusLabel?.trim() || c.status;
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      statusLabel,
      knownStatus,
      tone: resolveComponentTone(c.status, knownStatus),
    };
  });

  const abnormal = displayComponents.filter(
    (c) =>
      c.knownStatus &&
      (c.status === 'degraded_performance' ||
        c.status === 'partial_outage' ||
        c.status === 'major_outage'),
  );
  const maintenanceComponents = displayComponents.filter(
    (c) => c.knownStatus && c.status === 'under_maintenance',
  );
  const unknownComponents = displayComponents.filter((c) => !c.knownStatus);
  const operationalComponents = displayComponents.filter(
    (c) => c.knownStatus && c.status === 'operational',
  );

  const incidents = payload.incidents ?? [];
  const maintenances = payload.maintenances ?? [];

  if (abnormal.length > 0) {
    const hasMajor = abnormal.some((c) => c.status === 'major_outage');
    const hasPartial = abnormal.some((c) => c.status === 'partial_outage');
    const tone: ClaudeStatusTone = hasMajor || hasPartial ? 'bad' : 'warn';
    const badgeLabel = hasMajor ? '严重故障' : hasPartial ? '部分故障' : '性能下降';

    let headline: string;
    if (abnormal.length === 1) {
      headline = `${abnormal[0].name} ${abnormal[0].statusLabel}`;
    } else if (abnormal.length === 2) {
      headline = `${abnormal[0].name} ${abnormal[0].statusLabel}；${abnormal[1].name} ${abnormal[1].statusLabel}`;
    } else {
      headline = `${abnormal[0].name} ${abnormal[0].statusLabel}、${abnormal[1].name} ${abnormal[1].statusLabel} 等 ${abnormal.length} 项组件异常`;
    }

    return {
      tone,
      badgeLabel,
      headline,
      autoExpand: true,
      isUnavailable: false,
      sourceUrl,
      displayComponents,
      incidents,
      maintenances,
    };
  }

  if (maintenanceComponents.length > 0 || maintenances.length > 0) {
    const headline =
      maintenanceComponents.length > 0
        ? `${maintenanceComponents.map((c) => c.name).join('、')} 维护中`
        : 'Claude 官方服务维护中';
    return {
      tone: 'info',
      badgeLabel: '维护中',
      headline,
      autoExpand: true,
      isUnavailable: false,
      sourceUrl,
      displayComponents,
      incidents,
      maintenances,
    };
  }

  if (unknownComponents.length > 0) {
    const unknownText = unknownComponents
      .map((c) => `${c.name}（${c.statusLabel}）`)
      .join('、');
    return {
      tone: 'neutral',
      badgeLabel: '状态未知',
      headline: `Claude 官方状态含未识别值：${unknownText}`,
      autoExpand: true,
      isUnavailable: false,
      sourceUrl,
      displayComponents,
      incidents,
      maintenances,
    };
  }

  if (incidents.length > 0) {
    return {
      tone: 'warn',
      badgeLabel: '事件通告',
      headline: 'Claude 官方状态页有进行中的事件通告',
      autoExpand: true,
      isUnavailable: false,
      sourceUrl,
      displayComponents,
      incidents,
      maintenances,
    };
  }

  if (
    displayComponents.length > 0 &&
    operationalComponents.length === displayComponents.length
  ) {
    return {
      tone: 'ok',
      badgeLabel: '正常',
      headline: 'Claude 官方状态：正常',
      autoExpand: false,
      isUnavailable: false,
      sourceUrl,
      displayComponents,
      incidents,
      maintenances,
    };
  }

  return {
    tone: 'neutral',
    badgeLabel: '暂不可用',
    headline: '官方状态暂时无法获取',
    autoExpand: false,
    isUnavailable: true,
    sourceUrl,
    displayComponents,
    incidents,
    maintenances,
  };
}

const TONE_STYLES: Record<
  ClaudeStatusTone,
  { bg: string; color: string; dot: string; border: string }
> = {
  ok: {
    bg: 'var(--tone-ok-bg)',
    color: 'var(--tone-ok)',
    dot: 'var(--vivid-tier6)',
    border: 'var(--border-default)',
  },
  info: {
    bg: 'var(--tone-tier4-bg)',
    color: 'var(--tone-tier4)',
    dot: 'var(--vivid-tier4)',
    border: 'color-mix(in srgb, var(--tone-tier4) 30%, var(--border-default))',
  },
  warn: {
    bg: 'var(--tone-warn-bg)',
    color: 'var(--tone-warn)',
    dot: 'var(--vivid-tier3)',
    border: 'color-mix(in srgb, var(--tone-warn) 34%, var(--border-default))',
  },
  bad: {
    bg: 'var(--tone-bad-bg)',
    color: 'var(--tone-bad)',
    dot: 'var(--vivid-tier1)',
    border: 'color-mix(in srgb, var(--tone-bad) 38%, var(--border-default))',
  },
  neutral: {
    bg: 'var(--tone-neutral-bg)',
    color: 'var(--tone-neutral)',
    dot: 'var(--vivid-tier0)',
    border: 'var(--border-default)',
  },
};

export interface ClaudeStatusCardProps {
  /** 仅用于单测/离线渲染，生产环境不传，挂载后自动拉取 /api/claude-status */
  initialPayload?: ClaudeServiceStatusPayload | null;
  disableAutoFetch?: boolean;
  defaultOpen?: boolean;
  /** 外部受控状态（由 useClaudeStatus 提升后与症状分诊条共用，避免重复发请求） */
  controlled?: {
    payload: ClaudeServiceStatusPayload | null;
    isLoading: boolean;
    onRefresh: () => void;
  };
}

export function ClaudeStatusCard({
  initialPayload = null,
  disableAutoFetch = false,
  defaultOpen = false,
  controlled,
}: ClaudeStatusCardProps) {
  const [internalPayload, setInternalPayload] = useState<ClaudeServiceStatusPayload | null>(
    initialPayload,
  );
  const [internalIsLoading, setInternalIsLoading] = useState<boolean>(
    !initialPayload && !disableAutoFetch && !controlled,
  );
  const [userExpanded, setUserExpanded] = useState<boolean | null>(
    defaultOpen ? true : null,
  );
  const inFlightRef = useRef<AbortController | null>(null);

  const payload = controlled ? controlled.payload : internalPayload;
  const isLoading = controlled ? controlled.isLoading : internalIsLoading;

  const fetchStatus = useCallback(async () => {
    inFlightRef.current?.abort();
    const controller = new AbortController();
    inFlightRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    setInternalIsLoading(true);
    try {
      const res = await fetch(CLAUDE_STATUS_ENDPOINT, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        setInternalPayload({
          ok: false,
          sourceUrl: DEFAULT_STATUS_PAGE_URL,
          fetchedAt: new Date().toISOString(),
          officialUpdatedAt: null,
          indicator: null,
          description: null,
          components: [],
          incidents: [],
          maintenances: [],
          cached: false,
          error: `HTTP ${res.status}`,
        });
        return;
      }
      const data: unknown = await res.json();
      if (isValidClaudeStatusPayload(data)) {
        setInternalPayload(data);
      } else {
        setInternalPayload({
          ok: false,
          sourceUrl: DEFAULT_STATUS_PAGE_URL,
          fetchedAt: new Date().toISOString(),
          officialUpdatedAt: null,
          indicator: null,
          description: null,
          components: [],
          incidents: [],
          maintenances: [],
          cached: false,
          error: 'invalid_payload',
        });
      }
    } catch {
      if (controller.signal.aborted && inFlightRef.current !== controller) {
        return;
      }
      setInternalPayload({
        ok: false,
        sourceUrl: DEFAULT_STATUS_PAGE_URL,
        fetchedAt: new Date().toISOString(),
        officialUpdatedAt: null,
        indicator: null,
        description: null,
        components: [],
        incidents: [],
        maintenances: [],
        cached: false,
        error: 'fetch_failed',
      });
    } finally {
      clearTimeout(timeoutId);
      if (inFlightRef.current === controller) {
        setInternalIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (disableAutoFetch || controlled) return;
    void fetchStatus();
    const intervalId = setInterval(() => {
      void fetchStatus();
    }, REFRESH_INTERVAL_MS);

    return () => {
      clearInterval(intervalId);
      inFlightRef.current?.abort();
    };
  }, [disableAutoFetch, controlled, fetchStatus]);

  const handleRefresh = useCallback(() => {
    if (controlled) {
      controlled.onRefresh();
    } else {
      void fetchStatus();
    }
  }, [controlled, fetchStatus]);

  const view = useMemo(
    () => deriveClaudeStatusView(payload, isLoading),
    [payload, isLoading],
  );
  const toneStyle = TONE_STYLES[view.tone];
  const isOpen = userExpanded !== null ? userExpanded : view.autoExpand;
  const hasExpandableDetails =
    view.displayComponents.length > 0 ||
    view.incidents.length > 0 ||
    view.maintenances.length > 0;

  const StatusIcon =
    view.tone === 'ok'
      ? CheckCircle2
      : view.tone === 'bad' || view.tone === 'warn'
        ? AlertTriangle
        : view.tone === 'info'
          ? Wrench
          : Info;

  return (
    <section
      data-nosnippet
      data-claude-status-card="true"
      aria-label="Claude 官方服务状态"
      className="mb-4 overflow-hidden rounded-xl border transition-colors"
      style={{
        borderColor: toneStyle.border,
        background: 'var(--bg-paper)',
      }}
    >
      {/* Top summary bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 sm:px-5">
        {/* 左侧标题区至少占 240px：手机上右侧按钮整体换到下一行，不把标题挤成一字一行 */}
        <div className="flex min-w-[240px] flex-1 items-center gap-2.5">
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
            style={{ background: toneStyle.bg, color: toneStyle.color }}
            aria-hidden="true"
          >
            <StatusIcon className="h-4 w-4" />
          </span>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="text-[14px] font-semibold leading-[1.4]"
                style={{ color: 'var(--ink-primary)' }}
              >
                {view.headline}
              </span>
              <span
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
                style={{ background: toneStyle.bg, color: toneStyle.color }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: toneStyle.dot }}
                />
                <span>{view.badgeLabel}</span>
              </span>
            </div>

            <div
              className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <span>数据来源：status.claude.com（不计入 AI 综合分）</span>
              {payload ? (
                <>
                  <span className="font-mono-qc tabular-nums-qc">
                    本站获取时间：{formatStatusTimestamp(payload.fetchedAt)}
                  </span>
                  {!view.isUnavailable ? (
                    <span className="font-mono-qc tabular-nums-qc">
                      官方更新时间：{formatStatusTimestamp(payload.officialUpdatedAt)}
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <a
            href={view.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span>{view.isUnavailable ? '前往 status.claude.com' : '官方状态页'}</span>
            <ExternalLink className="h-3 w-3" />
          </a>

          {!disableAutoFetch ? (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isLoading}
              aria-label="刷新 Claude 官方状态"
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-secondary)',
              }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          ) : null}

          {hasExpandableDetails ? (
            <button
              type="button"
              onClick={() => setUserExpanded(!isOpen)}
              aria-expanded={isOpen}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <span>{isOpen ? '收起组件' : '查看组件'}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
              />
            </button>
          ) : null}
        </div>
      </div>

      {/* Expandable component & incident details */}
      {hasExpandableDetails && isOpen ? (
        <div
          className="space-y-3 border-t px-4 py-3 sm:px-5"
          style={{
            borderColor: 'var(--border-hairline)',
            background: 'var(--bg-elevated)',
          }}
        >
          {/* Active incidents (English original title + official link, no machine translation) */}
          {view.incidents.length > 0 ? (
            <div className="space-y-1.5">
              <div
                className="text-[11.5px] font-semibold"
                style={{ color: 'var(--ink-secondary)' }}
              >
                进行中的官方事件（保留英文原文）
              </div>
              <ul className="m-0 list-none space-y-1.5 p-0">
                {view.incidents.map((inc) => (
                  <li
                    key={inc.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12.5px]"
                    style={{
                      borderColor:
                        'color-mix(in srgb, var(--tone-warn) 30%, var(--border-default))',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <span className="min-w-0 font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {inc.name?.trim() || '（官方未提供事故标题）'}
                    </span>
                    <a
                      href={inc.shortlink || view.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium underline underline-offset-3"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <span>官方详情</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Scheduled / ongoing maintenances */}
          {view.maintenances.length > 0 ? (
            <div className="space-y-1.5">
              <div
                className="text-[11.5px] font-semibold"
                style={{ color: 'var(--ink-secondary)' }}
              >
                官方维护通知
              </div>
              <ul className="m-0 list-none space-y-1.5 p-0">
                {view.maintenances.map((m) => (
                  <li
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12.5px]"
                    style={{
                      borderColor:
                        'color-mix(in srgb, var(--tone-tier4) 30%, var(--border-default))',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="shrink-0 rounded-full px-2 py-[1px] text-[11px] font-semibold"
                        style={{
                          background: 'var(--tone-tier4-bg)',
                          color: 'var(--tone-tier4)',
                        }}
                      >
                        维护中
                      </span>
                      <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {m.name?.trim() || '（官方未提供维护标题）'}
                      </span>
                    </span>
                    <a
                      href={m.shortlink || view.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium underline underline-offset-3"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <span>官方详情</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Individual component statuses */}
          {view.displayComponents.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {view.displayComponents.map((comp) => {
                const cStyle = TONE_STYLES[comp.tone];
                return (
                  <div
                    key={comp.id}
                    className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12.5px]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <span
                      className="flex min-w-0 items-center gap-1.5 font-medium"
                      style={{ color: 'var(--ink-primary)' }}
                      title={comp.name}
                    >
                      <Server
                        className="h-3.5 w-3.5 shrink-0"
                        style={{ color: 'var(--ink-muted)' }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{comp.name}</span>
                    </span>
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-[1px] text-[11px] font-semibold whitespace-nowrap"
                      style={{ background: cStyle.bg, color: cStyle.color }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ background: cStyle.dot }}
                      />
                      <span>{comp.statusLabel}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Mandatory boundary note separating official service status from local network */}
      <div
        className="border-t px-4 py-2 text-[11.5px] leading-[1.55] sm:px-5"
        style={{
          borderColor: 'var(--border-hairline)',
          background: 'var(--bg-elevated)',
          color: 'var(--ink-muted)',
        }}
      >
        {CLAUDE_STATUS_BOUNDARY_NOTE}
      </div>
    </section>
  );
}
