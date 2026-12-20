'use client';

import { useEffect, useRef } from 'react';
import { trackEvent } from './client';

export function usePanelVisibility(panel: 'connectivity' | 'availability' | 'workbench', ready: boolean) {
  const header = useRef<HTMLDivElement>(null);
  const seen = useRef(false);
  useEffect(() => {
    const target = header.current;
    if (!ready || !target || seen.current || typeof IntersectionObserver === 'undefined') return;
    let visible = false;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!visible || seen.current || document.hidden) return;
      timer = window.setTimeout(() => {
        if (document.hidden || !visible || !target.isConnected || seen.current) return;
        seen.current = true;
        observer.disconnect();
        trackEvent('panel_view', { panel });
      }, 1000);
    };
    const observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].intersectionRatio >= 0.5;
      schedule();
    }, { threshold: 0.5, rootMargin: '-56px 0px 0px' });
    observer.observe(target);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [panel, ready]);
  return header;
}
