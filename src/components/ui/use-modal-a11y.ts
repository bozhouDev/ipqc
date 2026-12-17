'use client';

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  'summary',
].join(', ');

let activeScrollLockCount = 0;
let previousHtmlOverflow: string | null = null;
const openModalStack: HTMLElement[] = [];

function isElementVisible(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  if (el.closest('[inert], [hidden], [aria-hidden="true"]')) {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter(isElementVisible);
}

export interface UseModalA11yOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  onEscape?: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  lockScroll?: boolean;
}

/**
 * Shared modal accessibility hook:
 * - Ref-counted background scroll lock on `document.documentElement`
 * - Initial focus placement inside dialog
 * - `Tab` / `Shift+Tab` focus trapping within `containerRef`
 * - `Escape` callback on the topmost open modal
 * - Focus restoration on close only when the previous element is still connected
 */
export function useModalA11y({
  open,
  containerRef,
  onEscape,
  initialFocusRef,
  lockScroll = true,
}: UseModalA11yOptions): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!open || typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    let lockedHere = false;
    if (lockScroll) {
      if (activeScrollLockCount === 0) {
        previousHtmlOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
      }
      activeScrollLockCount += 1;
      lockedHere = true;
    }

    let registeredNode: HTMLElement | null = null;
    const registerContainer = (node: HTMLElement | null) => {
      if (!node || registeredNode === node) return;
      if (registeredNode) {
        const oldIdx = openModalStack.lastIndexOf(registeredNode);
        if (oldIdx >= 0) openModalStack.splice(oldIdx, 1);
      }
      registeredNode = node;
      openModalStack.push(node);
    };

    registerContainer(containerRef.current);

    const rafId = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      registerContainer(container);
      const active = document.activeElement;
      if (active && container.contains(active)) return;

      const preferred = initialFocusRef?.current;
      if (preferred && container.contains(preferred) && isElementVisible(preferred)) {
        preferred.focus();
        return;
      }

      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      const container = containerRef.current;
      if (!container) return;
      registerContainer(container);

      const topModal = openModalStack[openModalStack.length - 1];
      if (topModal && topModal !== container) return;

      if (e.key === 'Escape') {
        if (onEscapeRef.current) {
          e.preventDefault();
          onEscapeRef.current();
        }
        return;
      }

      if (e.key !== 'Tab') return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (!active || active === container || !container.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);

    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', onKeyDown);

      if (registeredNode) {
        const idx = openModalStack.lastIndexOf(registeredNode);
        if (idx >= 0) openModalStack.splice(idx, 1);
      }

      if (lockedHere) {
        activeScrollLockCount = Math.max(0, activeScrollLockCount - 1);
        if (activeScrollLockCount === 0) {
          document.documentElement.style.overflow = previousHtmlOverflow ?? '';
          previousHtmlOverflow = null;
        }
      }

      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [open, containerRef, initialFocusRef, lockScroll]);
}
