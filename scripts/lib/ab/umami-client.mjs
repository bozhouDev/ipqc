/**
 * Umami v3.5.1 只读客户端：
 * - 强制固定批准 origin 与 websiteId 白名单，redirect: 'error'（回应 P0-13）
 * - 外置 ~/.config/ipqc-ab/umami.env 强制校验 0600 权限（回应 P0-13）
 * - 超时控制器覆盖响应体 res.json() 读取，429 Retry-After 超限时诚实延期不静默截断（回应 P1-11）
 * - 严格三方精确对账（含零事件响应结构校验、每行事件名/时间/session 校验，回应 P0-12）
 * - --check-auth 同时探活普通计数与 Pivot 行级读权限（回应 P1-12）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ALLOWED_UMAMI_ORIGIN,
  ALLOWED_UMAMI_WEBSITE_IDS,
  DEFAULT_UMAMI_URL,
  DEFAULT_UMAMI_WEBSITE_ID,
} from './config.mjs';
import { normalizePivotRow } from './stats.mjs';

export const DEFAULT_EXTERNAL_ENV_PATH = path.join(os.homedir(), '.config', 'ipqc-ab', 'umami.env');

export class UmamiClientError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UmamiClientError';
    this.code = code;
  }
}

/** 严格校验外置敏感文件为普通文件且权限精确等于 0600（含拦截 04600 等特殊权限位，回应 P0-13 / P0-R2-12） */
export function assertPrivateFilePermissions(filePath) {
  if (process.platform === 'win32') return;
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile()) {
    throw new UmamiClientError(
      'INSECURE_CREDENTIALS_FILE_TYPE',
      '外置凭证路径必须为普通文件（禁止符号链接或目录）',
    );
  }
  const mode = stat.mode & 0o7777;
  if (mode !== 0o600) {
    throw new UmamiClientError(
      'INSECURE_CREDENTIALS_PERMISSIONS',
      `外置凭证文件权限必须严格为 0600（当前 0${mode.toString(8)}），请先执行 chmod 600`,
    );
  }
}

