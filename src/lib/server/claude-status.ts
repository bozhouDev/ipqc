/**
 * Claude 官方服务状态抓取与进程内单实例缓存（Plan A 2.4 & K5）
 *
 * 合规与可靠性约束：
 * - 固定抓取 https://status.claude.com/api/v2/summary.json，绝不转发访客 IP、Cookie、UA 或任何本机信号；
 * - 单实例 60 秒内存缓存 + single-flight 并发合并（冷启动 100 并发只发 1 次上游请求）；
 * - 上游超时、429、5xx、非 JSON 或结构无效时同样进入 60 秒冷却，60 秒内不重试，返回 ok: false（绝不伪造成故障）；
 * - 遇到未知组件名或未知状态值原文保留（knownStatus: false），不报错不隐藏；
 * - 事故标题保留英文原文（允许为 null），附官方短链。
 */

import type {
  ClaudeServiceStatusPayload,
  ClaudeStatusComponent,
  ClaudeStatusIncident,
  ClaudeStatusMaintenance,
} from '@/types/ipqc';

export const CLAUDE_STATUS_URL = 'https://status.claude.com/api/v2/summary.json';
export const CLAUDE_STATUS_CACHE_TTL_MS = 60_000;
export const CLAUDE_STATUS_TIMEOUT_MS = 4_500;
const STATUS_USER_AGENT = 'ipqc.cc/1.0 (+https://ipqc.cc)';

export const CLAUDE_COMPONENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  operational: '正常',
  degraded_performance: '性能下降',
  partial_outage: '部分故障',
  major_outage: '严重故障',
  under_maintenance: '维护中',
};

interface ClaudeStatusCacheState {
  cached: {
    payload: ClaudeServiceStatusPayload;
    expiresAt: number;
  } | null;
  inFlight: Promise<ClaudeServiceStatusPayload> | null;
}

const globalForClaudeStatus = globalThis as unknown as {
  __ipqcClaudeStatusState?: ClaudeStatusCacheState;
};

function getCacheState(): ClaudeStatusCacheState {
  if (!globalForClaudeStatus.__ipqcClaudeStatusState) {
    globalForClaudeStatus.__ipqcClaudeStatusState = {
      cached: null,
      inFlight: null,
    };
  }
  return globalForClaudeStatus.__ipqcClaudeStatusState;
}

/** 仅供测试重置进程内 Claude 官方状态缓存与在途合并态 */
export function resetClaudeStatusCacheForTest(): void {
  const state = getCacheState();
  state.cached = null;
  state.inFlight = null;
}

function asNonEmptyString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asSafeHttpUrl(val: unknown): string | null {
  const s = asNonEmptyString(val);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function translateClaudeComponentStatus(rawStatus: string): {
  statusLabel: string;
  knownStatus: boolean;
} {
  const normalized = rawStatus.trim();
  if (normalized in CLAUDE_COMPONENT_STATUS_LABELS) {
    return {
      statusLabel: CLAUDE_COMPONENT_STATUS_LABELS[normalized],
      knownStatus: true,
    };
  }
  return {
    statusLabel: normalized || 'unknown',
    knownStatus: false,
  };
}

export function parseClaudeStatusSummary(
  raw: unknown,
  fetchedAtIso: string,
): ClaudeServiceStatusPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const rawStatusObj = obj.status;
  const rawComponents = obj.components;

  // Atlassian Statuspage summary.json 至少应包含 status 对象与 components 数组
  if (
    !rawStatusObj ||
    typeof rawStatusObj !== 'object' ||
    Array.isArray(rawStatusObj) ||
    !Array.isArray(rawComponents)
  ) {
    return null;
  }

  const statusRec = rawStatusObj as Record<string, unknown>;
  const pageRec =
    obj.page && typeof obj.page === 'object' && !Array.isArray(obj.page)
      ? (obj.page as Record<string, unknown>)
      : null;

  const components: ClaudeStatusComponent[] = [];
  for (const entry of rawComponents) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const c = entry as Record<string, unknown>;
    const name = asNonEmptyString(c.name);
    if (!name) continue;
    const rawStatus = asNonEmptyString(c.status) ?? 'unknown';
    const { statusLabel, knownStatus } = translateClaudeComponentStatus(rawStatus);
    components.push({
      id: asNonEmptyString(c.id) ?? name,
      name,
      status: rawStatus,
      statusLabel,
      knownStatus,
      updatedAt: asNonEmptyString(c.updated_at),
      group: Boolean(c.group),
    });
  }

  const rawIncidents = Array.isArray(obj.incidents) ? obj.incidents : [];
  const incidents: ClaudeStatusIncident[] = [];
  for (const entry of rawIncidents) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const inc = entry as Record<string, unknown>;
    const id = asNonEmptyString(inc.id);
    if (!id) continue;
    incidents.push({
      id,
      // 保留英文原文且允许为空（null），不依赖标题也能展示组件异常
      name: asNonEmptyString(inc.name),
      status: asNonEmptyString(inc.status) ?? 'investigating',
      impact: asNonEmptyString(inc.impact) ?? 'none',
      shortlink: asSafeHttpUrl(inc.shortlink),
      updatedAt: asNonEmptyString(inc.updated_at),
      startedAt: asNonEmptyString(inc.started_at) ?? asNonEmptyString(inc.created_at),
    });
  }

  const rawMaintenances = Array.isArray(obj.scheduled_maintenances)
    ? obj.scheduled_maintenances
    : [];
  const maintenances: ClaudeStatusMaintenance[] = [];
  for (const entry of rawMaintenances) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const m = entry as Record<string, unknown>;
    const id = asNonEmptyString(m.id);
    if (!id) continue;
    maintenances.push({
      id,
      name: asNonEmptyString(m.name),
      status: asNonEmptyString(m.status) ?? 'scheduled',
      shortlink: asSafeHttpUrl(m.shortlink),
      scheduledFor: asNonEmptyString(m.scheduled_for),
      scheduledUntil: asNonEmptyString(m.scheduled_until),
      updatedAt: asNonEmptyString(m.updated_at),
    });
  }

  return {
    ok: true,
    sourceUrl: CLAUDE_STATUS_URL,
    fetchedAt: fetchedAtIso,
    officialUpdatedAt: asNonEmptyString(pageRec?.updated_at),
    indicator: asNonEmptyString(statusRec.indicator),
    description: asNonEmptyString(statusRec.description),
    components,
    incidents,
    maintenances,
    cached: false,
    error: null,
  };
}

