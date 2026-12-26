'use client';

import { CheckInvite } from '@/components/ui/CheckInvite';
import {
  ArrowRight,
  Check,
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
import { useEffect, useRef, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { sendConfirmedAnalyticsEvent, trackEvent } from '@/lib/analytics/client';
import { getActiveExperimentSpec, subscribeActiveRuntimeConfig } from '@/lib/analytics/entry-trial';
import { isClientOptedOut, OPT_OUT_STORAGE_KEY } from '@/lib/analytics/opt-out';
import {
  disableAutoBaselineWithTracking,
  formatHomeBaselineExpKey,
  getAllowedAutoBaselineExpKeys,
  getSafeLocalStorage,
  handleConvertAutoToManualBaseline,
  RETENTION_COHORT_STORAGE_KEY,
  subscribeRetentionCohortChange,
  toShanghaiDay,
} from '@/lib/analytics/retention-cohort';
import { subscribeRuntimeExperimentsState } from '@/lib/analytics/runtime-experiments';
import {
  AUTO_BASELINE_STORAGE_KEY,
  BASELINE_STORAGE_KEY,
  readBaselineStatus,
  readEffectiveBaseline,
  setAutoBaseline,
  setBaseline,
  type EffectiveBaselineResult,
} from '@/lib/probes/history';
import { getDirectBlacklistHitCount } from '@/lib/purity/blacklist-fact';
import { snapshot } from '@/lib/tools/comparison';
import { groupExits } from '@/lib/tools/network';
import type { FullScanState } from '@/types/ipqc';
import { RetestPanel } from './RetestPanel';
import s from './tasks.module.css';

function formatShortDay(day?: string): string {
  if (!day || !/^20\d{2}-\d{2}-\d{2}$/.test(day)) return '';
  return day.slice(5);
}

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
  const { showToast, historyVersion, bumpHistory, maskIp, maskIpReady, requestInPageLookup } = useUi();
  const effectiveMaskIp = maskIpReady ? maskIp : true;
  const [baselineInfo, setBaselineInfo] = useState<EffectiveBaselineResult>({
    kind: 'none',
    entry: null,
  });
  const [manageOpen, setManageOpen] = useState(false);
  const report = state.ipReport;
  const lookup = state.mode === 'lookup';

  useEffect(() => {
    const read = () => {
      const storage = getSafeLocalStorage();
      if (!storage) {
        setBaselineInfo({ kind: 'none', entry: null });
        return;
      }
      const hbSpec = getActiveExperimentSpec('home_baseline');
      const allowed = getAllowedAutoBaselineExpKeys(hbSpec, storage);
      setBaselineInfo(
        readEffectiveBaseline({
          storage,
          allowedAutoExpKeys: allowed,
        }),
      );
    };
    read();
    const unsubRuntime = subscribeActiveRuntimeConfig(read);
    const unsubLoader = subscribeRuntimeExperimentsState(read);
    const unsubCohort = subscribeRetentionCohortChange(read);
    const onStorage = (e: StorageEvent) => {
      if (
        !e.key ||
        e.key === BASELINE_STORAGE_KEY ||
        e.key === AUTO_BASELINE_STORAGE_KEY ||
        e.key === RETENTION_COHORT_STORAGE_KEY ||
        e.key === OPT_OUT_STORAGE_KEY
      ) {
        read();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      unsubRuntime();
      unsubLoader();
      unsubCohort();
      window.removeEventListener('storage', onStorage);
    };
  }, [historyVersion]);

  useEffect(() => {
    if (report && !report.isPrivate) trackEvent('home_tasks_view', { mode: state.mode });
  }, [report?.ip, state.mode]);

  const saved = baselineInfo.entry;
  const busy = state.phase !== 'complete' && state.phase !== 'error';
  const panelRef = useRef<HTMLElement>(null);
  const revealPanel = useRef(false);
  useEffect(() => {
    if (!revealPanel.current || busy) return;
    revealPanel.current = false;
    const panel = panelRef.current;
    if (!panel || panel.getBoundingClientRect().bottom < 0) return;
    panel.scrollIntoView?.({ block: 'nearest' });
  }, [busy, saved?.id, state.completedAt]);
  const failed = state.phase === 'error' || Boolean(state.error || state.reportFailure || report?.dataFreshness.degraded);
  const panel = !lookup && saved && onRetest && (
    <RetestPanel
      key={saved.id}
      panelRef={panelRef}
      before={saved}
      current={snapshot(state)}
      busy={busy}
      cached={restoredFromCache}
      failed={failed}
      retryAbove={failed && !report}
      automatic={baselineInfo.kind === 'auto'}
      onRetest={() => { revealPanel.current = true; onRetest(); }}
      onRemove={baselineInfo.kind === 'manual' ? removeManual : undefined}
    />
  );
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
  function pin() {
    if (busy || failed || restoredFromCache || lookup || saved) return;
    const storage = getSafeLocalStorage();
    const value = snapshot(state);
    if (!value) return;
    if (readBaselineStatus(storage).status !== 'absent' ||
        !handleConvertAutoToManualBaseline(value, storage) ||
        readBaselineStatus(storage).value?.id !== value.id) {
      bumpHistory();
      showToast('无法保存，请检查浏览器的本地存储设置', 'warn');
      return;
    }
    revealPanel.current = true;
    setBaselineInfo({ kind: 'manual', entry: value });
    setManageOpen(false);
    bumpHistory();
    action('pin');
  }
  function removeManual() {
    const storage = getSafeLocalStorage();
    if (!saved || readBaselineStatus(storage).value?.id !== saved.id ||
        !setBaseline(null, storage) || readBaselineStatus(storage).status !== 'absent') {
      bumpHistory();
      showToast('对照已变更或无法移除，请检查本机记录。', 'warn');
      return;
    }
    setBaselineInfo({ kind: 'none', entry: null });
    bumpHistory();
    showToast('已移除对照，检测历史已保留。', 'success');
  }
  function convertAutoToManual() {
    const storage = getSafeLocalStorage();
    const target = baselineInfo.entry ?? snapshot(state);
    if (!target || !storage) {
      showToast('无法保存，请检查浏览器的本地存储设置', 'warn');
      return;
    }
    if (!handleConvertAutoToManualBaseline(target, storage)) {
      showToast('无法保存，请检查浏览器的本地存储设置', 'warn');
      return;
    }
    setBaselineInfo({ kind: 'manual', entry: target });
    setManageOpen(false);
    bumpHistory();
    action('pin');
    showToast('已转为手动固定基准（仅存本机浏览器）', 'success');
  }
  function updateAutoToCurrent() {
    const storage = getSafeLocalStorage();
    const value = snapshot(state);
    if (!value || !storage) {
      showToast('更新对照失败，请检查浏览器的本地存储设置', 'warn');
      return;
    }
    const hbSpec = getActiveExperimentSpec('home_baseline');
    const allowed = getAllowedAutoBaselineExpKeys(hbSpec, storage);
    const expKey = baselineInfo.expKey ?? formatHomeBaselineExpKey(hbSpec);
    if (!expKey || !allowed.includes(expKey)) {
      showToast('当前对照状态已变更，请刷新后重试', 'warn');
      return;
    }
    const savedDay = toShanghaiDay(Date.now());
    if (!setAutoBaseline(value, { expKey, savedDay, overwrite: true }, storage)) {
      showToast('更新对照失败，请检查浏览器的本地存储设置', 'warn');
      return;
    }
    setBaselineInfo({ kind: 'auto', entry: value, savedDay, expKey });
    setManageOpen(false);
    bumpHistory();
    showToast('已更新本机对照为本次检测结果', 'success');
  }
  async function disableAutoBaseline() {
    const storage = getSafeLocalStorage();
    const res = await disableAutoBaselineWithTracking({
      spec: getActiveExperimentSpec('home_baseline'),
      getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
      isCurrentlyOptedOut: isClientOptedOut,
      optedOut: isClientOptedOut(),
      storage,
      sender: sendConfirmedAnalyticsEvent,
    });
    if (!res.cleared) {
      showToast('清除失败，请检查浏览器的本地存储设置', 'warn');
      return;
    }
    setBaselineInfo({ kind: 'none', entry: null });
    setManageOpen(false);
    bumpHistory();
    showToast('已清除本机自动对照并停用自动留档', 'info');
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
                onClick={restoredFromCache || failed ? onRetest : pin}
                disabled={busy}
                title="只在此浏览器记录一次，供换网后比较"
              >
                <Pin />
                {restoredFromCache || failed ? '先重新检测' : '留作对照'}
              </button>
            ) : (
              <span className={s.saved}><Check />已留对照</span>
            )}
          </>
        )}
        <Link href="/tools" onClick={() => action('tools')}>
          <LayoutGrid />
          全部工具
        </Link>
      </nav>
      {panel}
      {!lookup && !busy && !failed && (
        <CheckInvite
          topic="purity"
          observation={restoredFromCache ? undefined : {
            topic: 'purity',
            different: exits?.comparable ? exits.different : null,
          }}
        />
      )}
      {!lookup && baselineInfo.kind === 'auto' && (
        <div className={s.autoNote} data-nosnippet data-replay-block="" data-l1-auto-note="true">
          <span>
            对照仅存本机{baselineInfo.savedDay ? `（${formatShortDay(baselineInfo.savedDay)} 自动留作对照）` : ''}
          </span>
          <button
            type="button"
            className={s.autoManageBtn}
            aria-expanded={manageOpen}
            onClick={() => setManageOpen((v) => !v)}
          >
            {manageOpen ? '收起' : '管理'}
          </button>
        </div>
      )}
      {!lookup && baselineInfo.kind === 'auto' && manageOpen && (
        <div className={s.autoManagePanel} data-nosnippet data-replay-block="" data-l1-auto-manage="true">
          <p className="m-0">
            自动对照仅保存在当前浏览器本地（非手动确认正常，30 天到期自动清理），换节点回来可直接看出口、DNS 与分流变化。
          </p>
          <div className={s.autoManageActions}>
            <button type="button" onClick={convertAutoToManual}>
              转为手动固定
            </button>
            {state.phase === 'complete' && (
              <button type="button" onClick={updateAutoToCurrent}>
                更新为本次对照
              </button>
            )}
            <button type="button" onClick={disableAutoBaseline}>
              清除并停用自动对照
            </button>
          </div>
        </div>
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