/** 解析简单 KEY=VALUE 环境文件（只读，不注入全局 process.env） */
export function parseEnvFile(filePath, { requirePrivatePermissions = true } = {}) {
  if (!filePath || !fs.existsSync(filePath)) return {};
  if (requirePrivatePermissions) {
    assertPrivateFilePermissions(filePath);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const out = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/** 仅从进程环境变量与仓库外配置文件加载凭证 */
export function loadExternalCredentials({
  env = process.env,
  externalEnvPath = DEFAULT_EXTERNAL_ENV_PATH,
  requirePrivatePermissions = true,
} = {}) {
  const fileVals = parseEnvFile(externalEnvPath, { requirePrivatePermissions });
  const pick = (k) => (env[k] !== undefined && env[k] !== '' ? env[k] : fileVals[k] ?? '');
  const baseUrl = (pick('UMAMI_URL') || DEFAULT_UMAMI_URL).replace(/\/+$/, '');
  const websiteId = pick('UMAMI_WEBSITE_ID') || DEFAULT_UMAMI_WEBSITE_ID;
  const apiToken = pick('UMAMI_API_TOKEN');
  const username = pick('UMAMI_USERNAME');
  const password = pick('UMAMI_PASSWORD');

  const hasToken = Boolean(apiToken);
  const hasUserPass = Boolean(username && password);

  return {
    baseUrl,
    websiteId,
    apiToken,
    username,
    password,
    hasCredentials: hasToken || hasUserPass,
    authMode: hasToken ? 'api_token' : hasUserPass ? 'password' : 'none',
  };
}

/**
 * 严格校验目标 origin（协议 + 主机 + 端口 + 无路径/凭证）与批准站点 ID 白名单（回应 P0-13）。
 */
export function assertAllowedTarget(
  baseUrl,
  websiteId,
  allowedOrigins = [ALLOWED_UMAMI_ORIGIN],
  allowedWebsiteIds = ALLOWED_UMAMI_WEBSITE_IDS,
) {
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new UmamiClientError('INVALID_UMAMI_URL', 'INVALID_UMAMI_URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new UmamiClientError('UNSAFE_UMAMI_PROTOCOL', 'UNSAFE_UMAMI_PROTOCOL: https required');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new UmamiClientError('INVALID_UMAMI_URL', 'UMAMI_URL 禁止携带用户信息、查询串或片段');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new UmamiClientError('INVALID_UMAMI_URL', `DISALLOWED_UMAMI_PATH: ${parsed.pathname}`);
  }
  if (!allowedOrigins.includes(parsed.origin)) {
    throw new UmamiClientError('DISALLOWED_UMAMI_ORIGIN', `DISALLOWED_UMAMI_ORIGIN: ${parsed.origin}`);
  }
  const cleanSiteId = String(websiteId ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(cleanSiteId)) {
    throw new UmamiClientError('INVALID_WEBSITE_ID', 'INVALID_WEBSITE_ID');
  }
  if (!allowedWebsiteIds.includes(cleanSiteId)) {
    throw new UmamiClientError('DISALLOWED_WEBSITE_ID', `DISALLOWED_WEBSITE_ID: ${cleanSiteId}`);
  }
}

function parseRetryAfterMs(retryHeader, nowMs) {
  if (!retryHeader) return null;
  const trimmed = String(retryHeader).trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return null;
}

/** 严格解析非负安全整数（拒绝 false / [] / " " / NaN / 浮点数，回应 P0-R2-09） */
export function parseNonNegativeSafeInt(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

/** 严格检查 Pivot 响应结构（必须含合法非负整数 count、data 数组与正整数 page，回应 P0-R2-09） */
function isValidPivotPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if (!Array.isArray(payload.data)) return false;
  const parsedCount = parseNonNegativeSafeInt(payload.count);
  const parsedPage = parseNonNegativeSafeInt(payload.page);
  return parsedCount !== null && parsedPage !== null && parsedPage >= 1;
}

/**
 * 创建 Umami v3.5.1 只读客户端（可注入 fetchFn / sleepFn 供全离线单元测试）。
 */
export function createUmamiClient(options) {
  const {
    baseUrl = DEFAULT_UMAMI_URL,
    websiteId = DEFAULT_UMAMI_WEBSITE_ID,
    apiToken = '',
    username = '',
    password = '',
    allowedOrigins = [ALLOWED_UMAMI_ORIGIN],
    allowedWebsiteIds = ALLOWED_UMAMI_WEBSITE_IDS,
    requestBudget = 150,
    requestTimeoutMs = 15_000,
    totalTimeoutMs = 180_000,
    maxRetryAfterWaitMs = 10_000,
    maxRetries = 2,
    minSubdivideMs = 5 * 60_000,
    fetchFn = globalThis.fetch,
    sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    nowFn = () => Date.now(),
  } = options;

  assertAllowedTarget(baseUrl, websiteId, allowedOrigins, allowedWebsiteIds);

  const startedAt = nowFn();
  let requestsUsed = 0;
  let bearerToken = apiToken || '';

  function remainingGlobalMs() {
    return totalTimeoutMs - (nowFn() - startedAt);
  }

  function checkBudgetAndTimeout() {
    if (remainingGlobalMs() <= 0) {
      throw new UmamiClientError('GLOBAL_TIMEOUT', '任务全局超时');
    }
    if (requestsUsed >= requestBudget) {
      throw new UmamiClientError('BUDGET_EXHAUSTED', `达到本轮请求上限 ${requestBudget}`);
    }
  }

  async function rawRequest(urlPath, { method = 'GET', body = null, skipAuth = false } = {}) {
    checkBudgetAndTimeout();
    const url = `${baseUrl}${urlPath}`;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt > 0) checkBudgetAndTimeout();
      requestsUsed += 1;

      const controller = new AbortController();
      const perReqTimeout = Math.min(requestTimeoutMs, Math.max(50, remainingGlobalMs()));
      const timer = setTimeout(() => controller.abort(), perReqTimeout);
      const headers = { Accept: 'application/json' };
      if (!skipAuth && bearerToken) {
        headers.Authorization = `Bearer ${bearerToken}`;
      }
      if (body != null) {
        headers['Content-Type'] = 'application/json';
      }

      try {
        let res;
        try {
          res = await fetchFn(url, {
            method,
            headers,
            body: body != null ? JSON.stringify(body) : undefined,
            redirect: 'error',
            signal: controller.signal,
          });
        } catch (err) {
          if (attempt < maxRetries) {
            const jitter = Math.floor(Math.random() * 150);
            await sleepFn(250 * 2 ** attempt + jitter);
            continue;
          }
          throw new UmamiClientError(
            'NETWORK_ERROR',
            `请求失败（已脱敏）：${err?.name === 'AbortError' ? 'timeout' : 'network_error'}`,
          );
        }

        if (res.status === 401 || res.status === 403) {
          throw new UmamiClientError('AUTH_DENIED', `Umami 拒绝访问（HTTP ${res.status}）`);
        }

        if (res.status === 429) {
          const retryMs = parseRetryAfterMs(res.headers?.get?.('retry-after'), nowFn());
          const requestedWait = retryMs != null ? retryMs : 500 * 2 ** attempt;
          const waitWithJitter = requestedWait + Math.floor(Math.random() * 200);
          // P1-11：若服务端要求的 Retry-After 超过单次退避上限或剩余全局超时，不静默截断，直接返回 RATE_LIMITED 延期
          if (
            attempt < maxRetries &&
            requestedWait <= maxRetryAfterWaitMs &&
            waitWithJitter < remainingGlobalMs()
          ) {
            clearTimeout(timer);
            await sleepFn(waitWithJitter);
            continue;
          }
          throw new UmamiClientError(
            'RATE_LIMITED',
            `Umami 返回 HTTP 429（retryAfterMs=${retryMs ?? 'none'}），本轮延期重跑`,
          );
        }

        if (res.status >= 500 && attempt < maxRetries) {
          const jitter = Math.floor(Math.random() * 150);
          clearTimeout(timer);
          await sleepFn(400 * 2 ** attempt + jitter);
          continue;
        }
        if (!res.ok) {
          throw new UmamiClientError('HTTP_ERROR', `Umami 接口返回 HTTP ${res.status}`);
        }

        // P1-11：保持 timer 直到 res.json() 正文读取完毕，避免收到响应头后正文挂起
        let json;
        try {
          json = await res.json();
        } catch (err) {
          if (controller.signal.aborted || err?.name === 'AbortError') {
            throw new UmamiClientError('NETWORK_ERROR', '请求失败（已脱敏）：body_timeout');
          }
          throw new UmamiClientError('INVALID_JSON', 'Umami 响应不是合法 JSON');
        }
        return json;
      } finally {
        clearTimeout(timer);
      }
    }

    throw new UmamiClientError('HTTP_ERROR', '请求重试失败');
  }

  /** 确保已完成只读鉴权；遇 2FA / 401 / 403 立即脱敏停止，绝不循环重试 */
  async function authenticate() {
    if (bearerToken) {
      return { ok: true, authMode: 'api_token' };
    }
    if (!username || !password) {
      throw new UmamiClientError('SKIPPED_NO_CREDENTIALS', '未配置外置 Umami 凭证');
    }
    const res = await rawRequest('/api/auth/login', {
      method: 'POST',
      body: { username, password },
      skipAuth: true,
    });
    if (res?.requiresTwoFactor || res?.partialToken) {
      throw new UmamiClientError('AUTH_2FA_REQUIRED', 'Umami 账号开启了 2FA，请改用专用只读 API Key');
    }
    if (!res?.token || typeof res.token !== 'string') {
      throw new UmamiClientError('AUTH_DENIED', 'Umami 登录未返回有效 Token');
    }
    bearerToken = res.token;
    return { ok: true, authMode: 'password' };
  }

  /** 获取站点基础 stats（[startMs, endExclusiveMs - 1]） */
  async function getStats(startMs, endExclusiveMs) {
    const endInclusive = Math.max(startMs, endExclusiveMs - 1);
    const qs = new URLSearchParams({
      startAt: String(startMs),
      endAt: String(endInclusive),
    });
    return rawRequest(`/api/websites/${websiteId}/stats?${qs.toString()}`);
  }

  /**
   * 精确普通自定义事件总数对账接口（禁止使用模糊 search=）：
   * GET /api/websites/{id}/events?startAt=S&endAt=E-1&event=eq.{name}&eventType=2&page=1&pageSize=1
   */
  async function getExactEventCount(eventName, startMs, endExclusiveMs) {
    const endInclusive = Math.max(startMs, endExclusiveMs - 1);
    const qs = new URLSearchParams({
      startAt: String(startMs),
      endAt: String(endInclusive),
      event: `eq.${eventName}`,
      eventType: '2',
      page: '1',
      pageSize: '1',
    });
    const payload = await rawRequest(`/api/websites/${websiteId}/events?${qs.toString()}`);
    const parsedCount =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? parseNonNegativeSafeInt(payload.count)
        : null;
    if (parsedCount === null) {
      throw new UmamiClientError('INVALID_EVENTS_RESPONSE', 'events 对账响应缺少合法非负整数 count');
    }
    if (payload.isCapped === true) {
      return { ok: false, reason: 'EVENTS_CAPPED', count: parsedCount };
    }
    return { ok: true, count: parsedCount };
  }

  /** 探活 Pivot 行级接口权限与结构（严格核对 page===1、isCapped、count 与 data 一致性、事件名及时间范围，回应 P1-12 / P1-R2-04） */
  async function probePivotReadAccess(eventName = 'experiment_enter', startMs, endExclusiveMs) {
    const endInclusive = Math.max(startMs, endExclusiveMs - 1);
    const qs = new URLSearchParams({
      startAt: String(startMs),
      endAt: String(endInclusive),
      eventName,
      page: '1',
      pageSize: '1',
    });
    const payload = await rawRequest(`/api/websites/${websiteId}/event-data-pivot?${qs.toString()}`);
    if (!isValidPivotPayload(payload)) {
      throw new UmamiClientError('INVALID_PIVOT_RESPONSE', 'Pivot 行级探活响应结构不合法');
    }
    if (parseNonNegativeSafeInt(payload.page) !== 1) {
      throw new UmamiClientError('INVALID_PIVOT_RESPONSE', 'Pivot 行级探活页码回显不合法');
    }
    const parsedCount = parseNonNegativeSafeInt(payload.count);
    if (payload.isCapped === true) {
      return { ok: false, reason: 'PIVOT_CAPPED', count: parsedCount };
    }
    const expectedSampleRows = Math.min(parsedCount, 1);
    if (payload.data.length !== expectedSampleRows) {
      throw new UmamiClientError(
        'INVALID_PIVOT_RESPONSE',
        `Pivot 行级探活返回行数(${payload.data.length})与预期(${expectedSampleRows})不一致`,
      );
    }
    for (const rawRow of payload.data) {
      const row = normalizePivotRow(rawRow);
      if (!row.eventId || !row.sessionKey) {
        throw new UmamiClientError('INVALID_PIVOT_RESPONSE', 'Pivot 行级探活样例行缺少 eventId 或 sessionId');
      }
      if (row.eventName !== eventName) {
        throw new UmamiClientError('INVALID_PIVOT_RESPONSE', 'Pivot 行级探活样例行事件名不匹配');
      }
      if (row.ts < startMs || row.ts >= endExclusiveMs) {
        throw new UmamiClientError('INVALID_PIVOT_RESPONSE', 'Pivot 行级探活样例行时间戳超出查询区间');
      }
    }
    return { ok: true, count: parsedCount };
  }

  /**
   * 拉取单个区间 [startMs, endExclusiveMs) 的 event-data-pivot 并执行三方精确对账。
   * 出现任意 ±1 差异、异常响应结构、行字段越界、分页漂移、重复分页或 isCapped 时自动二分拆窗；仍不一致则判对账失败。
   */
  async function fetchReconciledEventsRange(eventName, startMs, endExclusiveMs, pageSize = 200) {
    if (endExclusiveMs <= startMs) {
      return { ok: true, events: [], reconciledCount: 0, subdivided: false };
    }

    const endInclusive = endExclusiveMs - 1;
    const exact = await getExactEventCount(eventName, startMs, endExclusiveMs);

    const canSubdivide = endExclusiveMs - startMs > minSubdivideMs;

    async function subdivide(failReason) {
      if (!canSubdivide) {
        return { ok: false, reason: failReason, events: [], reconciledCount: 0 };
      }
      const mid = startMs + Math.floor((endExclusiveMs - startMs) / 2);
      const left = await fetchReconciledEventsRange(eventName, startMs, mid, pageSize);
      if (!left.ok) return left;
      const right = await fetchReconciledEventsRange(eventName, mid, endExclusiveMs, pageSize);
      if (!right.ok) return right;

      const merged = new Map();
      for (const ev of [...left.events, ...right.events]) {
        if (!merged.has(ev.eventId)) merged.set(ev.eventId, ev);
      }
      return {
        ok: true,
        events: [...merged.values()],
        reconciledCount: merged.size,
        subdivided: true,
      };
    }

    if (!exact.ok) {
      return subdivide(exact.reason);
    }

    const ordinaryExactCount = exact.count;
    if (ordinaryExactCount === 0) {
      // P0-12 / P0-R2-09：零事件路径必须严格校验 count 为安全整数 0、data 为空数组且页码回显为 1
      const qs0 = new URLSearchParams({
        startAt: String(startMs),
        endAt: String(endInclusive),
        eventName,
        page: '1',
        pageSize: String(pageSize),
      });
      const p0 = await rawRequest(`/api/websites/${websiteId}/event-data-pivot?${qs0.toString()}`);
      if (!isValidPivotPayload(p0)) {
        return subdivide('INVALID_PIVOT_RESPONSE');
      }
      if (parseNonNegativeSafeInt(p0.page) !== 1) {
        return subdivide(`PIVOT_PAGE_ECHO_MISMATCH: expected=1 got=${String(p0.page)}`);
      }
      const p0Count = parseNonNegativeSafeInt(p0.count);
      if (p0.isCapped === true || p0Count !== 0 || p0.data.length !== 0) {
        return subdivide(`ZERO_MISMATCH: ordinary=0 pivotCount=${p0Count} rows=${p0.data.length}`);
      }
      return { ok: true, events: [], reconciledCount: 0, subdivided: false };
    }

    const uniqueById = new Map();
    let expectedPivotCount = null;
    let duplicateRowDetected = false;
    let page = 1;
    const maxPages = 50;

    while (page <= maxPages) {
      const qs = new URLSearchParams({
        startAt: String(startMs),
        endAt: String(endInclusive),
        eventName,
        page: String(page),
        pageSize: String(pageSize),
      });
      const payload = await rawRequest(`/api/websites/${websiteId}/event-data-pivot?${qs.toString()}`);
      if (!isValidPivotPayload(payload)) {
        return subdivide('INVALID_PIVOT_RESPONSE');
      }
      if (payload.isCapped === true) {
        return subdivide('PIVOT_CAPPED');
      }
      if (parseNonNegativeSafeInt(payload.page) !== page) {
        return subdivide(`PIVOT_PAGE_ECHO_MISMATCH: expected=${page} got=${String(payload.page)}`);
      }
      const reportedCount = parseNonNegativeSafeInt(payload.count);
      if (expectedPivotCount === null) {
        expectedPivotCount = reportedCount;
      } else if (reportedCount !== expectedPivotCount) {
        return subdivide(`PIVOT_COUNT_DRIFT: first=${expectedPivotCount} page${page}=${reportedCount}`);
      }

      for (const rawRow of payload.data) {
        let normalized;
        try {
          normalized = normalizePivotRow(rawRow);
        } catch (err) {
          return { ok: false, reason: err.message, events: [], reconciledCount: 0 };
        }
        if (!normalized.eventId) {
          return { ok: false, reason: 'PIVOT_MISSING_EVENT_ID', events: [], reconciledCount: 0 };
        }
        if (!normalized.sessionKey) {
          return { ok: false, reason: 'PIVOT_MISSING_SESSION_ID', events: [], reconciledCount: 0 };
        }
        if (normalized.eventName !== eventName) {
          return {
            ok: false,
            reason: `PIVOT_EVENT_NAME_MISMATCH: expected=${eventName} got=${normalized.eventName}`,
            events: [],
            reconciledCount: 0,
          };
        }
        if (normalized.ts < startMs || normalized.ts >= endExclusiveMs) {
          return {
            ok: false,
            reason: `PIVOT_TIMESTAMP_OUT_OF_RANGE: ts=${normalized.ts}`,
            events: [],
            reconciledCount: 0,
          };
        }
        if (uniqueById.has(normalized.eventId)) {
          duplicateRowDetected = true;
        } else {
          uniqueById.set(normalized.eventId, normalized);
        }
      }

      if (payload.data.length < pageSize || page * pageSize >= reportedCount) {
        break;
      }
      page += 1;
    }

    if (page > maxPages) {
      return subdivide('PIVOT_MAX_PAGES_EXCEEDED');
    }
    if (duplicateRowDetected) {
      return subdivide('PIVOT_DUPLICATE_EVENT_ID_ACROSS_PAGES');
    }
    if (
      expectedPivotCount === null ||
      ordinaryExactCount !== expectedPivotCount ||
      uniqueById.size !== ordinaryExactCount
    ) {
      return subdivide(
        `THREE_WAY_MISMATCH: ordinary=${ordinaryExactCount} pivotCount=${expectedPivotCount} unique=${uniqueById.size}`,
      );
    }

    return {
      ok: true,
      events: [...uniqueById.values()],
      reconciledCount: uniqueById.size,
      subdivided: false,
    };
  }

  return {
    authenticate,
    getStats,
    getExactEventCount,
    probePivotReadAccess,
    fetchReconciledEventsRange,
    getStatsInfo: () => ({
      requestsUsed,
      requestBudget,
      remainingBudget: Math.max(0, requestBudget - requestsUsed),
    }),
  };
}