function makeFailurePayload(fetchedAtIso: string, error: string): ClaudeServiceStatusPayload {
  return {
    ok: false,
    sourceUrl: CLAUDE_STATUS_URL,
    fetchedAt: fetchedAtIso,
    officialUpdatedAt: null,
    indicator: null,
    description: null,
    components: [],
    incidents: [],
    maintenances: [],
    cached: false,
    error,
  };
}

export interface FetchClaudeStatusOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  nowMs?: () => number;
}

async function fetchUpstreamOnce(
  options: FetchClaudeStatusOptions,
): Promise<ClaudeServiceStatusPayload> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? CLAUDE_STATUS_TIMEOUT_MS;
  const nowFn = options.nowMs ?? (() => Date.now());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer === 'object' && 'unref' in timer) {
    timer.unref();
  }

  try {
    // 严格只请求固定地址，绝不转发访客 IP、Cookie、User-Agent 或本机信号
    const res = await fetchImpl(CLAUDE_STATUS_URL, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': STATUS_USER_AGENT,
      },
      cache: 'no-store',
      signal: controller.signal,
    });

    const fetchedAtIso = new Date(nowFn()).toISOString();

    if (res.status === 429) {
      return makeFailurePayload(fetchedAtIso, '官方状态接口触发速率限制（HTTP 429）');
    }
    if (!res.ok) {
      return makeFailurePayload(fetchedAtIso, `官方状态接口返回 HTTP ${res.status}`);
    }

    const rawText = await res.text();
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return makeFailurePayload(fetchedAtIso, '官方状态接口返回非 JSON 内容');
    }

    const parsed = parseClaudeStatusSummary(parsedJson, fetchedAtIso);
    if (!parsed) {
      return makeFailurePayload(fetchedAtIso, '官方状态接口返回结构无效');
    }
    return parsed;
  } catch (err) {
    const fetchedAtIso = new Date(nowFn()).toISOString();
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return makeFailurePayload(
      fetchedAtIso,
      isAbort ? '获取官方状态超时' : '获取官方状态网络异常',
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 获取 Claude 官方服务状态：
 * - 命中 60 秒内存缓存（含失败冷却期）直接返回 `cached: true`，不请求上游；
 * - 过期或冷启动时通过进程内 single-flight Promise 合并全部并发请求，只向上游发 1 次。
 */
export async function getClaudeServiceStatus(
  options: FetchClaudeStatusOptions = {},
): Promise<ClaudeServiceStatusPayload> {
  const state = getCacheState();
  const nowFn = options.nowMs ?? (() => Date.now());
  const now = nowFn();

  if (state.cached && now < state.cached.expiresAt) {
    return {
      ...state.cached.payload,
      cached: true,
    };
  }

  if (state.inFlight) {
    const shared = await state.inFlight;
    return {
      ...shared,
      cached: true,
    };
  }

  let task: Promise<ClaudeServiceStatusPayload> | null = null;
  task = fetchUpstreamOnce(options)
    .then((payload) => {
      const doneAt = nowFn();
      state.cached = {
        payload,
        expiresAt: doneAt + CLAUDE_STATUS_CACHE_TTL_MS,
      };
      return payload;
    })
    .finally(() => {
      if (state.inFlight === task) {
        state.inFlight = null;
      }
    });

  state.inFlight = task;
  return await task;
}
