'use client';

import { CheckInvite } from '@/components/ui/CheckInvite';
import {
  ArrowRight,
  Globe2,
  House,
  LayoutGrid,
  ListChecks,
  RefreshCw,
  Server,
  Waypoints,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { trackEvent } from '@/lib/analytics/client';
import { LocalComparison } from './LocalComparison';
import { getDirectBlacklistHitCount } from '@/lib/purity/blacklist-fact';
import { groupExits } from '@/lib/tools/network';
import type { FullScanState } from '@/types/ipqc';
import s from './tasks.module.css';

export function HomeTasks({
  state,
  showClaude,
  claudeCta,
  onRetest,
  restoredFromCache = false,
}: {
  state: FullScanState;
  showClaude?: boolean;
  claudeCta?: string;
  onRetest?: () => void;
  restoredFromCache?: boolean;
}) {
  const router = useRouter();
  const { maskIp, maskIpReady, requestInPageLookup } = useUi();
  const effectiveMaskIp = maskIpReady ? maskIp : true;
  const report = state.ipReport;
  const lookup = state.mode === 'lookup';

  useEffect(() => {
    if (report && !report.isPrivate) trackEvent('home_tasks_view', { mode: state.mode });
  }, [report?.ip, state.mode]);

  const busy = state.phase !== 'complete' && state.phase !== 'error';
  const failed = state.phase === 'error' || Boolean(state.error || state.reportFailure ||
    report?.dataFreshness.degraded || state.localRecord?.status === 'incomplete');
  const panel = !lookup && <LocalComparison state={state} cached={restoredFromCache} />;
  if (!report || report.isPrivate) return panel || null;
  // 严格仅以真实公开黑名单命中数判定是否引导「查命中」，绝不把仅 PBL 邮件策略或纯外部滥用算作黑名单命中
  const listed = getDirectBlacklistHitCount(report) > 0;
  const exits = !lookup && state.egress?.data ? groupExits(state.egress.data, false) : null;
  const hasOutboundDiff = exits?.different;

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

  return (
    <div className={s.wrap}>
      {panel}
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
            <button type="button" onClick={onRetest} disabled={busy || !onRetest}>
              <RefreshCw />
              {busy ? '检测中…' : '换网复测'}
            </button>
          </>
        )}
        <Link href="/tools" onClick={() => action('tools')}>
          <LayoutGrid />
          全部工具
        </Link>
      </nav>
      {!lookup && !busy && !failed && (
        <CheckInvite
          topic="purity"
          observation={restoredFromCache ? undefined : {
            topic: 'purity',
            different: exits?.comparable ? exits.different : null,
          }}
        />
      )}
      {!lookup && showClaude && (
        <Link
          className={s.claudeEntry}
          href="/claude"
          onClick={() =>
            trackEvent('ai_nav_click', {
              from: 'home',
              to: 'claude',
              source: 'home_result',
            })
          }
        >
          {claudeCta || '检查 Claude 网络环境'} <ArrowRight size={15} aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}
