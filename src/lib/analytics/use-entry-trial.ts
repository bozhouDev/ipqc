'use client';

import { useEffect, useRef, useState } from 'react';
import { isAnalyticsEnabledOnClient, trackEvent } from './client';
import { assignEntry, trialMode, type EntryTest } from './entry-trial';

export function useEntryTrial(test: EntryTest, eligible: boolean): boolean {
  const [show, setShow] = useState(false);
  const entered = useRef(false);
  useEffect(() => {
    if (!eligible || typeof window.matchMedia !== 'function') return;
    const preview = process.env.NODE_ENV === 'development' &&
      ['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (!preview && !trialMode(test)) return;
    const media = window.matchMedia('(max-width: 767px)');
    function update() {
      if ((test === 'home_mobile') !== media.matches) {
        setShow(false);
        return;
      }
      if (preview) {
        setShow(new URLSearchParams(window.location.search).get('preview') === 'variant');
        return;
      }
      if (!trialMode(test) || !isAnalyticsEnabledOnClient()) return;
      try {
        const value = assignEntry(test, window.localStorage);
        if (!value) return;
        if (!entered.current) {
          trackEvent('experiment_enter', { experiment: test + '_' + value.mode, arm: value.arm });
          entered.current = true;
        }
        setShow(value.mode === 'ab' && value.arm === 'variant');
      } catch {
        setShow(false);
      }
    }
    update();
    if (!media.addEventListener) return;
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [test, eligible]);
  return eligible && show;
}
