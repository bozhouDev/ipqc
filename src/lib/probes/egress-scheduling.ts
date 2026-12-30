import { fetchWithTimeout, perfNow } from './utils';

/**
 * 首页原本同时跑 6 个任务。其中 IPv6 和国内出口分别发 2、4 个请求，
 * 所以首批实际有 6 + 1 + 3 = 10 个请求。后续复用释放的名额，不扩大首批峰值。
 */
export const MOBILE_EGRESS_SLOTS = 10;

export function shouldUseMobileEgressQueue(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (!(window.innerWidth > 0 && window.innerWidth < 768)) return false;
    const connection = (window.navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    })?.connection;
    return !connection?.saveData && !['slow-2g', '2g'].includes(connection?.effectiveType ?? '');
  } catch {
    // 部分 WebView 限制网络信息读取，按原调度继续检测。
    return false;
  }
}

type ScheduleProbe = <T>(probe: () => Promise<T>) => Promise<T>;

// 在单次检测内排队。取得名额后才启动该来源自己的超时，读取正文也占用名额。
function createEgressQueue(): ScheduleProbe {
  let available = MOBILE_EGRESS_SLOTS;
  const waiting: Array<() => void> = [];
  return async (probe) => {
    if (available > 0) available--;
    else await new Promise<void>((resume) => waiting.push(resume));
    try {
      return await probe();
    } finally {
      const resume = waiting.shift();
      if (resume) resume();
      else available++;
    }
  };
}

// 首包超时独立计算。正文只限制连续无数据的时间，有新数据则继续等。
// 取消 reader 会把 read() 变成 done，必须先丢弃残缺正文，不能从中提取 IP。
async function readEcho(
  response: Response,
  idleMs: number,
  signal?: AbortSignal,
  onTimeout?: () => void,
): Promise<string> {
  if (!response.body?.getReader || typeof TextDecoder === 'undefined') return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    void reader.cancel().catch(() => {});
  };
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  let text = '';
  try {
    while (!cancelled) {
      const timer = setTimeout(() => {
        if (cancelled) return;
        cancel();
        onTimeout?.();
      }, idleMs);
      try {
        const { done, value } = await reader.read();
        if (cancelled) break;
        if (done) return text + decoder.decode();
        text += decoder.decode(value, { stream: true });
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error('Incomplete egress response');
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

export interface EgressTaskClock {
  dispatchedAt?: number;
  timeouts: number;
}

/** 所有任务共用同一队列。计时从实际取得请求名额开始，备用来源不重置首发时间。 */
export function createEgressRequestPool(fetchImpl: typeof fetch, timeoutMs: number, mobile: boolean) {
  const schedule: ScheduleProbe = mobile ? createEgressQueue() : (probe) => probe();
  return (clock?: EgressTaskClock) => {
    const onTimeout = clock ? () => { clock.timeouts++; } : undefined;
    const request = (url: string, init: RequestInit) => {
      if (init.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (clock) clock.dispatchedAt ??= perfNow();
      return fetchWithTimeout(url, { ...init, timeoutMs }, fetchImpl, onTimeout);
    };
    return {
      // 三个顺序层级错峰启动，默认 1.5 秒、3 秒预备后两级。每一级都保留完整的首包窗口。
      overlapAfterMs: mobile ? timeoutMs / 3 : undefined,
      headers: (url: string, init: RequestInit) => schedule(() => request(url, init)),
      echo: (url: string, signal?: AbortSignal) => schedule(async () => {
        const result = await request(url, { method: 'GET', signal });
        const { response } = result;
        if (!response.ok) return { ...result, text: '' };
        const text = mobile ? await readEcho(response, timeoutMs, signal, onTimeout) : await response.text();
        return { ...result, text };
      }),
    };
  };
}

export type EgressRequests = ReturnType<ReturnType<typeof createEgressRequestPool>>;

/** 一组来源得出结果或整轮被取消时，及时停止组内未采用的请求。 */
export async function runProbeGroup<T>(
  parent: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (parent?.aborted) abort();
  else parent?.addEventListener('abort', abort, { once: true });
  try {
    return await run(controller.signal);
  } finally {
    parent?.removeEventListener('abort', abort);
    abort();
  }
}

/**
 * 只重叠等待，不抢答。前一来源未失败前，即使备用先返回也不能改变出口归属。
 * 快速失败立即接力，快速成功不会触发额外请求。每个来源最多启动一次。
 */
export async function firstInOrder<T>(
  probes: Array<() => Promise<T>>,
  signal: AbortSignal,
  overlapAfterMs?: number,
): Promise<T | undefined> {
  async function attempt(index: number): Promise<T | undefined> {
    if (signal.aborted || index >= probes.length) return undefined;
    let backup: Promise<T | undefined> | undefined;
    const next = () => (backup ??= attempt(index + 1));
    const timer =
      overlapAfterMs !== undefined && index + 1 < probes.length
        ? setTimeout(next, overlapAfterMs)
        : undefined;
    try {
      return await probes[index]();
    } catch {
      return next();
    } finally {
      clearTimeout(timer);
    }
  }
  return attempt(0);
}
