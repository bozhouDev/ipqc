/**
 * 页面内平滑跳转与落点短暂高亮辅助。
 * - 自动尊重 prefers-reduced-motion（开启减少动效时改用 instant/auto 跳转）；
 * - 若目标元素依赖异步展开（如折叠进阶区里的 7 日记录），支持短暂轮询等待元素挂载后再滚过去。
 */

const FLASH_CLASS = 'qc-flash';
const FLASH_MS = 1600;
const flashTimers = new WeakMap<HTMLElement, number>();

export interface JumpToOptions {
  /** 目标尚未挂载时最多等待多少毫秒（默认 0，立即查找） */
  waitMs?: number;
  block?: ScrollLogicalPosition;
  /** 是否在目标元素上短暂加上高亮描边（默认 true） */
  flash?: boolean;
  /** 高亮的目标元素 id（默认同滚动目标 id） */
  flashId?: string;
  /** 滚动后要聚焦的子元素选择器（如按钮） */
  focusSelector?: string;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function flashElement(el: HTMLElement | null): void {
  if (!el || typeof window === 'undefined') return;
  const prev = flashTimers.get(el);
  if (prev) window.clearTimeout(prev);
  el.classList.remove(FLASH_CLASS);
  // 强制重排以允许连续点击重播高亮
  void el.offsetWidth;
  el.classList.add(FLASH_CLASS);
  const timer = window.setTimeout(() => {
    el.classList.remove(FLASH_CLASS);
    flashTimers.delete(el);
  }, FLASH_MS);
  flashTimers.set(el, timer);
}

function executeJump(el: HTMLElement, options: JumpToOptions): void {
  const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
  el.scrollIntoView({ behavior, block: options.block ?? 'center' });

  if (options.flash !== false) {
    const flashTarget = options.flashId ? document.getElementById(options.flashId) : el;
    flashElement(flashTarget ?? el);
  }

  if (options.focusSelector) {
    const focusEl = el.querySelector<HTMLElement>(options.focusSelector);
    focusEl?.focus({ preventScroll: true });
  }
}

export function jumpTo(id: string, options: JumpToOptions = {}): void {
  if (typeof document === 'undefined' || !id) return;

  const immediate = document.getElementById(id);
  if (immediate) {
    executeJump(immediate, options);
    return;
  }

  const waitMs = Math.max(0, options.waitMs ?? 0);
  if (waitMs <= 0) return;

  const deadline = Date.now() + waitMs;
  const poll = () => {
    const found = document.getElementById(id);
    if (found) {
      executeJump(found, options);
      return;
    }
    if (Date.now() < deadline) {
      window.requestAnimationFrame(poll);
    }
  };
  window.requestAnimationFrame(poll);
}
