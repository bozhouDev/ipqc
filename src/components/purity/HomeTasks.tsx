'use client';

import {
  ArrowRight,
  ArrowRightLeft,
  Globe2,
  House,
  LayoutGrid,
  ListChecks,
  Pin,
  Server,
  Waypoints,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { trackEvent } from '@/lib/analytics/client';
import { readBaseline, setBaseline } from '@/lib/probes/history';
import { snapshot } from '@/lib/tools/comparison';
import { groupExits } from '@/lib/tools/network';
import type { FullScanState } from '@/types/ipqc';
import s from './tasks.module.css';

export function HomeTasks({
  state,
  showClaude,
  claudeCta,
}: {
  state: FullScanState;
  showClaude?: boolean;
  claudeCta?: string;
}) {
  const router = useRouter();
  const { showToast, historyVersion, maskIp, maskIpReady, requestInPageLookup } = useUi();
  const effectiveMaskIp = maskIpReady ? maskIp : true;
  const [saved, setSaved] = useState(false);
  const report = state.ipReport;
  const lookup = state.mode === 'lookup';
  useEffect(() => {
    const check = () => setSaved(!!readBaseline());
    check();
    window.addEventListener('storage', check);
    return () => window.removeEventListener('storage', check);
  }, [historyVersion]);
  useEffect(() => {
    if (report && !report.isPrivate) trackEvent('home_tasks_view', { mode: state.mode });
  }, [report?.ip, state.mode]);
  if (!report || report.isPrivate) return null;
  const listed = !!(report.dnsblStats?.listed || report.flags.blacklistHitCount);
  const hasOutboundDiff = Boolean(
    !lookup && state.egress?.data && groupExits(state.egress.data, false).different,
  );
  function action(tool: string) {
    trackEvent('home_task_click', { tool, mode: state.mode });
  }
  function open(tool: string) {
    if (!report) return;
    action(tool);
    if (lookup && effectiveMaskIp) {
      requestInPageLookup(report.ip, '/' + tool);
      router.push('/' + tool);
      return;
    }
    const query = lookup ? '?ip=' + encodeURIComponent(report.ip) : '';
    router.push('/' + tool + query);
  }
  function pin() {
    const value = snapshot(state);
    if (!value) return;
    if (!setBaseline(value)) {
      showToast('无法保存，请检查浏览器的本地存储设置', 'warn');
      return;
    }
    setSaved(true);
    action('pin');
    showToast('已固定在本机浏览器。换网后点「对比变化」复测。', 'success');
  }
  return (
    <div className={s.wrap}>
      <nav className={s.actions} aria-label="根据检测结果继续">
        {listed ? (
          <button type="button" onClick={() => open('ip-blacklist-check')}>
            <ListChecks />
            查命中
          </button>
        ) : (
          <button type="button" onClick={() => open('residential-ip-check')}>
            <House />
            验家宽
          </button>
        )}
        {lookup ? (
          <>
            <button
              type="button"
              onClick={() => open(listed ? 'residential-ip-check' : 'native-ip-check')}
            >
              {listed ? <House /> : <Globe2 />}
              {listed ? '验家宽' : '查原生'}
            </button>
            <button type="button" onClick={() => open('vps-ip-check')}>
              <Server />验 VPS
            </button>
          </>
        ) : (
          <>
            <Link href="/ip-outbound-test" onClick={() => action('outbound')}>
              <Waypoints />
              {hasOutboundDiff ? '哪些站的出口不同？' : '查分流'}
            </Link>
            {!saved ? (
              <button
                type="button"
                onClick={pin}
                disabled={state.phase !== 'complete'}
                title="将结果固定在本机，供换网后比较"
              >
                <Pin />
                固定正常状态
              </button>
            ) : (
              <Link href="/compare" onClick={() => action('compare')}>
                <ArrowRightLeft />
                对比变化
              </Link>
            )}
          </>
        )}
        <Link href="/tools" onClick={() => action('tools')}>
          <LayoutGrid />
          全部工具
        </Link>
      </nav>
      {!lookup && showClaude && (
        <Link
          className={s.claudeEntry}
          href="/claude"
          onClick={() => trackEvent('ai_nav_click', {
            from: 'home', to: 'claude', source: 'home_result',
          })}
        >
          {claudeCta || '检查 Claude 网络环境'} <ArrowRight size={15} aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}
