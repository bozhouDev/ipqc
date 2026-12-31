/**
 * Browser-side short-timeout static reachability probe for https://muse.ai/favicon.ico.
 *
 * Verified on 2026-12-31: muse.ai runs on Vercel + Meta Proxygen, returns HTTP 401 on
 * /cdn-cgi/trace (no IP echo), and serves /favicon.ico with HTTP 200 and
 * `access-control-allow-origin: *`. This probe strictly measures static asset reachability
 * and cold/warm latency — it CANNOT read the IP seen by muse.ai servers or region eligibility.
 */

export interface MuseFaviconProbeResult {
  status: 'idle' | 'probing' | 'reachable' | 'timeout' | 'error';
  firstMs: number | null;
  warmMs: number | null;
  httpStatus: number | null;
}

export const MUSE_FAVICON_URL = 'https://muse.ai/favicon.ico';
export const DEFAULT_MUSE_PROBE_TIMEOUT_MS = 2800;

interface SingleFetchOutcome {
  ok: boolean;
  ms: number;
  httpStatus: number | null;
  timedOut: boolean;
  aborted: boolean;
}

function defaultNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

async function fetchOnce({
  url,
  timeoutMs,
  parentSignal,
  fetchImpl,
  nowImpl,
}: {
  url: string;
  timeoutMs: number;
  parentSignal?: AbortSignal;
  fetchImpl: typeof fetch;
  nowImpl: () => number;
}): Promise<SingleFetchOutcome> {
  if (parentSignal?.aborted) {
    return { ok: false, ms: 0, httpStatus: null, timedOut: false, aborted: true };
  }

  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const startedAt = nowImpl();
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    const elapsed = Math.max(0, Math.round(nowImpl() - startedAt));
    try {
      void res.body?.cancel?.().catch(() => {});
    } catch {
      // ignore body cancel failures
    }
    return {
      ok: res.ok,
      ms: elapsed,
      httpStatus: res.status,
      timedOut: false,
      aborted: false,
    };
  } catch {
    const elapsed = Math.max(0, Math.round(nowImpl() - startedAt));
    return {
      ok: false,
      ms: elapsed,
      httpStatus: null,
      timedOut,
      aborted: Boolean(parentSignal?.aborted) && !timedOut,
    };
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

export async function probeMuseFavicon(options?: {
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  nowImpl?: () => number;
}): Promise<MuseFaviconProbeResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_MUSE_PROBE_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const nowImpl = options?.nowImpl ?? defaultNow;
  const signal = options?.signal;
  const nonce = `${Math.floor(Math.random() * 1e9)}`;

  const first = await fetchOnce({
    url: `${MUSE_FAVICON_URL}?t=${nonce}-1`,
    timeoutMs,
    parentSignal: signal,
    fetchImpl,
    nowImpl,
  });

  if (first.aborted) {
    return { status: 'idle', firstMs: null, warmMs: null, httpStatus: null };
  }
  if (first.timedOut) {
    return { status: 'timeout', firstMs: null, warmMs: null, httpStatus: null };
  }
  if (!first.ok) {
    return {
      status: 'error',
      firstMs: null,
      warmMs: null,
      httpStatus: first.httpStatus,
    };
  }

  // Cold request succeeded; immediately fire warm request to measure connection reuse latency.
  const warmTimeout = Math.min(timeoutMs, 2500);
  const warm = await fetchOnce({
    url: `${MUSE_FAVICON_URL}?t=${nonce}-2`,
    timeoutMs: warmTimeout,
    parentSignal: signal,
    fetchImpl,
    nowImpl,
  });

  return {
    status: 'reachable',
    firstMs: first.ms,
    warmMs: warm.ok ? warm.ms : null,
    httpStatus: first.httpStatus,
  };
}
